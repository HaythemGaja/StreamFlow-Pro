// Ember perfecting-pass tests. No test harness existed in this repo, so
// this file is the harness: Node's built-in test runner plus a tiny fake
// DOM/Chrome API surface, run with:  node --test tests/ember.test.js
// Each test names the defect it pins. Tests were written before the fixes
// and failed against the original code (recorded in CHANGES-EMBER.md).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');

const unhandled = [];
process.on('unhandledRejection', (e) => unhandled.push(e));
async function flushMicro() {
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
}
async function assertNoUnhandled(context) {
    await flushMicro();
    assert.deepEqual(unhandled.map(String), [], `unhandled rejection (${context})`);
    unhandled.length = 0;
}

// ---------- tiny fake DOM ----------
class FakeEl {
    constructor(tag = 'DIV') {
        this.tagName = String(tag).toUpperCase();
        this.children = [];
        this.style = {};
        this.dataset = {};
        this.listeners = {};
        this.attrs = {};
        this.parentElement = null;
        this.isContentEditable = false;
        this._text = '';
        this._innerHTML = '';
        this._classes = new Set();
        this._qsCache = new Map();
        this._id = '';
        this._ownerDoc = null;
        Object.defineProperty(this, 'id', {
            get() { return this._id; },
            set(v) {
                this._id = String(v);
                this.attrs.id = this._id;
                if (this._ownerDoc) this._ownerDoc._byId.set(this._id, this);
            },
        });
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get classList() {
        const s = this._classes;
        return {
            add: (...c) => c.forEach((x) => s.add(x)),
            remove: (...c) => c.forEach((x) => s.delete(x)),
            contains: (c) => s.has(c),
            toggle: (c, force) => {
                if (force === undefined) force = !s.has(c);
                if (force) s.add(c); else s.delete(c);
                return force;
            },
        };
    }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this._text = String(v); this.children = []; }
    get innerText() { return this._text; }
    set innerText(v) { this._text = String(v); }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(v) { this._innerHTML = String(v); this.children = []; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = v; }
    getAttribute(k) { return this.attrs[k]; }
    appendChild(c) {
        c.parentElement = this;
        this.children.push(c);
        if (this._ownerDoc && c._id) this._ownerDoc._byId.set(c._id, c);
        return c;
    }
    remove() {
        if (this.parentElement) {
            this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
            this.parentElement = null;
        }
    }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    dispatch(type, ev = {}) { (this.listeners[type] || []).forEach((f) => f(ev)); }
    querySelector(sel) {
        if (this._qsCache.has(sel)) return this._qsCache.get(sel);
        let found = null;
        if (/\bsvg\b/.test(sel) || sel === 'svg path') {
            found = new FakeEl('svg');
            found._qsCache.set('svg path', new FakeEl('path'));
        } else if (sel.startsWith('.')) {
            const token = sel.slice(1).split(/\s+/)[0];
            const walk = (node) => {
                for (const ch of node.children) {
                    if (!found && ch._classes.has(token)) found = ch;
                    if (!found) walk(ch);
                }
            };
            walk(this);
            if (!found) found = new FakeEl('div'); // HUD stubs: popup/content query fixed selectors
        }
        this._qsCache.set(sel, found);
        return found;
    }
    querySelectorAll() { return []; }
    getBoundingClientRect() {
        return { width: this._w ?? 100, height: this._h ?? 50, top: 0, left: 0, right: 100, bottom: 50 };
    }
}
function walkAll(el, fn) { fn(el); el.children.forEach((c) => walkAll(c, fn)); }

