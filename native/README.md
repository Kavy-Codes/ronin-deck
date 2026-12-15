# EvoFox Ronin TKL (320f:5055) on Linux

Your keyboard, identified from the machine itself:
`320F:5055 "RDR EvoFox Ronin TKL"`, bcdDevice 1.03, firmware 1.00 (payload),
config collection usagePage FF1C / usage 0092, HID report 4, 63-byte frames.
Controller: Evision VS11K09A family. Config is **USB/wired mode only** —
in Bluetooth mode the FF1C collection isn't enumerated at all; in 2.4G dongle
mode the USB device is `320F:5088` and also has no config channel. Settings
live in flash, so configure over cable, then use BT/wireless freely.

## Why the website "didn't work" (fixed)

The official driver at https://evofox.rdmctmzt.com/ is a WebHID app
(Chrome/Chromium/Edge only, not Firefox). On Linux `/dev/hidrawN` defaults to
root-only 0600, so the browser picker could show the device but open() failed
with EACCES and the page sat still. Fix (already installed here):
`99-evofox-ronin.rules` → `/etc/udev/rules.d/` grants the seat user access.
Use stock Chromium, USB mode, click *Authorize Device* / the *Ronin wired* card.

## Native tool (no browser, no VM)

`ronin_tkl.py` — stdlib-only Python reimplementation of the official driver's
protocol for this VID (reverse-engineered from its JS bundle, cross-checked
against akashrchandran/ronin-config's live measurements):

    ./ronin_tkl.py info            # base info + live lighting state (read-only)
    ./ronin_tkl.py func            # lighting/flags of profile 0 (--profile 0|1|2)
    ./ronin_tkl.py set-light --mode 6 --color ff0000 --brightness 4 --speed 2
    ./ronin_tkl.py set-light --off
    ./ronin_tkl.py set-flags --lock-win 1
    ./ronin_tkl.py colors-set --all 00ff00     # per-key, switches to Custom mode 19
    ./ronin_tkl.py keys-get -o keys.json       # 128 (type,code1,code2) triples
    ./ronin_tkl.py keys-set keys.json

Effects (firmware numbering): 1 Corrugated, 2 Cloud, 3 Serpentine, 4 Spectrum,
5 Breath, 6 Normal, 7 Reaction, 8 Ripples, 9 Traverse, 10 Stars, 11 Flowers,
12 Roll, 13 Wave, 14 Cartoon, 15 Rain, 16 Scan, 17 Surmount, 18 Speed,
19 Custom (per-key), 20 Off, 29 Audio wave, 30 Shadow.
Brightness scale is 0-4; speed is stored inverted (tool takes UI 0-4).

## Known bugs in the *official* web app (measured, not your fault)

- Base-info validation is off-by-one in their JS, so it never reads firmware version.
- Its effect list mislabels the last two modes: UI "Custom" (20) actually
  switches the backlight **off** on this firmware; real per-key mode is 19.
  UI "Off" (21) is likewise wrong. Effects 1-18, brightness, speed, colour work.
- Its per-key colour write uses a 55-byte stride + checksum the firmware
  mis-copies (shifted colours), and its colour read primes the pointer
  (shifted table). Per-key RGB in the official app is therefore unreliable;
  use `ronin_tkl.py colors-set` (56-byte frames, no prime, mode 19) or
  akashrchandran/ronin-config if you need it.
- Its ANSI layout JSON doesn't match the board/firmware's ISO-ish keymap slots;
  key remapping for some slots is unreachable in their UI. The native tool
  exposes all 128 raw slots.

## Other Linux options

- **OpenRGB** ≥1.2 / pipeline: merged detector for 320F:5055 (EVision V2,
  MR !3596, 79-LED layout) — good if you want OpenRGB ecosystem sync.
- **akashrchandran/ronin-config** (GitHub): full replacement WebHID app +
  Node/Python clients + local bridge (works in Firefox via bridge), 3 profiles,
  macros, per-key colours done correctly. Same protocol as ronin_tkl.py.
- sumitraj-saroj/evofox-ronin: Linux PyQt6+CLI over hidraw, same protocol.
- VIA/VIAL/QMK: no — proprietary Evision firmware, no VIA handshake on this SKU.

One program at a time: close the web app before running ronin_tkl.py writes
(and vice versa) — the keyboard keeps state across a start/stop conversation.

## Official identity (Amkette, confirmed)

- Product: EvoFox Ronin TKL Wireless Mechanical Keyboard, Amkette product
  code 488 (SKUs 488WH/488BK), ₹4,299 MRP ₹4,799.
  https://www.amkette.com/products/evofox-ronin-tkl-wireless-mechanical-keyboard
  Manual PDF: https://amkette-media.blr1.digitaloceanspaces.com/nexus-amkette/product-manuals/EvoFox_Ronin_TKL_Tri-Mode_Wireless_Mechanical_Gaming_Keyboard_Red_Switch.pdf
- Specs per manual/support article: silent dust-proof Outemu Red switches
  (linear, hot-swap 5-pin, 4 spares included), **79 keys** despite "TKL"
  branding (matches the driver's 79-key layout JSON), 320×135×26 mm, 648 g,
  tri-mode (BT×3 / 2.4 GHz / wired USB-C), 1000 Hz polling, 4000 mAh battery,
  per-key RGB, full NKRO. (One official promo video title says 2000 mAh —
  manual + shop say 4000 mAh; unresolved.)
- **Two official webapps, split by batch** (via
  https://support.amkette.com/webapp/ronintkl): pre-FP batch →
  evofox.rdmctmzt.com (the one reverse-engineered here, confirmed official,
  was direct-linked in Amkette's downloads DB); batch FP or later →
  evofoxapp.shinetek-ic.net (different firmware/filters). There is **no
  Windows .exe for this model** — Amkette's "Windows-only software" note is
  superseded by these WebHID apps working in Chromium on Linux.

## Onboard shortcuts (no software needed)

- `Fn+5` wired USB mode · `Fn+4` 2.4 GHz · `Fn+1/2/3` Bluetooth device 1/2/3
- `Fn+A` Windows mode · `Fn+S` macOS mode · `Fn+Win` Win lock
- `Fn+\`` cycle LED effects · `Fn+Del` LEDs off · `Fn+→` colour ·
  `Fn+←` direction · `Fn+↑/↓` brightness · `Fn+=`/`Fn+-` effect speed
- `Fn+Esc` (hold 5 s) factory reset
- Knob: volume ±, press = mute (Windows mode only per Amkette)
