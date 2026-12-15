# Ronin Deck

**WebHID configurator, live RGB studio, and host input bridge for the EvoFox Ronin TKL (USB `320F:5055`).**

Built by **Kavy Tiwari ([Kavy Codes](https://github.com/Kavy-Codes))**. Zero-bloat, 100% offline, runs directly in Chromium-based browsers over WebHID with an optional Python host daemon for OS-level features.

![Ronin Deck Overview](docs/assets/showcase/overview.png)

---

## Features

### WebHID & Native Hardware Configurator (`ronin-deck/` & `src-tauri/`)
- **21 Firmware Effects + Off:** Direct control over brightness, speed, direction, palette, and custom RGB on the `FF1C/0092` (report ID 4) config interface.
- **15 Live-Streamed Software & Reactive Effects:** Streamed at ~14.5 ms/frame using pipelined diff-chunks in Custom mode (`cmd 0x0B`):
  - **Playable Snake** — Steer a green snake across your physical keyboard using Arrow keys (with an Input Grabber pad) to eat blinking red targets.
  - **Game of Life** — Interactive Conway's Game of Life cellular automata seeded by your keypresses.
  - **Pong Match** — Dual-paddle arcade Pong bouncing across your keycaps.
  - **Chain Lightning** — Electric arcs jumping between your recent keypresses.
  - **WPM Overdrive** — Rolling typing speed shifts color temperature and pulse energy.
  - **Laser Crosshair** — Horizontal and vertical laser beams shoot from each pressed key.
  - **Spark Burst** — Nearby keys twinkle and fade around every keypress.
  - **Plasma Aurora**, **Meteor Shower**, **Matrix Rain**, **Typing Heat**, **Knight Rider**, **Rainbow Cycle+**, **Snake**, and **Fire**.
- **Audio Wave (Mic / Tab / Sys Native):** Real-time 24-band EQ with `Bottom`, `Top`, `Center`, `Sides`, `Wave`, `Peaks`, `Bass Ripple`, `Aurora`, and `VU Meter` modes — powered by AudioWorklet, opt-in native PipeWire capture in Tauri, or `audio-bridge.py` (`ws://127.0.0.1:8765`).
- **Collapsible Hover-Reveal Sidebar & Adjustable Split:** Collapse the secondary sidebar rail (hover to peek) and drag the handle below the keyboard (or use the Settings slider) to resize the keyboard vs. panel split.
- **Key Remapping & Key Matrix Tester:** Base + Fn layer remapping, plus a live Key Matrix Tester with HID `e.code` readout and NKRO counter.
- **Per-Key RGB Painter & Macro Recorder:** Paint individual keys with undo/fill, manage `M0–M6` macros, and switch onboard `P1–P3` slots or export/import JSON profiles.
- **White & Black Board Themes + Demo Mode:** Explore the full UI without hardware connected; hardware writes activate when plugged in via USB (`Fn + 5`).

| RGB Studio & Live Streaming | Ronin Bridge (Host Daemon) | Device & App Settings |
|---|---|---|
| ![Lighting](docs/assets/showcase/lighting.png) | ![Ronin Bridge](docs/assets/showcase/ronin-bridge.png) | ![Settings](docs/assets/showcase/settings.png) |

### Ronin Bridge (`native/ronin-bridge.py` & `native/audio-bridge.py`)
A lightweight, stdlib-only Python `evdev` + `uinput` host daemon controlled live over HTTP (`127.0.0.1:8766`):
- **SOCD Cleaning & Snap Tap:** `Last` (newest wins), `Neutral` (Snap Tap), and `First` modes with custom opposite key pairs.
- **Volume Roller Remap:** Repurpose the right-edge roller wheel for Page Scroll, Horizontal Scroll, Ctrl+Zoom, Display Brightness, Media, or custom key chords + click actions (`Print Screen`, `Middle Click`, `Play/Pause`, etc.).
- **Custom Key Repeat:** Override OS kernel repeat delay (`150–1000 ms`) and rate (`5–60 /s`).
- **Mouse Layer & Key Swaps:** Hold-key cursor control (`WASD`/Arrows + clicks) and instant `Caps ⇄ Ctrl`, `Alt ⇄ Win`, or `Ctrl ⇄ Alt` swaps.
- **System Audio EQ (`audio-bridge.py`):** Low-latency PipeWire/Pulse monitor capture feeding `Sys Native` mode without browser tab-share dialogs.

---

## Quick Start

### Option A: Native Desktop App (Tauri v2 — Recommended)
Runs natively with built-in Rust USB HID (`hidapi`), **built-in Rust Ronin Bridge** (`evdev`/`uinput` for SOCD, roller remap, repeat, mouse layer, swaps), **opt-in PipeWire Audio Wave detection**, USB hotplug auto-connect, and **System Tray** support — no Chromium or separate Python processes required:
```bash
cd src-tauri
cargo build --release
./target/release/ronin-deck
```
To install it into your Linux app launcher / desktop search (`~/.local/bin/ronin-deck` + `~/.local/share/applications/ronin-deck.desktop`):
```bash
bash native/install-desktop.sh
```

### Option B: Browser WebHID App (`ronin-deck/`)
```bash
cd ronin-deck
node server.js
# Open http://localhost:3000 in Chrome / Edge / Brave
```
Switch your EvoFox Ronin TKL to **Wired USB mode (`Fn + 5`)** and click **Connect**.
*(On Linux, install [native/99-evofox-ronin.rules](native/99-evofox-ronin.rules) to `/etc/udev/rules.d/` and reload udev for non-root HID access.)*

### 2. Run Host Bridges (Optional)
```bash
# Host input features (SOCD, roller remap, repeat, mouse layer, swaps)
python3 native/ronin-bridge.py

# System-audio EQ stream for Mic Wave -> Sys Native
python3 native/audio-bridge.py
```

---

## Project Structure

```text
ronin-deck/          WebHID app (index.html, server.js, src/, assets/)
native/              ronin-bridge.py, audio-bridge.py, ronin_tkl.py CLI, udev rule
docs/                PROTOCOL.md (wire protocol), BRIDGE.md (daemon API), showcase/
tests/               Protocol, worker, and bridge unit tests + CDP QA scripts
```

## Verification

```bash
cp ronin-deck/src/protocol.js ronin-deck/src/config.js tests/testmod/
node tests/test-stream.mjs
node tests/test-worker.mjs
python3 tests/test_bridge.py
```

## License

MIT — see [ronin-deck/LICENSE](ronin-deck/LICENSE). Unofficial & open source; not affiliated with Amkette or EvoFox.
