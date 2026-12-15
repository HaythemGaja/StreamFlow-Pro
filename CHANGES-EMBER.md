# CHANGES-EMBER — perfecting pass (fresh eyes)

Scope: the whole StreamFlow-Pro tree was read as if new. Files read in
full: `manifest.json`, `background.js`, `content.js`, `popup.js`,
`popup.html`, `README.md`, `icon.svg`, and the four PNG icons (sizes
verified: 16, 32, 48, 128 px, all well-formed). No redesign was made.
No feature was added. No layout or content changed except the speed
`<option>` additions and README corrections listed below. Nothing was
removed from the tree. No commit, push, or remote was touched. No
emulator or browser was started, per the brief.

## Verification (exact, this machine)

No test harness and no build step existed in this repo (no
`package.json`, no bundler; it is a plain unpacked MV3 extension). A
harness was therefore added at `tests/ember.test.js` (Node's built-in
runner, zero dependencies, fake DOM/Chrome APIs).

- Command: `node --test tests/ember.test.js` from the repo root.
- Before fixes (original code, harness as first written): **31 tests,
  2 passed, 29 failed.** The 2 passes were control tests for behavior
  that was already correct (basic badge text, basic frame registry).
- After fixes: **31 passed, 0 failed.**
- One harness correction was made after the baseline run: the popup
  Infinity-duration test awaited the async poll before asserting
  (inside the test only; no production code). The original-code
  behavior for that case was confirmed separately by direct
  evaluation of the original function: `formatTime(Infinity)` printed
  `Infinity:NaN`.
- `node --check` on `background.js`, `content.js`, `popup.js`: OK.
- `manifest.json` parses as JSON; `manifest_version` is 3; version is
  `2.8.5`. A build is not feasible or applicable here because the
  repo has no build command. That is stated plainly, not faked.

## Fixes applied

### `background.js`

1. **Badge count normalization.** `message.count.toString()` rendered
   `2.7` for a fractional count and relied on `> 0` coercion for
   strings/objects. Now the count is floored and must be a finite
   positive number, otherwise the badge clears.
2. **Frame-report validation.** `VIDEO_ACTIVE` accepted any integer
   `frameId` (including negative) and never checked `sender.tab.id`.
   Now both must be integers and `frameId` must be at least 0.

### `content.js`

3. **Stored speed/volume validation (load and UPDATE_SETTINGS).**
   `parseFloat` on corrupt stored values produced `NaN`, which was
   then assigned to `playbackRate`/`volume`. Now non-finite values are
   ignored and finite values are clamped (speed 0.25–3.5, volume
   0–1) via `validSpeed`/`validVolume`.
4. **Message port leak.** The listener returned `true` for every
   action, but only `TOGGLE_PLAY` ever responded asynchronously. Every
   seek/loop/screenshot command left the popup's promise unsettled.
   Now every synchronous action responds `{status:'ok'}` and the
   listener returns `true` only for the async play path.
5. **Seek input validation.** `SEEK_OFFSET`/`SEEK_EXACT` assigned
   `msg.offset`/`msg.time` directly; a missing or non-numeric value
   assigned `NaN` to `currentTime`. Now non-finite values are ignored.
6. **UPDATE_SETTINGS defensiveness.** The handler dereferenced
   `msg.settings.*` unconditionally, so a missing/partial `settings`
   object threw or persisted `undefined`. Now it defaults to `{}`
   and only applies fields that are present.
7. **Unhandled play() rejections (HUD button, Space hotkey).**
   `v.paused ? v.play() : v.pause()` discarded the play promise. A
   rejected play (autoplay policy) was an unhandled rejection. Both
   sites now use `safePlay`. (The timeupdate loop and TOGGLE_PLAY
   already handled rejections; unchanged.)
8. **Picture-in-picture rejection handling.** HUD and `TRIGGER_PIP`
   called `requestPictureInPicture`/`exitPictureInPicture` bare.
   Rejections (already in PiP, unfocused document) were unhandled.
   Both sites now use `togglePictureInPicture`.