class FakeDocument {
    constructor({ autoId = false } = {}) {
        this._byId = new Map();
        this._listeners = {};
        this._videos = [];
        this.autoId = autoId;
        this.body = this.createElement('body');
        this.head = this.createElement('head');
        this.activeElement = new FakeEl('body');
        this.title = 'Test Page';
        this.pictureInPictureElement = null;
        this.fullscreenElement = null;
        this.exitPictureInPicture = () => Promise.resolve();
        this.exitFullscreen = () => Promise.resolve();
    }
    createElement(tag) {
        const el = new FakeEl(tag);
        el._ownerDoc = this;
        return el;
    }
    getElementById(id) {
        if (this._byId.has(id)) return this._byId.get(id);
        if (!this.autoId) return null;
        const el = this.createElement('div');
        el.id = id;
        return el;
    }
    querySelector() { return null; }
    querySelectorAll(sel) { return sel === 'video' ? [...this._videos] : []; }
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    dispatch(type, ev) { (this._listeners[type] || []).forEach((f) => f(ev)); }
}

class FakeTimers {
    constructor() { this.now = 0; this.nextId = 1; this.timers = new Map(); }
    setTimeout(cb, ms = 0, ...args) {
        const id = this.nextId++;
        this.timers.set(id, { cb, at: this.now + ms, args });
        return id;
    }
    clearTimeout(id) { this.timers.delete(id); }
    tick(ms) {
        const end = this.now + ms;
        for (;;) {
            let due = null;
            for (const [id, t] of this.timers) {
                if (t.at <= end && (!due || t.at < due.t.at)) due = { id, t };
            }
            if (!due) break;
            this.timers.delete(due.id);
            this.now = due.t.at;
            due.t.cb(...due.t.args);
        }
        this.now = end;
    }
}

function makeVideo(over = {}) {
    const v = new FakeEl('video');
    Object.assign(v, {
        paused: true, currentTime: 0, duration: 100, volume: 1, playbackRate: 1,
        muted: false, readyState: 4, isConnected: true,
        videoWidth: 640, videoHeight: 360, clientWidth: 640, clientHeight: 360,
        currentSrc: 'https://cdn.example.com/movie.mp4', src: '',
        closest: () => null,
    }, over);
    if (!v.play) v.play = () => { v.paused = false; return Promise.resolve(); };
    if (!v.pause) v.pause = () => { v.paused = true; };
    return v;
}

class MockAudioContext {
    constructor() { this.state = 'running'; this.destination = {}; MockAudioContext.instances.push(this); }
    resume() { return Promise.resolve(); }
    createMediaElementSource(el) { this.lastSourceEl = el; return { el, connect() {} }; }
    createBiquadFilter() {
        return { type: '', frequency: { value: 0 }, Q: { value: 0 }, gain: { value: 0 }, connect() {} };
    }
    createGain() { return { gain: { value: 0 }, connect() {} }; }
}
MockAudioContext.instances = [];

function runInSandbox(file, sandbox) {
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    if (!sandbox.console) sandbox.console = { log() {}, warn() {}, error() {} };
    vm.createContext(sandbox);
    vm.runInContext(read(file), sandbox, { filename: file });
    return sandbox;
}

// ---------- background.js ----------
function loadBackground() {
    const calls = { badgeText: [], badgeColor: [], removed: [] };
    let onMessage = null;
    const chrome = {
        runtime: { onMessage: { addListener: (f) => { onMessage = f; } } },
        action: {
            setBadgeText: (o) => calls.badgeText.push(o),
            setBadgeBackgroundColor: (o) => calls.badgeColor.push(o),
        },
        tabs: { onRemoved: { addListener: (f) => calls.removed.push(f) } },
    };
    runInSandbox('background.js', { chrome });
    const send = (message, sender = {}) => {
        let response = null;
        onMessage(message, sender, (r) => { response = r; });
        return response === null ? null : structuredClone(response); // vm-realm objects -> host realm for deepEqual
    };
    return { calls, send };
}

test('background: badge shows a positive integer count', () => {
    const { calls, send } = loadBackground();
    send({ type: 'UPDATE_BADGE', count: 3 });
    assert.equal(calls.badgeText.at(-1).text, '3');
    send({ type: 'UPDATE_BADGE', count: 0 });
    assert.equal(calls.badgeText.at(-1).text, '');
});

