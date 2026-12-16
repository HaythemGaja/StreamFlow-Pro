document.addEventListener('DOMContentLoaded', () => {
    let adSkipperEnabled = true;
    let persistentSpeed = 1.0;
    let globalVolume = 1.0;
    let currentEqPreset = 'flat';
    let autoNextEnabled = true;
    let ambientGlowEnabled = false;
    // No popup UI rows for these three; load and re-send the stored
    // values instead of clobbering them to true on every save.
    let autoUnmuteEnabled = true;
    let miniHudEnabled = true;
    let forceHighResEnabled = true;
    let watchLaterList = [];
    let durationSec = 0;
    let isDraggingScrubber = false;
    let lastKnownPaused = true; // mirrors the video state for the play/pause icon

    // Same validation as the content script: ignore non-finite stored
    // values, clamp speed to 0.25x-3.5x and volume to 0-1.
    function validSpeed(value) {
        const n = parseFloat(value);
        if (!Number.isFinite(n)) return null;
        return Math.min(3.5, Math.max(0.25, n));
    }
    function validVolume(value) {
        const n = parseFloat(value);
        if (!Number.isFinite(n)) return null;
        return Math.min(1.0, Math.max(0.0, n));
    }
    function ignoreRejection(p) {
        if (p && typeof p.catch === 'function') p.catch(() => {});
    }

    // Elements
    const gmcDomain = document.getElementById('gmc-domain');
    const gmcTitle = document.getElementById('gmc-title');
    const btnPlayPause = document.getElementById('btn-play-pause');
    const gmcScrubber = document.getElementById('gmc-scrubber');
    const timeCurrent = document.getElementById('time-current');
    const timeDuration = document.getElementById('time-duration');
    const cardSpeedSelect = document.getElementById('card-speed-select');
    const volumeSlider = document.getElementById('volume-slider');
    const volumeVal = document.getElementById('volume-val');
    const eqSelect = document.getElementById('eq-select');
    const toggleAdskipper = document.getElementById('toggle-adskipper');
    const toggleAutonext = document.getElementById('toggle-autonext');
    const toggleAmbient = document.getElementById('toggle-ambient');
    const wlCount = document.getElementById('wl-count');
    const wlList = document.getElementById('wl-list');
    const wlContainer = document.getElementById('wl-container');
    const wlRow = document.getElementById('row-wl-toggle');

    // The settings switches are divs (tabindex/role/aria-checked in the
    // HTML): keep the ARIA state in step with the .active class and let
    // Enter/Space operate them like a click for keyboard users.
    function syncSwitch(el, on) {
        el.classList.toggle('active', on);
        el.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    function bindSwitch(el, toggle) {
        el.addEventListener('click', toggle);
        el.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
                e.preventDefault();
                toggle();
            }
        });
    }
    // One place writes the drawer state so aria-expanded can never drift
    // from the .open class (row click, keyboard, and Save Video paths).
    function setWlOpen(open) {
        wlContainer.classList.toggle('open', open);
        wlRow.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    // ---- Close button: extension popups support window.close() ----
    document.getElementById('btn-close').addEventListener('click', () => window.close());
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') window.close();
    });

    // ---- Donations ----
    // Support the creator via Ko-fi. The page runs under the StreamFlow Pro
    // brand name, so no personal details are exposed to donors.
    const DONATE_URL = 'https://ko-fi.com/streamflowpro';

    function openDonatePage() {
        if (!DONATE_URL || DONATE_URL.includes('yourname')) {
            popupToast('☕ Donations opening soon — thanks for the support!');
            return;
        }
        ignoreRejection(chrome.tabs.create({ url: DONATE_URL }));
    }
    document.getElementById('btn-donate').addEventListener('click', (e) => {
        e.stopPropagation();
        openDonatePage();
    });
    document.getElementById('row-donate').addEventListener('click', openDonatePage);

    // ---- GitHub repo link ----
    const GITHUB_URL = 'https://github.com/HaythemGaja/StreamFlow-Pro';
    document.getElementById('btn-github').addEventListener('click', (e) => {
        e.stopPropagation();
        ignoreRejection(chrome.tabs.create({ url: GITHUB_URL }));
    });

    // ---- Small inline toast (replaces alert()) ----
    function popupToast(text) {
        let t = document.getElementById('sf-popup-toast');
        if (!t) {
            t = document.createElement('div');
            t.id = 'sf-popup-toast';
            t.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);background:#0f121a;color:#a8c7fa;padding:8px 14px;border-radius:8px;z-index:9999;font-size:11px;font-weight:600;border:1px solid #8ab4f8;box-shadow:0 6px 20px rgba(0,0,0,.6);max-width:90%;text-align:center;';
            document.body.appendChild(t);
        }
        t.innerText = text;
        t.style.display = 'block';
        clearTimeout(t.__timer);
        t.__timer = setTimeout(() => { t.style.display = 'none'; }, 2200);
    }

    function formatTime(s) {
        if (!Number.isFinite(s) || s <= 0) return '0:00';
        const m = Math.floor(s / 60);
        const sec = Math.floor(s % 60);
        return `${m}:${sec < 10 ? '0' : ''}${sec}`;
    }

    function setPlayIcon(paused) {
        lastKnownPaused = paused;
        // The static title cannot convey state; the accessible name can.
        btnPlayPause.setAttribute('aria-label', paused ? 'Play' : 'Pause');
        const svgPath = btnPlayPause.querySelector('svg path');
        if (svgPath) {
            svgPath.setAttribute('d', paused ? 'M8 5v14l11-7z' : 'M6 19h4V5H6v14zm8-14v14h4V5h-4z');
        }
    }

    // ---- Targeted messaging: talk to exactly ONE frame ----
    // The background service worker remembers which frame owns the video the
    // user is watching (VIDEO_ACTIVE). We send commands there, falling back to
    // the top frame (0) when unknown or unreachable.
    function withTargetTab(cb) {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (!tabs || !tabs[0]) { cb(null, 0); return; }
            const tabId = tabs[0].id;
            chrome.runtime.sendMessage({ type: 'GET_TARGET_FRAME', tabId }, (res) => {
                cb(tabId, (res && Number.isInteger(res.frameId)) ? res.frameId : 0);
            });
        });
    }

    function sendToFrame(tabId, frameId, msg) {
        return new Promise((resolve) => {
            // A synchronous throw must resolve null, not reject: callers
            // (poll, fire-and-forget actions) never catch this promise.
            try {
                chrome.tabs.sendMessage(tabId, msg, { frameId }, (res) => {
                    if (chrome.runtime.lastError && frameId !== 0) {
                        // Elected frame is gone (navigation, closed iframe) — retry top frame.
                        try {
                            chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }, (res2) => {
                                resolve(chrome.runtime.lastError ? null : res2);
                            });
                        } catch (e) { resolve(null); }
                    } else {
                        resolve(chrome.runtime.lastError ? null : res);
                    }
                });
            } catch (e) { resolve(null); }
        });
    }

    function sendTabAction(action, data = {}) {
        withTargetTab((tabId, frameId) => {
            if (!tabId) return;
            sendToFrame(tabId, frameId, Object.assign({ action }, data));
        });
    }

    // 1. Poll Active Tab for Live Media Status
    let pollInFlight = false;
    function pollLiveMedia() {
        if (pollInFlight) return; // a slow reply must not stack overlapping polls
        pollInFlight = true;
        withTargetTab(async (tabId, frameId) => {
          try {
            if (!tabId) return;
            const res = await sendToFrame(tabId, frameId, { action: 'GET_MEDIA_STATUS' });
            if (!res || !res.hasVideo) {
                // No content script or no video on this page — say so instead of
                // leaving "Loading Media..." forever.
                gmcTitle.innerText = 'No video detected on this page';
                gmcDomain.innerText = 'StreamFlow';
                timeCurrent.innerText = '0:00';
                timeDuration.innerText = '0:00';
                durationSec = 0;
                gmcScrubber.value = 0;
                setPlayIcon(true);
                return;
            }
            gmcDomain.innerText = res.hostname || 'Web Video';
            gmcTitle.innerText = res.title || 'Video Player';
            setPlayIcon(!!res.paused);

            durationSec = res.duration || 0;
            timeDuration.innerText = formatTime(durationSec);

            if (!isDraggingScrubber && durationSec > 0) {
                timeCurrent.innerText = formatTime(res.currentTime);
                gmcScrubber.value = (res.currentTime / durationSec) * 100;
            }
          } finally {
            pollInFlight = false;
          }
        });
    }

    pollLiveMedia();
    setInterval(pollLiveMedia, 500);

    // 2. Transport Button Controls
    btnPlayPause.addEventListener('click', () => {
        // Optimistic flip: the icon updates instantly, the 500ms poll corrects it.
        setPlayIcon(!lastKnownPaused);
        sendTabAction('TOGGLE_PLAY');
    });

    document.getElementById('btn-rewind').addEventListener('click', () => {
        sendTabAction('SEEK_OFFSET', { offset: -10 });
    });

    document.getElementById('btn-forward').addEventListener('click', () => {
        sendTabAction('SEEK_OFFSET', { offset: 10 });
    });

    document.getElementById('btn-prev').addEventListener('click', () => {
        sendTabAction('SEEK_EXACT', { time: 0 });
    });

    document.getElementById('btn-next').addEventListener('click', () => {
        sendTabAction('SEEK_OFFSET', { offset: 30 });
    });

    document.getElementById('btn-pip').addEventListener('click', () => {
        sendTabAction('TRIGGER_PIP');
    });

    // Scrubber Dragging
    gmcScrubber.addEventListener('input', (e) => {
        isDraggingScrubber = true;
        if (durationSec > 0) {
            const targetTime = (parseFloat(e.target.value) / 100) * durationSec;
            timeCurrent.innerText = formatTime(targetTime);
        }
    });

    gmcScrubber.addEventListener('change', (e) => {
        isDraggingScrubber = false;
        if (durationSec > 0) {
            const targetTime = (parseFloat(e.target.value) / 100) * durationSec;
            sendTabAction('SEEK_EXACT', { time: targetTime });
        }
    });

    // 3. Storage Sync
    const storageKeys = [
        'cs_ad_skipper_enabled', 'cs_playback_speed', 'cs_global_volume',
        'cs_eq_preset', 'cs_auto_next', 'cs_ambient_glow', 'cs_watch_later',
        'cs_auto_unmute', 'cs_mini_hud', 'cs_force_high_res'
    ];

    chrome.storage.local.get(storageKeys, (localData) => {
        chrome.storage.sync.get(storageKeys, (syncData) => {
            const data = Object.assign({}, syncData, localData);
            if (data.cs_ad_skipper_enabled !== undefined) adSkipperEnabled = data.cs_ad_skipper_enabled;
            const loadedSpeed = validSpeed(data.cs_playback_speed);
            if (loadedSpeed !== null) persistentSpeed = loadedSpeed;
            const loadedVolume = validVolume(data.cs_global_volume);
            if (loadedVolume !== null) globalVolume = loadedVolume;
            if (['flat', 'vocal', 'bass', 'night'].includes(data.cs_eq_preset)) currentEqPreset = data.cs_eq_preset;
            if (data.cs_auto_next !== undefined) autoNextEnabled = data.cs_auto_next;
            if (data.cs_ambient_glow !== undefined) ambientGlowEnabled = data.cs_ambient_glow;
            if (data.cs_auto_unmute !== undefined) autoUnmuteEnabled = data.cs_auto_unmute;
            if (data.cs_mini_hud !== undefined) miniHudEnabled = data.cs_mini_hud;
            if (data.cs_force_high_res !== undefined) forceHighResEnabled = data.cs_force_high_res;
            // A corrupt non-array list would crash renderWatchLater; drop
            // items without a usable URL (title/site/date are coerced at
            // render time).
            if (Array.isArray(data.cs_watch_later)) {
                watchLaterList = data.cs_watch_later.filter(i => i && typeof i.url === 'string' && i.url);
            }

            // Sync UI. Match numerically: String(1.0) is '1', which equals
            // no option value ('1.0') and would blank the select.
            const speedOption = Array.from(cardSpeedSelect.options || []).find(o => parseFloat(o.value) === persistentSpeed);
            if (speedOption) cardSpeedSelect.value = speedOption.value;
            volumeSlider.value = Math.round(globalVolume * 100);
            volumeVal.innerText = `${Math.round(globalVolume * 100)}%`;
            eqSelect.value = currentEqPreset;
            syncSwitch(toggleAdskipper, adSkipperEnabled);
            syncSwitch(toggleAutonext, autoNextEnabled);
            syncSwitch(toggleAmbient, ambientGlowEnabled);
            renderWatchLater();
        });
    });

    let syncTimer = null;
    function saveSettings() {
        const obj = {
            cs_ad_skipper_enabled: adSkipperEnabled,
            cs_playback_speed: persistentSpeed,
            cs_global_volume: globalVolume,
            cs_eq_preset: currentEqPreset,
            cs_auto_next: autoNextEnabled,
            cs_ambient_glow: ambientGlowEnabled
        };
        ignoreRejection(chrome.storage.local.set(obj));

        clearTimeout(syncTimer);
        syncTimer = setTimeout(() => {
            ignoreRejection(chrome.storage.sync.set(obj));
        }, 500);

        sendTabAction('UPDATE_SETTINGS', {
            settings: {
                adSkipperEnabled,
                persistentSpeed,
                globalVolume,
                eqPreset: currentEqPreset,
                autoNextEnabled,
                ambientGlowEnabled,
                autoUnmuteEnabled,
                miniHudEnabled,
                forceHighResEnabled
            }
        });
    }

    cardSpeedSelect.addEventListener('change', (e) => {
        persistentSpeed = parseFloat(e.target.value);
        saveSettings();
    });

    let volumeSaveTimer = null;
    volumeSlider.addEventListener('input', (e) => {
        const val = parseInt(e.target.value);
        globalVolume = val / 100;
        volumeVal.innerText = `${val}%`;
        // Coalesce drag ticks into one settings sync per pause (the label
        // above stays instant); 'change' below flushes on release.
        clearTimeout(volumeSaveTimer);
        volumeSaveTimer = setTimeout(() => { volumeSaveTimer = null; saveSettings(); }, 150);
    });

    volumeSlider.addEventListener('change', () => {
        if (volumeSaveTimer !== null) {
            clearTimeout(volumeSaveTimer);
            volumeSaveTimer = null;
            saveSettings();
        }
    });

    eqSelect.addEventListener('change', (e) => {
        currentEqPreset = e.target.value;
        saveSettings();
    });

    bindSwitch(toggleAdskipper, () => {
        adSkipperEnabled = !adSkipperEnabled;
        syncSwitch(toggleAdskipper, adSkipperEnabled);
        saveSettings();
    });

    bindSwitch(toggleAutonext, () => {
        autoNextEnabled = !autoNextEnabled;
        syncSwitch(toggleAutonext, autoNextEnabled);
        saveSettings();
    });

    bindSwitch(toggleAmbient, () => {
        ambientGlowEnabled = !ambientGlowEnabled;
        syncSwitch(toggleAmbient, ambientGlowEnabled);
        saveSettings();
    });

    // Tool Actions
    document.getElementById('btn-ab-a').addEventListener('click', () => sendTabAction('SET_AB_A'));
    document.getElementById('btn-ab-b').addEventListener('click', () => sendTabAction('SET_AB_B'));
    document.getElementById('btn-ab-clear').addEventListener('click', () => sendTabAction('CLEAR_AB'));
    document.getElementById('btn-frame-back').addEventListener('click', () => sendTabAction('STEP_FRAME_BACK'));
    document.getElementById('btn-frame-fwd').addEventListener('click', () => sendTabAction('STEP_FRAME_FWD'));
    document.getElementById('btn-shot').addEventListener('click', () => sendTabAction('TRIGGER_SCREENSHOT'));

    // Watch Later Drawer Toggle (mouse, and Enter/Space when the row
    // itself is focused; keys aimed at the inner Save button stay its own)
    setWlOpen(false);
    wlRow.addEventListener('click', (e) => {
        if (e.target.id !== 'btn-save-wl') {
            setWlOpen(!wlContainer.classList.contains('open'));
        }
    });
    wlRow.addEventListener('keydown', (e) => {
        if (e.target && e.target !== wlRow) return;
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
            e.preventDefault();
            setWlOpen(!wlContainer.classList.contains('open'));
        }
    });

    // 4. WATCH LATER QUEUE RENDERER
    function renderWatchLater() {
        wlCount.innerText = watchLaterList.length;
        ignoreRejection(chrome.runtime.sendMessage({ type: 'UPDATE_BADGE', count: watchLaterList.length }));
        wlList.innerHTML = '';

        if (watchLaterList.length === 0) {
            wlList.innerHTML = '<div style="color:#8a92a6; text-align:center; padding:12px; font-size:11px;">Queue is empty.<br>Click + Save Video to bookmark!</div>';
            return;
        }

        watchLaterList.forEach(item => {
            // Titles/sites come from web pages: build with textContent so
            // page-controlled strings can never inject markup into the popup.
            const el = document.createElement('div');
            el.className = 'wl-item';

            const titleEl = document.createElement('div');
            titleEl.className = 'wl-title';
            titleEl.setAttribute('title', item.title || 'Saved Video');
            titleEl.textContent = item.title || 'Saved Video';
            el.appendChild(titleEl);

            const metaEl = document.createElement('div');
            metaEl.style.cssText = 'font-size:9px; color:#8a92a6; display:flex; justify-content:space-between;';
            const dateEl = document.createElement('span');
            dateEl.textContent = `📅 ${item.date || ''}`;
            const siteEl = document.createElement('span');
            siteEl.style.cssText = 'color:var(--gmc-blue); font-weight:bold;';
            siteEl.textContent = item.site || 'Web';
            metaEl.appendChild(dateEl);
            metaEl.appendChild(siteEl);
            el.appendChild(metaEl);

            const actionsEl = document.createElement('div');
            actionsEl.className = 'wl-actions';
            const playBtn = document.createElement('button');
            playBtn.className = 'wl-btn-play';
            playBtn.textContent = '▶ Play';
            const delBtn = document.createElement('button');
            delBtn.className = 'wl-btn-del';
            delBtn.textContent = '✕';
            delBtn.setAttribute('aria-label', `Remove ${item.title || 'Saved Video'} from Watch Later`);
            actionsEl.appendChild(playBtn);
            actionsEl.appendChild(delBtn);
            el.appendChild(actionsEl);
            el.querySelector('.wl-btn-play').addEventListener('click', () => {
                ignoreRejection(chrome.tabs.create({ url: item.url }));
            });
            el.querySelector('.wl-btn-del').addEventListener('click', () => {
                watchLaterList = watchLaterList.filter(i => i.id !== item.id);
                ignoreRejection(chrome.storage.local.set({ cs_watch_later: watchLaterList }));
                renderWatchLater();
            });
            wlList.appendChild(el);
        });
    }

    // 5. "SAVE VIDEO" HANDLER
    document.getElementById('btn-save-wl').addEventListener('click', (e) => {
        e.stopPropagation();
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (!tabs || !tabs[0]) return;

            // Ask the elected frame (where the watched video lives), not
            // blindly frame 0 — same targeting as every other popup command.
            withTargetTab((tabId, frameId) => {
                if (!tabId) return;
                sendToFrame(tabId, frameId, { action: 'GET_METADATA' }).then((res) => {
                    let finalUrl = (res && res.url) || tabs[0].url || '';
                    let finalTitle = (res && res.title) || tabs[0].title || 'Saved Video';
                    let site = (res && res.site) || 'Web';

                    if (!finalUrl || finalUrl === 'about:blank' || finalUrl.startsWith('chrome://')) {
                        popupToast('⚠️ Please open or play a video first!');
                        return;
                    }

                    // Check duplicate
                    if (watchLaterList.some(i => i.url === finalUrl)) {
                        popupToast('ℹ️ Video is already in your Watch Later queue!');
                        setWlOpen(true);
                        return;
                    }

                    const newItem = {
                        id: Date.now(),
                        title: finalTitle.slice(0, 65),
                        url: finalUrl,
                        site: site,
                        date: new Date().toLocaleDateString()
                    };

                    watchLaterList.unshift(newItem);
                    chrome.storage.local.set({ cs_watch_later: watchLaterList }, () => {
                        renderWatchLater();
                        setWlOpen(true);
                    });
                });
            });
        });
    });
});