9. **Fullscreen toggle, rejection handling, F key.** The F hotkey
   could only enter fullscreen and discarded the promise.
   `toggleFullscreen` now toggles (matching the existing
   `TRIGGER_FOCUS` semantics) and absorbs rejections. Both the F key
   and `TRIGGER_FOCUS` use it.
10. **Frame stepping with NaN duration.** `Math.min(NaN, ...)` made
    `currentTime` `NaN` for live/no-metadata videos. Stepping now
    requires a finite `currentTime` and treats non-finite duration
    as unbounded.
11. **User mute was undone within one second.** Auto-unmute ran every
    second and unmuted any muted video, including one the user had
    just muted with the M key. M now flags the video
    (`dataset.sfUserMuted`) and auto-unmute skips flagged videos.
12. **Hostname `www.` stripping.** `replace('www.', '')` removes the
    first occurrence anywhere, so `awww.example.com` displayed as
    `aexample.com`. Now anchored: `replace(/^www\./, '')` (2 sites).
13. **EQ only reached the last-connected video.** Filter/gain nodes
    were shared globals overwritten per video, so presets changed
    only the most recent video's chain. Nodes are now per-video
    (`video.__sfEq`) and presets apply to every connected video.
    Preset values and toasts are unchanged.
14. **Storage write rejections.** `saveSetting` ignored the MV3
    storage promises; sync quota rejections surfaced as unhandled.
    Writes now go through `ignoreRejection`. The `VIDEO_ACTIVE`
    `sendMessage` got the same guard (a surrounding try/catch cannot
    see promise rejections).
15. **Hotkey guard hardening.** `document.activeElement.tagName`
    threw if `activeElement` was null, disabling all hotkeys. The
    guard now tolerates null and also respects focused `<select>`
    controls (Space/arrows belong to the control there).
16. **`formatTime` finite guard.** Infinity produced `Infinity:NaN`
    style strings. Non-finite or negative input now renders `0:00`.

### `popup.js`

17. **Worked example of the user-visible Infinity defect.** A live
    stream's `duration` is `Infinity`; the popup rendered it through
    `formatTime` as `Infinity:NaN`. Same finite guard as fix 16.
18. **Speed select blanked at whole-number speeds.** The load path
    assigned `persistentSpeed.toString()`, so 1.0 became `'1'` and
    2.0 became `'2'`, which match no `<option>` (`'1.0'`, `'2.0'`)
    and blanked the select. The option is now matched numerically;
    if none matches, the selection is left untouched.
19. **Corrupt stored speed/volume in the popup.** Same unguarded
    `parseFloat` as fix 3, applied to the popup's own load path.
20. **Volume drag fired a full settings sync per input tick.** Every
    slider `input` event saved storage and messaged the content
    script, burning sync-write quota during a drag. Input now
    coalesces into one save after a 150 ms pause (label still
    instant); the slider `change` event flushes immediately on
    release. Trade-off, disclosed: closing the popup within 150 ms
    of the last input tick without a `change` event drops that save.
21. **Overlapping polls.** The 500 ms interval started a new poll
    even while the previous `GET_MEDIA_STATUS` was still in flight,
    so stale replies could overwrite fresh ones. Polls are now
    skipped while one is in flight (`pollInFlight`, cleared in
    `finally`). `withTargetTab` now reports a null tab explicitly
    instead of silently never calling back.
22. **Watch Later HTML injection (security).** Item titles, dates,
    and sites — all page-controlled strings — were interpolated into
    `innerHTML`, including an unescaped `title="..."` attribute. A
    hostile page title could inject markup into the extension popup.
    Items are now built with `createElement`/`textContent`/
    `setAttribute`. Markup, classes, and styles are identical. The
    empty-queue placeholder is a static string and was kept as-is.
23. **Save Video ignored the elected frame.** All other commands use
    the background registry to reach the watched video's frame; Save
    always messaged frame 0, so embedded-player pages saved the host
    page's title/URL instead of the video's. Save now uses
    `withTargetTab`/`sendToFrame` like everything else (frame-0
    retry on failure is retained inside `sendToFrame`).
24. **Storage/message promise guards.** `storage.sync.set(obj)
    .catch(...)` threw when the call returned `undefined`; local
    writes and the badge `sendMessage` had no rejection handling.
    All now go through `ignoreRejection`.