test('background: badge normalizes fractional, negative and missing counts', () => {
    const { calls, send } = loadBackground();
    send({ type: 'UPDATE_BADGE', count: 2.7 });
    assert.equal(calls.badgeText.at(-1).text, '2');
    send({ type: 'UPDATE_BADGE', count: -4 });
    assert.equal(calls.badgeText.at(-1).text, '');
    send({ type: 'UPDATE_BADGE' });
    assert.equal(calls.badgeText.at(-1).text, '');
});

test('background: frame registry stores, returns and forgets frames', () => {
    const { calls, send } = loadBackground();
    assert.deepEqual(send({ type: 'GET_TARGET_FRAME', tabId: 9 }), { frameId: 0 });
    send({ type: 'VIDEO_ACTIVE' }, { tab: { id: 9 }, frameId: 4 });
    assert.deepEqual(send({ type: 'GET_TARGET_FRAME', tabId: 9 }), { frameId: 4 });
    calls.removed[0](9);
    assert.deepEqual(send({ type: 'GET_TARGET_FRAME', tabId: 9 }), { frameId: 0 });
});

test('background: registry ignores invalid frame reports', () => {
    const { send } = loadBackground();
    send({ type: 'VIDEO_ACTIVE' }, { tab: { id: 9 }, frameId: -1 });
    send({ type: 'VIDEO_ACTIVE' }, { tab: {}, frameId: 3 });
    assert.deepEqual(send({ type: 'GET_TARGET_FRAME', tabId: 9 }), { frameId: 0 });
});

// ---------- content.js ----------
function loadContent({ local = {}, sync = {}, syncSetImpl, hostname = 'example.com' } = {}) {
    const doc = new FakeDocument();
    const timers = new FakeTimers();
    const intervals = [];
    const winListeners = {};
    const storageSets = [];
    let msgListener = null;
    const sentRuntime = [];
    const chrome = {
        storage: {
            local: {
                get: (keys, cb) => cb({ ...local }),
                set: (obj) => { storageSets.push(['local', obj]); return Promise.resolve(); },
            },
            sync: {
                get: (keys, cb) => cb({ ...sync }),
                set: (obj) => { storageSets.push(['sync', obj]); return syncSetImpl ? syncSetImpl(obj) : Promise.resolve(); },
            },
        },
        runtime: {
            sendMessage: (m) => { sentRuntime.push(m); return Promise.resolve(); },
            onMessage: { addListener: (f) => { msgListener = f; } },
        },
    };
    const sandbox = {
        document: doc,
        chrome,
        location: { hostname, href: `https://${hostname}/watch` },
        navigator: { userActivation: { hasBeenActive: true } },
        AudioContext: MockAudioContext,
        setTimeout: (cb, ms, ...a) => timers.setTimeout(cb, ms, ...a),
        clearTimeout: (id) => timers.clearTimeout(id),
        setInterval: (cb, ms) => { intervals.push({ cb, ms }); return intervals.length; },
        clearInterval: () => {},
        addEventListener: (type, fn) => { (winListeners[type] ||= []).push(fn); },
        removeEventListener: () => {},
        exitPictureInPicture: () => Promise.resolve(),
        exitFullscreen: () => Promise.resolve(),
    };
    runInSandbox('content.js', sandbox);
    const sendToContent = (msg) => {
        const responses = [];
        const ret = msgListener(msg, {}, (r) => responses.push(structuredClone(r)));
        return { ret, responses };
    };
    const keydown = (ev) => (winListeners.keydown || []).forEach((f) => f({ preventDefault() {}, ...ev }));
    return { doc, timers, intervals, winListeners, storageSets, sentRuntime, sendToContent, keydown, sandbox };
}

test('content: corrupt stored speed and volume cannot poison playbackRate', () => {
    const { doc, sendToContent } = loadContent({ local: { cs_playback_speed: 'fast', cs_global_volume: 'loud' } });
    const v = makeVideo();
    doc._videos.push(v);
    doc.dispatch('loadedmetadata', { target: v });
    assert.equal(v.playbackRate, 1);
    assert.equal(v.volume, 1);
    const { responses } = sendToContent({ action: 'GET_MEDIA_STATUS' });
    assert.equal(responses[0].speed, 1);
});

