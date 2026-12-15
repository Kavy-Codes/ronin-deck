# Ronin Deck

**By Kavy Tiwari (Kavy Codes · GitHub)** — owner and maintainer.

Web configurator for the **EvoFox Ronin TKL, pre-FP batch (USB 320F:5055)**:
firmware lighting, per-key Custom RGB painting, 4-layer remapping, macros,
onboard profiles (3), device settings — plus host-level **Special Features**
(SOCD cleaning, volume-roller remap, custom key repeat, mouse layer, key
swaps) via the unified `ronin-bridge.py` daemon.

## Run

```bash
cd ronin-deck && node server.js   # http://localhost:3000
```

Open in Chromium / Chrome / Edge / Brave on desktop, keyboard in **USB mode
(Fn+5, cable attached)**, then **Connect**. Linux needs the udev rule in
`../native/99-evofox-ronin.rules` (grants the user hidraw access) — without it
Chromium cannot open the device.

Optional host daemons (see `../docs/BRIDGE.md`):

```bash
python3 ../native/ronin-bridge.py                    # SOCD / knob / repeat / mouse / swaps
python3 ../native/audio-bridge.py                    # system-audio EQ for Mic Wave "Sys Native"
```

## Layouts

- **Deck** (default): icon rail + keyboard pinned on top. Settings, Special
  Features, Custom RGB and Key Remapping hide the pinned board.
- **Sidebar**: classic full sidebar. Switch in Settings → Appearance & Layout.
  Both choices persist per-browser.

## Agent docs

Start at `../AGENTS.md`; protocol in `../docs/PROTOCOL.md`, bridge in
`../docs/BRIDGE.md`.

## License

MIT — see `LICENSE`.