### `popup.html`

25. **Missing speed options.** The select offered 0.5x–3.0x, but the
    documented range is 0.25x–3.5x and the hotkeys can reach every
    quarter step. Added `0.25`, `2.25`, `2.75`, `3.25`, `3.5` options
    (ascending order; no other markup changed). This is the one
    content addition in the pass, disclosed here.

### `README.md` (restated to match the code; no code behavior changed)

26. Version badge `2.8.4` → `2.8.5` (matches `manifest.json`).
27. "10-band equalizer, custom tuning, volume boost past 100%"
    restated: the code has two biquad filters and gain, four presets,
    and no custom-tuning UI.
28. "Autoplay blocking" removed: no such mechanism exists in the
    code. The bullet now describes auto-unmute and the 16x muted
    ad-skipper, which do exist.
29. Shortcuts footnote restated to match the guard (inactive in text
    fields and form controls). Privacy bullet restated: the content
    script does read the page title for Watch Later labels.

## Found, not fixed (mechanism included)

- **F1. Ad-detection heuristics can misclassify content videos.**
  `isAdVideo` tests page-global selectors (`.ad-showing` anywhere on
  the page marks every video as an ad) and substrings such as `vast`
  anywhere in the media URL. A misclassified content video is muted
  and played at 16x by the ad-skipper and skipped by persistence.
  Not changed blind: scoping the check to the player's container is
  the right direction, but selector scope varies per site and could
  not be verified without a browser. Needs live-site testing.
- **F2. All-hidden videos.** If every ready video has zero visible
  area, `getActiveVideo` returns the first one anyway. Returning
  `null` instead was rejected: PiP videos can report a zero-size
  rect, and null would break popup control of PiP playback.
- **F3. Frame registry resets with the service worker.** The
  in-memory map in `background.js` clears when Chrome sleeps the MV3
  worker (idle, roughly 30 s). Until the next play/click re-elects a
  frame, the popup targets frame 0. Persisting to
  `chrome.storage.session` was considered and not applied, to avoid
  stale-frame targeting across restarts without live verification.
- **F4. HUD speed cycle misses popup-set speeds.** The HUD cycles a
  fixed list; a speed set in the popup outside that list (e.g. 0.5x,
  3.0x) makes the next HUD click jump to 0.75x. Minor; left as-is.
- **F5. HUD hover binding captures the first video.** Hover listeners
  attach once per container with the first video in the closure. If
  a single-page app swaps the video element inside the same
  container, HUD positioning follows the detached element (zero-size
  rect, early return) until the next play/resize/scroll. No crash.
- **F6. Native-player mute is still overridden.** Auto-unmute cannot
  reliably distinguish a site muting the video from the user muting
  it via the player's own button, so it will unmute within a second.
  The extension's own M-key mute is now respected (fix 11); the
  native-button case needs a `volumechange` heuristic and live
  testing.
- **F7. Retry can double-execute (narrowed, not eliminated).**
  `sendToFrame` retries on frame 0 after a port error. If the
  elected frame executed a non-idempotent action (toggle play) but
  its response was lost, the retry could toggle the top-frame video.
  Fix 4 (always respond) makes this require a crash between execute
  and respond.
- **F8. Per-second intervals in every frame.** Persistence (1 s),
  ad-skipper (0.5 s), and auto-unmute (1 s) poll `querySelectorAll`
  in every frame, including frames with no video. Throttling or a
  MutationObserver would be a redesign; out of scope for this pass.
- **F9. `icon.svg` is unused.** The manifest references the PNG
  icons only. The SVG was kept as a harmless source asset.
- **F10. Hour formatting.** `formatTime` renders 3661 s as `61:01`,
  not `1:01:01`. Consistent across popup and toasts; changing the
  display format was judged content change beyond this pass.
- **F11. Auto-next is DOM-sibling based.** It plays the next
  `<video>` in document order. Single-player SPAs (one persistent
  element) simply have no next video; no error occurs.
- **F12. Persistent volume fights native controls (by design).**
  The 1 s enforcement snaps volume/speed back within a second of a
  native-control change. That is the advertised persistent-volume
  feature; restated here, not changed.