test('content: stored speed and volume are clamped to documented ranges', () => {
    const { doc, sendToContent } = loadContent({ local: { cs_playback_speed: 99, cs_global_volume: 2 } });
    const v = makeVideo();
    doc._videos.push(v);
    doc.dispatch('loadedmetadata', { target: v });
    assert.equal(v.playbackRate, 3.5);
    assert.equal(v.volume, 1);
    assert.equal(sendToContent({ action: 'GET_MEDIA_STATUS' }).responses[0].speed, 3.5);
});

test('content: SEEK_OFFSET moves by a valid offset and always responds', () => {
    const { doc, sendToContent } = loadContent();
    const v = makeVideo({ currentTime: 10 });
    doc._videos.push(v);
    const ok = sendToContent({ action: 'SEEK_OFFSET', offset: 15 });
    assert.equal(v.currentTime, 25);
    assert.deepEqual(ok.responses, [{ status: 'ok' }]);
    assert.equal(ok.ret, false); // sync action: port must not stay open
});

test('content: SEEK_OFFSET and SEEK_EXACT ignore non-finite values', () => {
    const { doc, sendToContent } = loadContent();
    const v = makeVideo({ currentTime: 10 });
    doc._videos.push(v);
    assert.doesNotThrow(() => sendToContent({ action: 'SEEK_OFFSET', offset: undefined }));
    assert.equal(v.currentTime, 10);
    assert.doesNotThrow(() => sendToContent({ action: 'SEEK_EXACT', time: 'soon' }));
    assert.equal(v.currentTime, 10);
});

test('content: message listener stays open only for async TOGGLE_PLAY', async () => {
    const { doc, sendToContent } = loadContent();
    const v = makeVideo({ paused: true });
    doc._videos.push(v);
    const play = sendToContent({ action: 'TOGGLE_PLAY' });
    assert.equal(play.ret, true);
    await flushMicro();
    assert.deepEqual(play.responses, [{ paused: false }]);
    const status = sendToContent({ action: 'GET_MEDIA_STATUS' });
    assert.equal(status.ret, false);
    assert.equal(status.responses[0].hasVideo, true);
});

test('content: UPDATE_SETTINGS tolerates missing and partial settings', () => {
    const { doc, sendToContent, storageSets } = loadContent();
    const v = makeVideo();
    doc._videos.push(v);
    assert.doesNotThrow(() => sendToContent({ action: 'UPDATE_SETTINGS' }));
    const before = storageSets.length;
    const partial = sendToContent({ action: 'UPDATE_SETTINGS', settings: { eqPreset: 'night' } });
    assert.deepEqual(partial.responses, [{ status: 'ok' }]);
    for (const [, obj] of storageSets.slice(before)) {
        for (const value of Object.values(obj)) assert.notEqual(value, undefined);
    }
    const status = sendToContent({ action: 'GET_MEDIA_STATUS' });
    assert.equal(status.responses[0].speed, 1); // untouched by partial update
});

test('content: UPDATE_SETTINGS clamps speed and volume', () => {
    const { doc, sendToContent } = loadContent();
    const v = makeVideo();
    doc._videos.push(v);
    sendToContent({
        action: 'UPDATE_SETTINGS',
        settings: {
            adSkipperEnabled: true, autoNextEnabled: true, autoUnmuteEnabled: true,
            ambientGlowEnabled: false, miniHudEnabled: true, forceHighResEnabled: true,
            persistentSpeed: 99, globalVolume: -5, eqPreset: 'flat',
        },
    });
    const status = sendToContent({ action: 'GET_MEDIA_STATUS' });
    assert.equal(status.responses[0].speed, 3.5);
    assert.equal(v.playbackRate, 3.5);
    assert.equal(v.volume, 0);
});

