# Ronin Deck — agent guide

**Product:** Ronin Deck, by **Kavy Tiwari (Kavy Codes)** — owner/maintainer; all branding and credits are his.
**Hardware:** EvoFox Ronin TKL, pre-FP batch, USB `320f:5055`, config collection FF1C/0092 (report 4). Bluetooth and the 2.4 GHz dongle (`320f:5088`) expose **no** config channel — USB (Fn+5) only.

> Legal note: the app derives from an MIT-licensed upstream. `ronin-deck/LICENSE` must stay intact (MIT requires the notice in the repo). Everywhere else the product is fully rebranded as Kavy's. Don't reintroduce upstream branding into UI/docs.

Read first: `docs/PROTOCOL.md` (wire protocol), `docs/BRIDGE.md` (host daemons).

## Folder map

```
ronin-deck/          the webapp (node server.js -> http://localhost:3000)
  src/app.js         UI state, session persistence, bridge client, stream engine wiring
  src/protocol.js    320F HID engine (measured), key capture, guards/heals
  src/config.js      device config, effect table (firmware + preview ids), layout, shortcuts
  src/lighting_visualizer.js   preview rendering for every tab stage
  src/stream-worker.js         off-thread framebuffer engine for hardware streaming
  src/deck-layout.css          Deck layout (rail + pinned board), loaded late
  src/dark-polish.css          flat dark flatten pass (loaded after brand.css)
  src/kb-themes.css            Black/White board themes (loaded last)
  index.html         all tab panes incl. #tab-special (Special Features)
native/
  ronin-bridge.py    unified host daemon: SOCD + knob + repeat + mouse layer + swaps; HTTP control :8766
  audio-bridge.py    standalone system-audio EQ -> ws://127.0.0.1:8765 (Sys Native)
  socd.py            legacy standalone SOCD/knob daemon (same logic, superseded by ronin-bridge.py)
  ronin_tkl.py       verified native CLI: info, func read/write, colours, keymap, factory reset
  99-evofox-ronin.rules  udev rule granting seat user hidraw access (Chromium WebHID on Linux)
tests/               node + python suites and headless-Chromium CDP QA scripts (see below)
docs/                PROTOCOL.md, BRIDGE.md (this set)
refs/                upstream-configurator/ (pristine MIT reference copy — do not ship),
                     vendor-bundle/ + research/ (reverse-engineering evidence)
archive/ronin-hub/   superseded legacy attempt — ignore
screenshots/mine/    CDP QA screenshots land here
```

## Run

```bash
cd ronin-deck && node server.js            # webapp, Chromium + Fn+5 USB
python3 native/ronin-bridge.py             # special features daemon (real grab!)
python3 native/ronin-bridge.py --dry-run   # safe: log decisions, no grab
python3 native/audio-bridge.py             # Sys Native audio EQ (separate on purpose)
```

**Only one evdev-grabbing daemon at a time** (`ronin-bridge.py` xor `socd.py`).

## Hard rules (learned the expensive way)

1. **Never run a bridge without `--dry-run` in automated tests** — non-dry grabs the real keyboard. Smoke-test via HTTP status instead.
2. **Kill daemons by PID variable only** (`PID=$!; kill $PID`). `pkill -f socd` matches your own shell command line and kills the shell.
3. **HID writes:** preview effects (ids ≥900, and firmware 29 remapped to 904) stream via Custom mode with pipelined diff-chunks (14.5 ms/frame vs ~108 ms ACK-waited). Never write firmware modes for preview ids — `protocol.js` guards this.
4. **Direction byte 255 = unset:** only write direction when explicitly chosen. Adapter re-reads func-info before writes and heals `stageFlag` (payload[9]) 0→6 before sparse writes — don't remove (sparse writes poisoned boards into the Fn+Del preset trap).
5. **No continuous config writes** for static changes; settings write on explicit Save. Factory reset = Fn+Esc 5 s equivalent.
6. **Tests use copies:** before running node tests, refresh `tests/testmod/`:
   `cp ronin-deck/src/protocol.js ronin-deck/src/config.js tests/testmod/`
7. **Session storage:** app persists to `evofox_last_session` (layout v2 key indices — v1 migration exists; don't renumber layout indices casually). Layout choice: `ronin-layout` (`deck`|`sidebar`; legacy `urx` value auto-migrates to `deck`). Board theme: `ronin-kbtheme` (`white` default).

## Test commands

```bash
cp ronin-deck/src/protocol.js ronin-deck/src/config.js tests/testmod/
node tests/test-stream.mjs     # fake-HID protocol/stream/guard tests
node tests/test-worker.mjs     # stream-worker frames (Typing Heat)
python3 tests/test_socd.py     # legacy socd.py logic (29 checks)
python3 tests/test_bridge.py   # ronin-bridge.py logic (58 checks)
for f in ronin-deck/src/*.js; do node --check "$f" || echo "FAIL $f"; done
python3 -m py_compile native/ronin-bridge.py native/audio-bridge.py native/socd.py
```

Browser QA pattern (headless Chromium can't pair WebHID — verify UI/state only):
start `node server.js` on :3000 and `chromium --headless=new --remote-debugging-port=9224`, drive via CDP from `tests/check-*.mjs` scripts (copy the pattern; force panes with `classList` when the connection guard blocks a tab: settings/customrgb/keymap/profiles require a connected board, dashboard/guide/special don't). Interactive elements commonly use `<input class="switch" role="switch">` and `.btn-action-*`; selects are enhanced by `src/select.js` (set `.value` + dispatch `change` to drive them).

## UI architecture notes

- Tabs: dashboard, backlight, customrgb, keymap, special, profiles, settings, guide. `switchTab()` in `app.js`; adding a pane needs: nav item, `VIEW_METADATA` entry, guard exemption if host-only.
- Deck: pinned stage `#urxStageWrap` (legacy id, fine) shows except on special/settings/customrgb/keymap (`:has()` rules in `deck-layout.css`). Rail icons must be centered — hide `.nav-label` in deck (it otherwise offsets icons) and flex-center `.nav-icon`.
- Top bar in Deck is slim by design: device cluster left, Guide/Connect right. Accent, board colour, layout switcher, Read Config live in Settings → Appearance & Layout.
- Styling language: flat dark, Geist (bundled woff2), no shadows/lifts/coloured borders. CSS load order matters — `dark-polish.css` then `deck-layout.css` then `kb-themes.css` last.
- Special Features controls post live config to the bridge (`POST http://127.0.0.1:8766/config`, debounced); the generated CLI command in the UI targets `native/ronin-bridge.py`.