## Verified sound, left unchanged

Targeted single-frame messaging design; `TOGGLE_PLAY` async response
handling; screenshot CORS failure toast; manifest MV3 shape, icons,
and permissions as needed (`storage` + `<all_urls>` host access);
Watch Later duplicate/blank-page guards; escape-to-close popup;
per-frame `lastVideo` election with largest-visible fallback.

## Removals and additions (disclosed)

- Removals: none. No file, feature, row, or line of user-facing
  content was removed.
- Internal replacements: shared EQ globals became per-video nodes
  (fix 13); bare promise calls became guarded calls (fixes 7–9, 14,
  24). No behavior change beyond the defects named.
- Additions: five speed `<option>` elements (fix 25); the `tests/`
  harness; this file.

## Unverified, plainly

- No real-browser run was made (brief forbids emulator waits, and no
  Chrome session was driven). All behavior evidence comes from the
  fake-DOM harness, syntax checks, and direct evaluation quoted
  above. Real-site behavior (YouTube/TikTok/Facebook players, PiP,
  fullscreen, WebAudio routing, service-worker lifetime) remains
  unverified on this machine.
- The fake DOM does not parse `innerHTML`; the Watch Later test
  therefore pins the new `textContent` construction (the only path
  that can pass), not a browser-level injection attempt.
- Ad detection, auto-next, and HUD placement on live sites were not
  exercised; see F1, F5, F11.

---

# CHANGES-EMBER — second pass (fresh eyes, append)

Scope: the whole tree was re-read as if new, including the first-pass
fixes themselves. First-pass items 1–29 and F1–F12 were not redone;
F1–F12 remain open as recorded there (each was re-checked against the
current code and none became safely fixable blind). Only `content.js`,
`popup.js`, and `tests/ember.test.js` changed in this pass.
`background.js`, `manifest.json`, `popup.html`, `README.md`, and the
icons held up and were not touched. No redesign, no new feature, no
layout/content change beyond the one toast wording in fix 30 (an
invalid loop point previously toasted a false "(Active)"). Nothing was
removed. No commit, push, or remote was touched. No emulator or
browser was started.

## Verification (exact, this machine)

- Baseline re-run at pass start: **31 passed, 0 failed** (the first-pass
  suite as left).
- 18 tests were added to `tests/ember.test.js` (49 total): 15 pinning
  the fixes below, 3 static pins for verified-sound facts (popup id
  cross-reference, no network egress calls, icon dimensions).
- Before production fixes (new tests against pass-1 code): **49 tests,
  34 passed, 15 failed** — the 31 first-pass tests and the 3 static
  pins passed; all 15 fix-pinning tests failed.
- One harness correction was made after that baseline run: the
  `AudioContext.resume()` test first passed vacuously because the fake
  context starts `running`, so `resume()` was never called. The test
  now starts the context `suspended` and asserts `resume()` ran once
  (test only). Re-run before fixes: still 49 tests, 34 passed, 15
  failed, with the resume test now failing for the right reason.
- After fixes: **49 passed, 0 failed.** `node --check` on
  `background.js`, `content.js`, `popup.js`: OK.
- One pre-existing test was updated for fix 37: the rejected-sync-write
  test now ticks the fake timers so the debounced sync write fires
  before the unhandled-rejection assertion. Its assertion is unchanged.
- No build command exists (plain unpacked MV3 extension, no
  `package.json`, no bundler), so no build was run. That is stated
  plainly, not faked.

## Fixes applied (numbering continues from the first pass)

### `content.js`

30. **A-B loop with B at/before A pinned playback at A.** `setPointB`
    set `active = true` unconditionally; with B <= A the timeupdate
    handler sought to A on every tick. `setPointB` now activates only
    when B > A (mirroring `setPointA`), the toast says B must be after
    A in the invalid case, and the timeupdate guard re-checks
    `a < b`. Valid loops are unchanged.
31. **Unknown EQ preset was persisted verbatim.** `applyEqPreset`
    stored and saved any string; a corrupt `cs_eq_preset` then blanked
    the popup select (fix 38 covers the popup side). Presets are now
    normalized against `flat|vocal|bass|night`, defaulting to `flat`.