test('content: frame stepping survives NaN duration (live/no metadata)', () => {
    const { doc, keydown } = loadContent();
    const v = makeVideo({ duration: NaN, currentTime: 10, paused: true });
    doc._videos.push(v);
    keydown({ key: ',', code: 'Comma' });
    assert.ok(Math.abs(v.currentTime - 9.96) < 1e-9, `currentTime=${v.currentTime}`);
    keydown({ key: '.', code: 'Period' });
    assert.ok(Math.abs(v.currentTime - 10.0) < 1e-9, `currentTime=${v.currentTime}`);
});

test('content: user mute via M is respected by auto-unmute', () => {
    const { doc, intervals, keydown } = loadContent();
    const v = makeVideo({ muted: false });
    doc._videos.push(v);
    keydown({ key: 'm', code: 'KeyM' });
    assert.equal(v.muted, true);
    const autoUnmute = intervals.filter((i) => i.ms === 1000).at(-1).cb;
    autoUnmute();
    assert.equal(v.muted, true); // must stay muted until user unmutes
    keydown({ key: 'm', code: 'KeyM' });
    assert.equal(v.muted, false);
    autoUnmute();
    assert.equal(v.muted, false);
});

test('content: Space play rejection is handled', async () => {
    const { doc, keydown } = loadContent();
    const v = makeVideo({ paused: true });
    v.play = () => Promise.reject(new Error('NotAllowedError'));
    doc._videos.push(v);
    unhandled.length = 0;
    keydown({ key: ' ', code: 'Space' });
    await assertNoUnhandled('space play');
});

test('content: HUD play button handles play rejection', async () => {
    const { doc, winListeners } = loadContent();
    const v = makeVideo({ paused: true });
    doc._videos.push(v);
    (winListeners.pointerdown || []).forEach((f) => f({}));
    doc.dispatch('play', { target: v });
    const hud = doc.getElementById('streamflow-upper-center-hud');
    assert.ok(hud, 'HUD should be created on play');
    const playBtn = hud.querySelector('.sf-play-btn');
    const click = playBtn.listeners.click[0];
    assert.ok(click, 'HUD play handler registered');
    v.play = () => Promise.reject(new Error('NotAllowedError'));
    unhandled.length = 0;
    click({ stopPropagation() {} });
    await assertNoUnhandled('hud play');
});

test('content: picture-in-picture rejection is handled (enter and exit)', async () => {
    const { doc, sendToContent, sandbox } = loadContent();
    const v = makeVideo();
    v.requestPictureInPicture = () => Promise.reject(new Error('NotAllowedError'));
    doc._videos.push(v);
    unhandled.length = 0;
    sendToContent({ action: 'TRIGGER_PIP' });
    await assertNoUnhandled('pip enter');
    doc.pictureInPictureElement = v;
    doc.exitPictureInPicture = () => Promise.reject(new Error('InvalidStateError'));
    sendToContent({ action: 'TRIGGER_PIP' });
    await assertNoUnhandled('pip exit');
    doc.pictureInPictureElement = null;
});

test('content: F toggles fullscreen and handles rejection', async () => {
    const { doc, keydown, sandbox } = loadContent();
    const parent = new FakeEl('div');
    let enterCalls = 0;
    parent.requestFullscreen = () => { enterCalls++; return Promise.reject(new Error('denied')); };
    const v = makeVideo();
    v.parentElement = parent;
    doc._videos.push(v);
    unhandled.length = 0;
    keydown({ key: 'f', code: 'KeyF' });
    await assertNoUnhandled('fullscreen enter');
    assert.equal(enterCalls, 1);
    let exitCalls = 0;
    doc.exitFullscreen = () => { exitCalls++; return Promise.resolve(); };
    doc.fullscreenElement = v;
    keydown({ key: 'f', code: 'KeyF' });
    assert.equal(exitCalls, 1); // second press exits instead of re-requesting
    doc.fullscreenElement = null;
});

