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
    const rafCbs = [];
    const sandbox = {
        document: doc,
        chrome,
        location: { hostname, href: `https://${hostname}/watch` },
        navigator: { userActivation: { hasBeenActive: true } },
        AudioContext: MockAudioContext,
        requestAnimationFrame: (cb) => { rafCbs.push(cb); return rafCbs.length; },
        cancelAnimationFrame: () => {},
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
    const flushRaf = () => { const cbs = rafCbs.splice(0, rafCbs.length); cbs.forEach((cb) => cb(0)); };
    return { doc, timers, intervals, winListeners, storageSets, sentRuntime, sendToContent, keydown, sandbox, rafCbs, flushRaf };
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
    const { doc, sendToContent, timers } = loadContent({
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
    timers.tick(600); // sync writes are debounced in the content script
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

// ---------- second pass: content.js ----------
test('content2: A-B loop with B at or before A does not stick at A', () => {
    const { doc, keydown } = loadContent();
    const v = makeVideo({ currentTime: 50 });
    doc._videos.push(v);
    keydown({ key: '[', code: 'BracketLeft' }); // A = 50
    v.currentTime = 10;
    keydown({ key: ']', code: 'BracketRight' }); // B = 10 <= A: invalid
    v.currentTime = 60;
    doc.dispatch('timeupdate', { target: v });
    assert.equal(v.currentTime, 60); // no snap-back to A for an inactive loop
    v.currentTime = 55;
    keydown({ key: ']', code: 'BracketRight' }); // B = 55 > A: valid again
    v.currentTime = 56;
    doc.dispatch('timeupdate', { target: v });
    assert.equal(v.currentTime, 50); // valid loop still wraps to A
});

test('content2: unknown EQ preset is normalized to flat, not persisted', () => {
    const { doc, winListeners, sendToContent, storageSets } = loadContent();
    (winListeners.pointerdown || []).forEach((f) => f({})); // hasUserInteracted
    const v = makeVideo();
    doc._videos.push(v);
    doc.dispatch('play', { target: v }); // connects EQ with flat gains
    sendToContent({ action: 'UPDATE_SETTINGS', settings: { eqPreset: 'bogus' } });
    const eqWrites = storageSets.filter(([, o]) => 'cs_eq_preset' in o).map(([, o]) => o.cs_eq_preset);
    assert.equal(eqWrites.at(-1), 'flat');
    assert.equal(v.__sfEq.bassFilter.gain.value, 0);
});

test('content2: ad-restore preserves mute that predates the ad break', () => {
    const { doc, intervals } = loadContent();
    const adTick = intervals.find((i) => i.ms === 500).cb;
    const wasMuted = makeVideo({ muted: true, currentSrc: 'https://cdn.example.com/ad/clip.mp4' });
    wasMuted.dataset.sfUserMuted = 'true';
    const wasLoud = makeVideo({ muted: false, currentSrc: 'https://cdn.example.com/ad/clip.mp4' });
    doc._videos.push(wasMuted, wasLoud);
    adTick();
    assert.equal(wasMuted.dataset.sfIsAd, 'true');
    assert.equal(wasMuted.playbackRate, 16);
    wasMuted.currentSrc = 'https://cdn.example.com/movie.mp4';
    wasLoud.currentSrc = 'https://cdn.example.com/movie.mp4';
    adTick();
    assert.equal(wasMuted.muted, true); // pre-ad user mute survives the break
    assert.equal(wasMuted.playbackRate, 1);
    assert.equal(wasLoud.muted, false); // control: unmuted stays unmuted
});

test('content2: hotkey guard respects a focused button', () => {
    const { doc, keydown } = loadContent();
    const v = makeVideo({ paused: true });
    doc._videos.push(v);
    doc.activeElement = new FakeEl('button');
    keydown({ key: ' ', code: 'Space' });
    assert.equal(v.paused, true); // Space belongs to the focused control
    doc.activeElement = new FakeEl('body');
    keydown({ key: ' ', code: 'Space' });
    assert.equal(v.paused, false); // control: body focus still toggles
});

test('content2: Ctrl/Meta+F and Ctrl+Space are not hijacked', () => {
    const { doc, keydown } = loadContent();
    const parent = new FakeEl('div');
    let enterCalls = 0;
    parent.requestFullscreen = () => { enterCalls++; return Promise.resolve(); };
    const v = makeVideo({ paused: true });
    v.parentElement = parent;
    doc._videos.push(v);
    keydown({ key: 'f', code: 'KeyF', ctrlKey: true });
    assert.equal(enterCalls, 0);
    keydown({ key: ' ', code: 'Space', ctrlKey: true });
    assert.equal(v.paused, true);
    keydown({ key: 'f', code: 'KeyF' });
    assert.equal(enterCalls, 1); // control: plain F still toggles
});

test('content2: rejected AudioContext.resume() is handled', async () => {
    const orig = MockAudioContext.prototype.resume;
    let resumeCalls = 0;
    MockAudioContext.prototype.resume = () => { resumeCalls++; return Promise.reject(new Error('resume denied')); };
    try {
        const { doc, winListeners, sandbox } = loadContent();
        // initAudioEqualizer only calls resume() when the context starts
        // suspended, so the fake context must start that way.
        sandbox.AudioContext = class extends MockAudioContext {
            constructor() { super(); this.state = 'suspended'; }
        };
        (winListeners.pointerdown || []).forEach((f) => f({}));
        const v = makeVideo();
        doc._videos.push(v);
        unhandled.length = 0;
        doc.dispatch('play', { target: v });
        assert.equal(resumeCalls, 1); // prove resume() really ran
        await assertNoUnhandled('audio resume');
    } finally {
        MockAudioContext.prototype.resume = orig;
    }
});

test('content2: TOGGLE_PLAY handles a synchronous play() throw', () => {
    const { doc, sendToContent } = loadContent();
    const v = makeVideo({ paused: true });
    v.play = () => { throw new Error('sync play boom'); };
    doc._videos.push(v);
    const r = sendToContent({ action: 'TOGGLE_PLAY' });
    assert.deepEqual(r.responses, [{ paused: true }]);
    assert.equal(r.ret, false);
});

test('content2: rapid speed hotkeys coalesce sync writes into one', () => {
    const { doc, keydown, timers, storageSets } = loadContent();
    const v = makeVideo();
    doc._videos.push(v);
    for (let i = 0; i < 3; i++) keydown({ key: '+', code: 'Equal', shiftKey: true });
    const syncSpeed = () => storageSets.filter(([k, o]) => k === 'sync' && 'cs_playback_speed' in o);
    assert.equal(syncSpeed().length, 0); // sync write still pending (local is instant)
    timers.tick(600);
    assert.equal(syncSpeed().length, 1);
    assert.equal(syncSpeed()[0][1].cs_playback_speed, 1.75);
});

// ---------- second pass: popup.js ----------
test('popup2: unknown stored EQ preset falls back to flat, not a blank select', () => {
    const bogus = loadPopup({ local: { cs_eq_preset: 'bogus' } });
    assert.equal(bogus.el('eq-select').value, 'flat');
    const vocal = loadPopup({ local: { cs_eq_preset: 'vocal' } });
    assert.equal(vocal.el('eq-select').value, 'vocal'); // control
});

test('popup2: non-array stored Watch Later list cannot crash the popup', () => {
    const { el } = loadPopup({ local: { cs_watch_later: 'junk-string' } });
    assert.equal(el('wl-count').innerText, '0');
});

test('popup2: junk Watch Later items are dropped, real items survive', () => {
    const { el } = loadPopup({
        local: {
            cs_watch_later: [
                {},
                null,
                { id: 5, title: 'Real One', url: 'https://example.com/real', site: 'Ex', date: '1/2/2026' },
                { id: 6, title: 'No URL here' },
            ],
        },
    });
    assert.equal(el('wl-count').innerText, '1');
    let title = null;
    walkAll(el('wl-list'), (n) => { if (n._classes.has('wl-title')) title = n; });
    assert.ok(title, 'valid item rendered');
    assert.equal(title.textContent, 'Real One');
});

test('popup2: undefined tabs from tabs.query cannot throw in poll or Save', async () => {
    const p1 = loadPopup();
    p1.sandbox.chrome.tabs.query = (q, cb) => cb(undefined);
    assert.doesNotThrow(() => p1.intervals[0].cb());
    await flushMicro();
    const p2 = loadPopup();
    p2.sandbox.chrome.tabs.query = (q, cb) => cb(undefined);
    assert.doesNotThrow(() => p2.click('btn-save-wl'));
});

test('popup2: stored auto-unmute/mini-HUD/force-HD survive a popup settings save', () => {
    const stored = loadPopup({ local: { cs_mini_hud: false, cs_auto_unmute: false, cs_force_high_res: false } });
    stored.click('toggle-adskipper');
    const msg = stored.updateSettingsCalls()[0].msg.settings;
    assert.equal(msg.miniHudEnabled, false);
    assert.equal(msg.autoUnmuteEnabled, false);
    assert.equal(msg.forceHighResEnabled, false);
    const dflt = loadPopup();
    dflt.click('toggle-adskipper');
    const dmsg = dflt.updateSettingsCalls()[0].msg.settings;
    assert.equal(dmsg.miniHudEnabled, true); // control: defaults unchanged
});

test('popup2: tabs.create and Watch Later delete-write rejections are handled', async () => {
    const p = loadPopup({
        local: { cs_watch_later: [{ id: 1, title: 'T', url: 'https://example.com/v', site: 'Ex', date: 'd' }] },
    });
    p.sandbox.chrome.tabs.create = () => Promise.reject(new Error('invalid url'));
    p.sandbox.chrome.storage.local.set = () => Promise.reject(new Error('quota'));
    unhandled.length = 0;
    p.click('btn-donate');
    let playBtn = null;
    let delBtn = null;
    walkAll(p.el('wl-list'), (n) => {
        if (n._classes.has('wl-btn-play')) playBtn = n;
        if (n._classes.has('wl-btn-del')) delBtn = n;
    });
    assert.ok(playBtn && delBtn, 'WL buttons rendered');
    playBtn.listeners.click[0]({ stopPropagation() {} });
    delBtn.listeners.click[0]({ stopPropagation() {} });
    await assertNoUnhandled('tabs.create + WL delete write');
});

test('popup2: synchronous tabs.sendMessage throw does not wedge polling', async () => {
    const media = { hasVideo: true, hostname: 'example.com', title: 'T2', paused: true, currentTime: 0, duration: 100 };
    const p = loadPopup({ media });
    await flushMicro();
    assert.equal(p.el('gmc-title').innerText, 'T2');
    const orig = p.sandbox.chrome.tabs.sendMessage;
    p.sandbox.chrome.tabs.sendMessage = () => { throw new Error('sync send boom'); };
    unhandled.length = 0;
    p.intervals[0].cb();
    await flushMicro();
    await assertNoUnhandled('sendToFrame sync throw');
    p.sandbox.chrome.tabs.sendMessage = orig;
    p.intervals[0].cb(); // poll flag must have cleared despite the throw
    await flushMicro();
    assert.equal(p.el('gmc-title').innerText, 'T2');
});

// ---------- second pass: static pins ----------
test('static2: every getElementById in popup.js exists in popup.html (or is created)', () => {
    const html = read('popup.html');
    const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
    const jsIds = new Set([...read('popup.js').matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]));
    // sf-popup-toast is created dynamically by popupToast() when absent.
    for (const id of jsIds) assert.ok(htmlIds.has(id) || id === 'sf-popup-toast', `missing #${id}`);
});

test('static2: no network egress calls in background, content, or popup scripts', () => {
    for (const f of ['background.js', 'content.js', 'popup.js']) {
        assert.ok(!/\bfetch\s*\(|XMLHttpRequest|\bWebSocket\b|sendBeacon|\bEventSource\b|importScripts/.test(read(f)), `${f} must not call the network`);
    }
});

test('static2: icon PNG dimensions match their filenames and the manifest', () => {
    const manifest = JSON.parse(read('manifest.json'));
    for (const n of [16, 32, 48, 128]) {
        const buf = fs.readFileSync(path.join(ROOT, 'icons', `icon${n}.png`));
        assert.equal(buf.subarray(1, 4).toString(), 'PNG');
        assert.equal(buf.readUInt32BE(16), n, `icon${n} width`);
        assert.equal(buf.readUInt32BE(20), n, `icon${n} height`);
        assert.equal(manifest.icons[String(n)], `icons/icon${n}.png`);
    }
});

// ---------- third pass: buildability, README accuracy, security ----------
test('pass3: manifest name and description fit documented Chrome limits (45/132)', () => {
    const manifest = JSON.parse(read('manifest.json'));
    assert.ok(manifest.name.length <= 45, `name is ${manifest.name.length} chars (limit 45)`);
    assert.ok(manifest.description.length <= 132, `description is ${manifest.description.length} chars (limit 132)`);
});

test('pass3: README privacy section matches storage.sync and title-poll behavior', () => {
    const readme = read('README.md');
    // Settings are written to chrome.storage.sync (content.js saveSetting,
    // popup.js saveSettings), so "nothing is uploaded anywhere" overclaims.
    assert.ok(!/nothing is uploaded anywhere/i.test(readme), 'absolute no-upload claim must go (sync writes exist)');
    assert.ok(/own sync/i.test(readme), 'README must disclose Chrome sync for settings');
    // GET_MEDIA_STATUS returns the page title on every popup poll for
    // display, not only for Watch Later labels.
    assert.ok(!/only to label Watch Later/i.test(readme), 'title is also read for popup display on every poll');
});

test('pass3: manifest exposes nothing to web pages or other extensions by default', () => {
    const manifest = JSON.parse(read('manifest.json'));
    // Absence is the safe MV3 default: pages and other extensions cannot
    // message this extension or fetch its files unless these are declared.
    assert.equal(manifest.externally_connectable, undefined);
    assert.equal(manifest.web_accessible_resources, undefined);
});

// ---------- fourth pass: performance (measurable waste) ----------
test('content4: ad-skipper tick on a video-less frame costs one video scan, not thirteen', () => {
    const { doc, intervals } = loadContent();
    const btn = { clicks: 0, offsetParent: {}, click() { this.clicks++; } };
    const selectors = [];
    doc.querySelectorAll = (sel) => {
        selectors.push(sel);
        if (sel === 'video') return [...doc._videos];
        return [btn];
    };
    const adTick = intervals.find((i) => i.ms === 500).cb;
    adTick();
    assert.deepEqual(selectors, ['video'], `video-less tick queries: ${selectors.join(', ')}`);
    assert.equal(btn.clicks, 0); // no video to skip an ad on: skip buttons untouched
});

test('content4: ad-skipper still clicks skip buttons when a video is present (control)', () => {
    const { doc, intervals } = loadContent();
    const v = makeVideo({ currentSrc: 'https://cdn.example.com/movie.mp4' });
    doc._videos.push(v);
    const btn = { clicks: 0, offsetParent: {}, click() { this.clicks++; } };
    doc.querySelectorAll = (sel) => (sel === 'video' ? [...doc._videos] : [btn]);
    intervals.find((i) => i.ms === 500).cb();
    assert.ok(btn.clicks > 0, 'skip button clicked while a video exists');
    assert.equal(v.playbackRate, 1); // control: content video not sped up
});

test('content4: polling passes query page-ad state once per tick, not once per video', () => {
    const { doc, intervals } = loadContent();
    const vids = [makeVideo({ playbackRate: 5 }), makeVideo({ playbackRate: 5 }), makeVideo({ playbackRate: 5 })];
    doc._videos.push(...vids);
    let pageAdNow = false;
    let pageQueries = 0;
    doc.querySelector = (sel) => {
        if (sel.includes('.ad-showing')) { pageQueries++; return pageAdNow ? {} : null; }
        return null;
    };
    const persistTick = intervals[0].cb; // 1000 ms persistence pass, registered first
    const unmuteTick = intervals.at(-1).cb; // 1000 ms auto-unmute pass, registered last
    persistTick();
    assert.equal(pageQueries, 1, 'persistence pass page-ad queries');
    assert.ok(vids.every((v) => v.playbackRate === 1), 'content videos still enforced');
    pageQueries = 0;
    unmuteTick();
    assert.equal(pageQueries, 1, 'auto-unmute pass page-ad queries');
    // Control: a page-level ad state still marks every video as an ad.
    pageAdNow = true;
    pageQueries = 0;
    vids.forEach((v) => { v.playbackRate = 5; });
    persistTick();
    assert.equal(pageQueries, 1, 'ad-state pass page-ad queries');
    assert.ok(vids.every((v) => v.playbackRate === 5), 'ad videos left alone by persistence');
});

test('content4: a scroll storm coalesces to one video scan per animation frame', () => {
    const { doc, winListeners, flushRaf } = loadContent();
    doc._videos.push(makeVideo());
    let videoScans = 0;
    doc.querySelectorAll = (sel) => {
        if (sel === 'video') videoScans++;
        return sel === 'video' ? [...doc._videos] : [];
    };
    const scroll = (winListeners.scroll || []);
    assert.ok(scroll.length > 0, 'scroll handler registered');
    for (let i = 0; i < 20; i++) scroll.forEach((f) => f({}));
    assert.equal(videoScans, 0, 'no scan before the frame runs');
    flushRaf();
    assert.equal(videoScans, 1, 'one scan for twenty scroll events');
    (winListeners.resize || []).forEach((f) => f({}));
    flushRaf();
    assert.equal(videoScans, 2, 'resize coalesces the same way');
});

test('content4: HUD mousemove repositioning reads rects once per frame, not per event', () => {
    const { doc, winListeners, flushRaf } = loadContent();
    const container = new FakeEl('div');
    const v = makeVideo({ paused: false });
    v.parentElement = container;
    doc._videos.push(v);
    doc.dispatch('play', { target: v }); // creates HUD, binds container mousemove
    let rects = 0;
    v.getBoundingClientRect = () => { rects++; return { width: 640, height: 360, top: 0, left: 0, right: 640, bottom: 360 }; };
    const mousemove = container.listeners.mousemove && container.listeners.mousemove[0];
    assert.ok(mousemove, 'container mousemove handler bound');
    for (let i = 0; i < 30; i++) mousemove({});
    assert.equal(rects, 0, 'no rect read before the frame runs');
    flushRaf();
    assert.equal(rects, 1, 'one rect read for thirty mousemove events');
    assert.ok(winListeners, 'keydown/scroll space');
});

// ---------- fourth pass: accessibility (unreachable controls) ----------
test('popup4: switches carry switch state and operate by keyboard', async () => {
    const p = loadPopup();
    const ad = p.el('toggle-adskipper');
    const next = p.el('toggle-autonext');
    const amb = p.el('toggle-ambient');
    assert.equal(ad.getAttribute('aria-checked'), 'true');
    assert.equal(next.getAttribute('aria-checked'), 'true');
    assert.equal(amb.getAttribute('aria-checked'), 'false'); // matches the inactive class
    let prevented = false;
    amb.dispatch('keydown', { key: 'Enter', target: amb, preventDefault() {} });
    assert.equal(amb.getAttribute('aria-checked'), 'true');
    assert.ok(amb.classList.contains('active'));
    amb.dispatch('keydown', { key: 'a', target: amb, preventDefault() {} });
    assert.equal(amb.getAttribute('aria-checked'), 'true', 'unrelated keys do not toggle');
    ad.dispatch('keydown', { key: ' ', target: ad, preventDefault() { prevented = true; } });
    assert.equal(ad.getAttribute('aria-checked'), 'false');
    assert.equal(prevented, true, 'Space must not scroll the popup');
    const off = loadPopup({ local: { cs_auto_next: false } });
    assert.equal(off.el('toggle-autonext').getAttribute('aria-checked'), 'false', 'stored-off loads unchecked');
    assert.ok(!off.el('toggle-autonext').classList.contains('active'));
});

test('popup4: Watch Later drawer row operates by keyboard with expanded state in sync', async () => {
    const p = loadPopup();
    const row = p.el('row-wl-toggle');
    const cont = p.el('wl-container');
    assert.equal(row.getAttribute('aria-expanded'), 'false');
    assert.ok(!cont.classList.contains('open'));
    row.dispatch('keydown', { key: 'Enter', target: row, preventDefault() {} });
    assert.ok(cont.classList.contains('open'));
    assert.equal(row.getAttribute('aria-expanded'), 'true');
    // Keys aimed at the inner Save button belong to the button, not the row.
    row.dispatch('keydown', { key: 'Enter', target: p.el('btn-save-wl'), preventDefault() {} });
    assert.ok(cont.classList.contains('open'), 'row handler ignored a button-targeted key');
    row.dispatch('keydown', { key: ' ', target: row, preventDefault() {} });
    assert.ok(!cont.classList.contains('open'));
    assert.equal(row.getAttribute('aria-expanded'), 'false');
    // Saving a video opens the drawer programmatically; state must follow.
    p.click('btn-save-wl');
    await flushMicro();
    assert.ok(cont.classList.contains('open'));
    assert.equal(row.getAttribute('aria-expanded'), 'true');
});

test('popup4: play/pause button label follows the playback state', async () => {
    const media = { hasVideo: true, hostname: 'example.com', title: 'T', paused: true, currentTime: 0, duration: 100 };
    const p = loadPopup({ media });
    await flushMicro();
    assert.equal(p.el('btn-play-pause').getAttribute('aria-label'), 'Play');
    media.paused = false;
    p.intervals[0].cb();
    await flushMicro();
    assert.equal(p.el('btn-play-pause').getAttribute('aria-label'), 'Pause');
});

test('popup4: Watch Later delete button names the item it removes', () => {
    const p = loadPopup({
        local: { cs_watch_later: [{ id: 1, title: 'Real One', url: 'https://example.com/v', site: 'Ex', date: 'd' }] },
    });
    let delBtn = null;
    walkAll(p.el('wl-list'), (n) => { if (n._classes.has('wl-btn-del')) delBtn = n; });
    assert.ok(delBtn, 'delete button rendered');
    assert.match(delBtn.getAttribute('aria-label') || '', /Remove.*Real One/);
});

// ---------- fourth pass: static pins ----------
test('pass4: switches and drawer row carry keyboard and ARIA wiring in the HTML', () => {
    const html = read('popup.html');
    for (const id of ['toggle-adskipper', 'toggle-autonext', 'toggle-ambient']) {
        const tag = html.match(new RegExp(`<div[^>]*id="${id}"[^>]*>`));
        assert.ok(tag, `${id} present`);
        assert.ok(tag[0].includes('tabindex="0"'), `${id} is focusable`);
        assert.ok(tag[0].includes('role="switch"'), `${id} exposes switch role`);
        assert.ok(/aria-checked="(true|false)"/.test(tag[0]), `${id} starts with a checked state`);
        assert.ok(tag[0].includes('aria-label="'), `${id} has an accessible name`);
    }
    const row = html.match(/<div[^>]*id="row-wl-toggle"[^>]*>/)[0];
    assert.ok(row.includes('tabindex="0"'), 'drawer row is focusable');
    assert.ok(row.includes('role="button"'), 'drawer row exposes button role');
    assert.ok(row.includes('aria-expanded="false"'), 'drawer starts collapsed');
});

test('pass4: controls with no other name source carry aria-labels', () => {
    const html = read('popup.html');
    for (const id of ['gmc-scrubber', 'volume-slider', 'eq-select']) {
        const tag = html.match(new RegExp(`<(input|select)[^>]*id="${id}"[^>]*>`));
        assert.ok(tag, `${id} present`);
        assert.ok(tag[0].includes('aria-label="'), `${id} has an accessible name`);
    }
});

test('pass4: focus is visible on popup controls and HUD buttons', () => {
    const html = read('popup.html');
    assert.ok(/\.gmc-switch:focus-visible[\s\S]{0,80}outline:/.test(html), 'switch focus ring');
    assert.ok(/:focus-visible\s*\{[^}]*outline:\s*2px/.test(html), 'select/range focus ring replaces outline:none');
    assert.ok(read('content.js').includes('.sf-hud-btn:focus-visible'), 'HUD buttons get a focus ring style');
});

test('pass4: popup text colors meet WCAG AA contrast on their backgrounds (verified sound)', () => {
    const css = read('popup.html');
    const hex = (name) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))[1];
    const lum = (h) => {
        const parts = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
            .map((x) => (x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)));
        return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2];
    };
    const ratio = (a, b) => {
        const [hi, lo] = lum(a) > lum(b) ? [lum(a), lum(b)] : [lum(b), lum(a)];
        return (hi + 0.05) / (lo + 0.05);
    };
    const card = hex('gmc-card');
    const pairs = [
        ['text-primary', card], ['text-secondary', card], ['text-secondary', hex('gmc-bg')],
        ['gmc-blue', card], ['accent-gold', card], ['accent-cyan', card], ['accent-green', card],
    ];
    for (const [fg, bg] of pairs) {
        const r = ratio(hex(fg), bg);
        assert.ok(r >= 4.5, `${fg} on ${bg} is ${r.toFixed(2)}:1 (AA needs 4.5)`);
    }
    assert.ok(ratio('#8a92a6', card) >= 4.5, 'Watch Later meta text meets AA');
    assert.ok(ratio('#ff5f56', card) >= 4.5, 'delete/clear red meets AA');
});