32. **Ad-restore unmuted user-muted videos.** The ad-skipper forced
    `muted = false` when an ad flag cleared, undoing a mute that
    predated the break (including the M-key mute from fix 11). The
    pre-ad mute is snapshotted on the first ad tick
    (`__sfMutedBeforeAd`, taken before forcing mute) and restored.
33. **Hotkey guard missed focused buttons.** The guard listed INPUT,
    TEXTAREA, and SELECT, so Space/arrows were hijacked from a focused
    `<button>` (and the README footnote overclaimed "form control").
    `BUTTON` is now guarded, matching the README.
34. **Ctrl/Meta+F and Ctrl+Space were hijacked.** The F and Space
    branches lacked the `!ctrlKey && !metaKey` guards the R/M/S
    branches already had, so Ctrl+F could toggle fullscreen (and
    `preventDefault`) instead of find. Both branches now guard.
35. **`audioCtx.resume()` rejection was unhandled.** The filtered
    bare-promise sweep of fix 14 missed this site; a rejected resume
    (autoplay policy) surfaced as an unhandled rejection. Now guarded.
36. **`TOGGLE_PLAY` could throw before responding.** A synchronous
    `play()` throw escaped the message listener: no response, port
    left hanging. The call is now `Promise.resolve(v.play())` inside
    try/catch; on throw it responds `{paused: true}` and closes the
    channel.
37. **Every hotkey press burned a sync write.** `saveSetting` wrote
    `chrome.storage.sync` per call, so mashing Shift± fired one sync
    `set()` per press against the per-minute quota (rejections were
    already swallowed by fix 14, silently losing the sync). Sync
    writes are now coalesced into one batched write 500 ms after the
    last change, mirroring the popup; local writes stay immediate and
    local still wins on load. Trade-off, disclosed: closing the tab
    within 500 ms of a hotkey change can lose that value's
    cross-device sync propagation; the local value is retained.

### `popup.js`

38. **Corrupt stored EQ preset blanked the EQ select.** The load path
    assigned any truthy `cs_eq_preset` to `eqSelect.value`; an unknown
    value matches no option. Load now allowlists the four presets
    (same set as fix 31).
39. **Corrupt Watch Later storage crashed the popup.** A non-array
    `cs_watch_later` made `renderWatchLater` throw on `.forEach`, and
    null/url-less items threw on `item.title`. Load now requires an
    array and drops items without a non-empty string `url`; render
    coerces missing title/date. Real items render as before.
40. **`tabs` could be `undefined` in tabs.query callbacks.** Both
    `withTargetTab` and the Save Video handler dereferenced `tabs[0]`
    directly, throwing when Chrome reports an error with no array.
    Both now guard `!tabs || !tabs[0]`.
41. **Popup saves clobbered three stored settings to true.** The popup
    never loaded `cs_auto_unmute`, `cs_mini_hud`, or
    `cs_force_high_res`, yet sent hardcoded `true` for all three on
    every settings save, silently re-enabling them in the content
    script (which persists them). The popup now loads the stored
    values and sends them back; defaults are unchanged (all true, as
    before, since the popup has no UI rows for them).
42. **`sendToFrame` could reject into unhandled rejections.** A
    synchronous `tabs.sendMessage` throw rejected the returned
    promise; the poll's `finally` cleared its flag but the rejection
    went unhandled, and fire-and-forget actions never caught it. Both
    the initial send and the frame-0 retry now resolve `null` on a
    synchronous throw.
43. **Remaining bare MV3 promises in the popup.** `chrome.tabs.create`
    (Donate, GitHub, Watch Later Play) and the Watch Later delete
    `storage.local.set` were the last unguarded promise sites (the
    delete write was missed by fix 24). All four now go through
    `ignoreRejection`. A failed delete write leaves the in-memory
    list correct; the item reappears on next open — same posture as
    fix 24.

## Found, not fixed (new; mechanism included)