test('content: hostname www stripping only removes a leading www.', () => {
    const { doc, sendToContent, sandbox } = loadContent({ hostname: 'awww.example.com' });
    const v = makeVideo();
    doc._videos.push(v);
    assert.equal(sendToContent({ action: 'GET_MEDIA_STATUS' }).responses[0].hostname, 'awww.example.com');
    sandbox.location.hostname = 'www.example.com';
    assert.equal(sendToContent({ action: 'GET_MEDIA_STATUS' }).responses[0].hostname, 'example.com');
    const meta = sendToContent({ action: 'GET_METADATA' });
    assert.equal(meta.responses[0].site, 'example');
});

test('content: EQ preset reaches every connected video', () => {
    const { doc, winListeners, sendToContent } = loadContent();
    (winListeners.pointerdown || []).forEach((f) => f({})); // hasUserInteracted
    const v1 = makeVideo();
    const v2 = makeVideo();
    doc._videos.push(v1, v2);
    doc.dispatch('play', { target: v1 });
    doc.dispatch('play', { target: v2 });
    assert.ok(v1.__sfEq && v2.__sfEq, 'both videos should hold per-video EQ nodes');
    sendToContent({
        action: 'UPDATE_SETTINGS',
        settings: {
            adSkipperEnabled: true, autoNextEnabled: true, autoUnmuteEnabled: true,
            ambientGlowEnabled: false, miniHudEnabled: true, forceHighResEnabled: true,
            eqPreset: 'bass',
        },
    });
    assert.equal(v1.__sfEq.bassFilter.gain.value, 8);
    assert.equal(v2.__sfEq.bassFilter.gain.value, 8);
    assert.equal(v1.__sfEq.gainNode.gain.value, 1.0);
});

test('content: rejected sync storage writes do not surface as unhandled', async () => {
    const { doc, sendToContent } = loadContent({
        syncSetImpl: () => Promise.reject(new Error('QUOTA_BYTES_PER_ITEM')),
    });
    const v = makeVideo();
    doc._videos.push(v);
    unhandled.length = 0;
    sendToContent({
        action: 'UPDATE_SETTINGS',
        settings: {
            adSkipperEnabled: true, autoNextEnabled: true, autoUnmuteEnabled: true,
            ambientGlowEnabled: false, miniHudEnabled: true, forceHighResEnabled: true,
            persistentSpeed: 1.5,
        },
    });
    await assertNoUnhandled('sync quota');
});

// ---------- popup.js ----------
function speedOptionsFromHtml() {
    const html = read('popup.html');
    const block = html.match(/id="card-speed-select"[\s\S]*?<\/select>/)[0];
    return [...block.matchAll(/<option value="([^"]+)"/g)].map((m) => ({ value: m[1] }));
}

function loadPopup({ local = {}, media = null, deferMedia = false, targetFrameId = 7, syncSetImpl } = {}) {
    const doc = new FakeDocument({ autoId: true });
    const timers = new FakeTimers();
    const intervals = [];
    const calls = { tabsSend: [], tabsCreate: [], runtimeSend: [], storageSets: [], closes: 0 };
    let pendingMediaCb = null;
    const mediaStatus = media || { hasVideo: false };
    const cardSpeed = doc.getElementById('card-speed-select');
    cardSpeed.options = speedOptionsFromHtml();
    cardSpeed.value = '1.0';
    const chrome = {
        tabs: {
            query: (q, cb) => cb([{ id: 1, url: 'https://example.com/watch', title: 'Tab Title' }]),
            create: (o) => calls.tabsCreate.push(o),
            sendMessage: (tabId, msg, opts, cb) => {
                if (typeof opts === 'function') { cb = opts; opts = {}; }
                calls.tabsSend.push({ tabId, msg, opts });
                if (msg.action === 'GET_MEDIA_STATUS') {
                    if (deferMedia) { pendingMediaCb = cb; return; }
                    cb({ ...mediaStatus });
                    return;
                }
                if (msg.action === 'GET_METADATA') {
                    cb({ url: 'https://youtube.com/watch?v=abc', title: 'Saved Title', site: 'YouTube' });
                    return;
                }
                if (cb) cb({ status: 'ok' });
            },
        },
        runtime: {
            sendMessage: (msg, cb) => {
                calls.runtimeSend.push(msg);
                if (msg.type === 'GET_TARGET_FRAME' && cb) { cb({ frameId: targetFrameId }); return undefined; }
                if (cb) cb(undefined);
                return Promise.resolve();
            },
        },
        storage: {
            local: {
                get: (keys, cb) => cb({ ...local }),
                set: (obj, cb) => { calls.storageSets.push(['local', obj]); if (cb) cb(); return Promise.resolve(); },
            },
            sync: {
                get: (keys, cb) => cb({}),
                set: (obj) => { calls.storageSets.push(['sync', obj]); return syncSetImpl ? syncSetImpl(obj) : Promise.resolve(); },
            },
        },
    };
    const sandbox = {
        document: doc,
        chrome,
        addEventListener: (t, f) => doc.addEventListener(t, f),
        close: () => { calls.closes++; },
        setTimeout: (cb, ms, ...a) => timers.setTimeout(cb, ms, ...a),
        clearTimeout: (id) => timers.clearTimeout(id),
        setInterval: (cb, ms) => { intervals.push({ cb, ms }); return intervals.length; },
        clearInterval: () => {},
    };
    runInSandbox('popup.js', sandbox);
    doc.dispatch('DOMContentLoaded', {});
    const el = (id) => doc.getElementById(id);
    const click = (id, ev = {}) => (el(id).listeners.click || []).forEach((f) => f({ stopPropagation() {}, target: el(id), ...ev }));
    return {
        doc, timers, intervals, calls, el, click, sandbox,
        flushMedia: (res) => { const cb = pendingMediaCb; pendingMediaCb = null; if (cb) cb(res); },
        mediaCallCount: () => calls.tabsSend.filter((c) => c.msg.action === 'GET_MEDIA_STATUS').length,
        updateSettingsCalls: () => calls.tabsSend.filter((c) => c.msg.action === 'UPDATE_SETTINGS'),
    };
}

test('popup: live-stream Infinity duration renders as 0:00, finite unchanged', async () => {
    const media = { hasVideo: true, hostname: 'example.com', title: 'Live', paused: true, currentTime: 5, duration: Infinity };
    const { el, intervals } = loadPopup({ media });
    await flushMicro(); // poll handler is async
    assert.equal(el('time-duration').innerText, '0:00');
    media.duration = 3661;
    intervals[0].cb(); // next poll picks up the finite duration
    await flushMicro();
    assert.equal(el('time-duration').innerText, '61:01');
});

test('popup: overlapping polls are skipped while one is in flight', async () => {
    const { intervals, flushMedia, mediaCallCount } = loadPopup({ deferMedia: true });
    assert.equal(mediaCallCount(), 1); // initial poll in flight
    intervals[0].cb();
    intervals[0].cb();
    assert.equal(mediaCallCount(), 1); // skipped, not stacked
    flushMedia({ hasVideo: false });
    await flushMicro();
    intervals[0].cb();
    assert.equal(mediaCallCount(), 2); // polling resumes after completion
    flushMedia({ hasVideo: false });
});

test('popup: speed select matches options numerically (2.0 not blank)', () => {
    const { el } = loadPopup({ local: { cs_playback_speed: 2 } });
    assert.equal(el('card-speed-select').value, '2.0');
    const atDefault = loadPopup({ local: { cs_playback_speed: 1.0 } });
    assert.equal(atDefault.el('card-speed-select').value, '1.0');
});

test('popup: corrupt stored speed and volume fall back to defaults', () => {
    const { el } = loadPopup({ local: { cs_playback_speed: 'fast', cs_global_volume: 'loud' } });
    assert.equal(el('card-speed-select').value, '1.0');
    assert.equal(Number(el('volume-slider').value), 100);
    assert.equal(el('volume-val').innerText, '100%');
});