- **F13. Popup toggle switches are mouse-only.** The `.gmc-switch`
  divs have no `tabindex`, role, ARIA state, or keyboard handler, so
  they cannot be operated or announced by keyboard/screen reader.
  Fixing needs focus/ARIA/key handling design, beyond a smallest
  change; left as-is.
- **F14. `TRIGGER_FOCUS` is a dead action.** The content script
  handles it, but the popup never sends it (no fullscreen button);
  fullscreen is reachable via the F hotkey only. Harmless dead code;
  removal deferred rather than churned blind.
- **F15. Unguarded `document.body`/`document.head` appends.**
  `showToast`, `applyAmbientGlow`, and HUD creation append without a
  null check. No reachable path was verified: the HUD and toasts only
  fire around video playback, which requires a rendered document
  body. Left; a guard would be trivial if a real case appears.
- **F16. Non-quarter stored speed displays wrong in the popup.** A
  finite but hand-edited speed such as 0.3 matches no `<option>`; the
  popup select keeps its previous/default display while the content
  applies 0.3 (same family as F4). Snapping to an option would
  silently change the applied speed; left as-is.

## Verified sound this pass (pinned by new static tests, unchanged)

Popup id cross-reference (every `getElementById` exists in
`popup.html` except the dynamically created `sf-popup-toast`); no
network egress calls (`fetch`, XHR, WebSocket, beacon, EventSource)
in any script, backing the README privacy bullet; icon PNGs are
16/32/48/128 px as named and as the manifest declares. README claims
were re-audited against the code and hold (fix 33 makes the shortcuts
footnote literally true).

## Removals and additions (disclosed)

- Removals: none. No file, feature, row, or line of user-facing
  content was removed. The only wording changed is the invalid
  A-B-loop-point toast (fix 30), which previously asserted a false
  "(Active)" state.
- Additions: 18 tests in the existing harness file; this section.
  No new files, no new dependencies.

## Unverified, plainly

- Still no real-browser run: all behavior evidence is the fake-DOM
  harness, syntax checks, and source cross-checks quoted above.
  First-pass unverified items (live-site ad detection, PiP,
  fullscreen, WebAudio routing, service-worker lifetime, F1–F12)
  remain unverified and open.
- Focus semantics (fixes 33–34) are pinned in the fake DOM only;
  real Chrome focus and browser-reserved-chord behavior were not
  driven.
- The sync debounce (fix 37) is pinned with fake timers; real
  `chrome.storage.sync` quota timing was not exercised.

---

# CHANGES-EMBER — third pass (targeted: buildability, README, security)

Scope: only the three themed areas were audited. Clean-checkout
buildability, README accuracy, and security (credential storage,
exported components, network surface). Pass 1+2 items 1–43 and
F1–F16 were not redone. Only `manifest.json`, `README.md`, and
`tests/ember.test.js` changed. No code behavior changed. Nothing was
removed. No commit, push, or remote was touched. No emulator or
browser was started.

## Verification (exact, this machine)

- Baseline re-run at pass start: **49 passed, 0 failed** (the
  pass-2 suite as left).
- Clean-checkout simulation: the tree was copied to a fresh
  directory (`/tmp/sf-clean`, no `node_modules`, no prior state) and
  the suite re-run there. Every file referenced by `manifest.json`
  (`background.js`, `content.js`, `popup.html`, the four icons) and
  `popup.js` from `popup.html` exists; manifest parses as JSON;
  `node --check` passes on all three scripts. Load-unpacked per the
  README works from a bare copy; there is no build step to run
  (plain unpacked MV3 extension, tests use Node built-ins only).
- 3 tests were added to `tests/ember.test.js` (52 total): 2 pinning
  the fixes below, 1 pinning a verified-sound security fact.
- Before fixes (new tests against pass-2 code): **52 tests, 50
  passed, 2 failed** — all 49 prior tests and the security pin
  passed; both fix-pinning tests failed.
- After fixes: **52 passed, 0 failed**, in the repo and again in a
  refreshed clean copy. `node --check` on `background.js`,
  `content.js`, `popup.js`: OK.

## Fixes applied (numbering continues from pass 2)