test('popup: volume drag coalesces settings sync; change flushes', () => {
    const { el, timers, updateSettingsCalls } = loadPopup();
    const slider = el('volume-slider');
    const input = slider.listeners.input[0];
    const change = slider.listeners.change && slider.listeners.change[0];
    assert.ok(input, 'volume input handler');
    for (const v of ['40', '50', '60']) input({ target: { value: v } });
    assert.equal(el('volume-val').innerText, '60%'); // label instant
    assert.equal(updateSettingsCalls().length, 0); // sync deferred
    timers.tick(200);
    assert.equal(updateSettingsCalls().length, 1);
    assert.equal(updateSettingsCalls()[0].msg.settings.globalVolume, 0.6);
    input({ target: { value: '70' } });
    assert.ok(change, 'volume change handler flushes pending save');
    change({ target: { value: '70' } });
    assert.equal(updateSettingsCalls().length, 2);
    assert.equal(updateSettingsCalls()[1].msg.settings.globalVolume, 0.7);
});

test('popup: sync storage returning undefined does not throw', () => {
    const { el, timers, click } = loadPopup({ syncSetImpl: () => undefined });
    assert.doesNotThrow(() => {
        click('toggle-adskipper');
        timers.tick(600);
    });
    assert.ok(el('toggle-adskipper').classList.contains('active') === false);
});

test('popup: Watch Later titles render as text, never as HTML', () => {
    const evil = '"><img src=x onerror=alert(1)>';
    const { el } = loadPopup({
        local: {
            cs_watch_later: [{
                id: 1, title: evil, url: 'https://example.com/v',
                site: '<script>alert(2)</script>', date: '1/1/2026',
            }],
        },
    });
    const list = el('wl-list');
    let titleEl = null;
    let sawImg = false;
    let sawScriptTag = false;
    walkAll(list, (n) => {
        if (n._classes.has('wl-title')) titleEl = n;
        if (n.tagName === 'IMG') sawImg = true;
        if (n.tagName === 'SCRIPT') sawScriptTag = true;
    });
    assert.ok(titleEl, 'wl-title rendered');
    assert.equal(titleEl.textContent, evil);
    assert.equal(titleEl.getAttribute('title'), evil);
    assert.equal(sawImg, false);
    assert.equal(sawScriptTag, false);
    assert.ok(!list.children[0].innerHTML.includes('<img'), 'payload must not enter innerHTML');
});

test('popup: Save Video asks the elected frame, not always frame 0', async () => {
    const { click, calls } = loadPopup({ targetFrameId: 7 });
    click('btn-save-wl');
    await flushMicro();
    const meta = calls.tabsSend.find((c) => c.msg.action === 'GET_METADATA');
    assert.ok(meta, 'GET_METADATA sent');
    assert.equal(meta.opts.frameId, 7);
    const wlSave = calls.storageSets.find(([, o]) => o.cs_watch_later);
    assert.ok(wlSave, 'item persisted locally');
    assert.equal(wlSave[1].cs_watch_later[0].url, 'https://youtube.com/watch?v=abc');
});

// ---------- static pins ----------
test('static: manifest parses and its version matches the README badge', () => {
    const manifest = JSON.parse(read('manifest.json'));
    assert.equal(manifest.manifest_version, 3);
    const badge = read('README.md').match(/badge\/version-([0-9.]+)-blue/);
    assert.ok(badge, 'README version badge present');
    assert.equal(badge[1], manifest.version);
});

test('static: popup speed options cover the full 0.25x-3.5x quarter range', () => {
    const values = speedOptionsFromHtml().map((o) => parseFloat(o.value)).sort((a, b) => a - b);
    const expected = [];
    for (let v = 0.25; v <= 3.5; v += 0.25) expected.push(Math.round(v * 100) / 100);
    assert.deepEqual(values, expected);
});

test('static: README does not claim features the code lacks', () => {
    const readme = read('README.md');
    assert.ok(!/10-band/i.test(readme), 'no 10-band EQ claim (code has 2 filters, 4 presets)');
    assert.ok(!/custom tuning/i.test(readme), 'no custom-tuning claim (no such UI)');
    assert.ok(!/autoplay blocking/i.test(readme), 'no autoplay-blocking claim (not implemented)');
});