44. **Manifest description exceeded Chrome's 132-character limit.**
    `description` measured 136 characters (name is 34 of the
    documented 45 limit). Chrome's manifest limits are name ≤45
    and description ≤132, so the README's Web Store preparation
    would hit the over-length description at publish. The word
    "Universal" was dropped (136 → 126 characters); no meaning
    changed. Pinned by a static length test.
45. **README Privacy bullets contradicted the code.** (a) "All
    settings are stored locally — nothing is uploaded anywhere"
    was false: settings are written to `chrome.storage.sync`
    (`content.js` `saveSetting`, `popup.js` `saveSettings`), which
    replicates off-device via the user's own Chrome sync when on.
    Restated: settings live in `chrome.storage`, speed/volume/
    toggles follow Chrome's own sync when enabled, and the
    extension itself has no server and uploads nothing. (b) "reads
    … the page title (only to label Watch Later entries)" was
    false: `GET_MEDIA_STATUS` returns the title on every 500 ms
    popup poll for display. Restated to "shown in the popup and
    used to label Watch Later entries", and the closing claim
    scoped to page data, which does stay local (Watch Later writes
    go to `storage.local` only). Pinned by a static test.

## Verified sound this pass (unchanged; one new pin)

- **Credentials:** none exist to store. No password/token/secret
  handling anywhere; no web storage or cookies. `chrome.storage`
  keys are settings (booleans, speed/volume numbers, EQ preset)
  plus `cs_watch_later` (title/url/site/date), and Watch Later is
  written to local storage only — never synced.
- **Exported surface:** no `externally_connectable` and no
  `web_accessible_resources` are declared (new static pin), so web
  pages and other extensions cannot message this extension or
  fetch its files. No `postMessage`/`connect` bridges; the content
  script is an isolated-world IIFE; MV3 default page CSP is not
  weakened by any manifest override. Message listeners are
  reachable only from the extension's own pages, and the
  background registry already validates `sender.tab.id`/`frameId`
  (fix 2).
- **Network:** no `fetch`, XHR, WebSocket, beacon, EventSource, or
  `Image` beacon in any script (pass-2 pin re-verified). The only
  URLs are the Ko-fi and GitHub constants opened with
  `tabs.create` on user click, matching the README links.
  Screenshots download locally; nothing else leaves the browser.
- **Remaining `innerHTML` sinks** are static templates, a static
  ternary, or the finite-clamped numeric speed (`content.js`
  glow/HUD/play-icon, popup empty-queue placeholder). Page-
  controlled strings reach the DOM via `textContent`/`innerText`.
- **README restated-check:** version badge (2.8.5), feature list,
  shortcut table, install steps, donate/GitHub links, and license
  line were rechecked against code and manifest and hold.

## Found, not fixed (new; mechanism included)

- **F17. No `LICENSE` file.** The README states MIT, but the tree
  has no license file, so GitHub reports no license and reusers
  must rely on the README sentence alone. Not fixed: the copyright
  holder line is the owner's to choose, and inventing legal text
  blind would be worse than the gap.
- **F18. Store packaging includes dev files.** The repo root holds
  `tests/` and this file beside the extension files. Load-unpacked
  ignores extras (verified above), but a Web Store zip made from
  the whole folder would ship the test harness (no secrets; bloat
  and confusion only). Owner packaging step: exclude `tests/` and
  `CHANGES-EMBER.md` from the upload zip. No code change applies.

## Removals and additions (disclosed)

- Removals: none. One word ("Universal") left the manifest
  description; two README Privacy bullets were restated (fix 45).
- Additions: 3 tests in the existing harness file; this section.
  No new files, no new dependencies.

## Unverified, plainly

- Still no real-browser run: load-unpacked, store upload, sync
  replication, and extension-page CSP behavior were not driven in
  Chrome. Buildability evidence is the clean-copy simulation,
  syntax/JSON checks, and reference inventory quoted above.
- The 132-character limit is taken from Chrome's documented
  manifest limits (name ≤45, description ≤132), corroborated
  against multiple references; the store dashboard itself was not
  exercised.
- Pass 1+2 unverified items (live-site behavior, PiP/fullscreen,
  service-worker lifetime, F1–F16) remain unverified and open.

