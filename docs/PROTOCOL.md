# Ronin TKL (320F:5055) — wire protocol

Measured on real hardware; the app's engine is `ronin-deck/src/protocol.js`, the native reference CLI is `native/ronin_tkl.py`. Trust measured bytes over vendor-app behaviour (known vendor bugs listed at the end).

## Device & transport

- USB VID `320f`, PID `5055`, manufacturer `RDR`, product `EvoFox Ronin TKL`, bcdDevice 1.03, firmware payload `0x0100`.
- Config lives on HID collection **FF1C/0092**, **report ID 4**, 63-byte data frames. Bluetooth (Fn+1/2/3) and the 2.4 GHz dongle (PID `5088`) have no config collection — WebHID/config only works wired, **Fn+5**.
- Linux: Chromium needs hidraw access — `native/99-evofox-ronin.rules` installs `/dev/hidraw*` group `input` + seat ACL. Desktop Chromium/Edge/Brave only (no WebHID on Firefox/mobile).

## Frame format

Output/input reports mirror each other:

| Byte | Meaning |
|---|---|
| 0 | phase: `1` = start, `2` = stop (multi-frame transfers wrap payload in start/stop frames) |
| 1 | unused/0 |
| 2 | command |
| 3 | length of this chunk's payload |
| 4–5 | little-endian offset within the logical block |
| 6 | response status: `0` = ACK, `0xFF` = NAK (output reports: 0) |
| 7… | payload (56 bytes max per frame) |

## Commands

| Cmd | Purpose |
|---|---|
| 03 | base info (FW version etc.) |
| 05 / 06 | get / set function info — 56-byte block; 3 onboard profiles at payload offsets `0x00`, `0x40`, `0x80` |
| 07 | factory keymap read |
| 08 | user keymap read |
| 09 | set keymap |
| 0A | get per-key colours |
| 0B | set per-key colours — **56-byte colour chunks, LEN = chunk length, no checksum byte** |
| 0D | factory reset (same as holding Fn+Esc 5 s) |
| 15 | macros |
| 1B | light matrix |

Func-info fields that matter: effect id, brightness, speed, colour/custom RGB, **direction at payload[4] (`255` = unset — write only when explicitly chosen)**, **stageFlag at payload[9] (must be healed 0→6 before sparse writes or the board can fall into the Fn+Del preset trap)**.

## Lighting model

- Brightness: raw firmware `0–4`, UI shows 1–5. Speed is stored **inverted**: `hw = 4 − ui`.
- RGB values clamp to `0xF7`.
- Firmware effect ids (measured): `1` Corrugated, `2` Cloud, `3` Serpentine, `4` Spectrum, `5` Breath, `6` Normal, `7` Reaction, `8` Ripples, `9` Traverse, `10` Stars, `11` Flowers, `12` Roll, `13` Wave, `14` Cartoon, `15` Rain, `16` Scan, `17` Surmount, `18` Speed, **`19` Custom (per-key)**, **`20` Off**, `29` Audio wave (**dead on this revision** — board stays dark even with correct bytes; the app remaps 29 → preview Mic Wave 904), `30` Shadow.
- **Preview/stream effects** (app-rendered, ids ≥900): 903 Knight Rider, 904 Mic Wave, 905 Rainbow Cycle+, 906 Matrix Rain, 907 Typing Heat, 908 Snake, 909 Fire. They stream framebuffers in Custom mode via cmd 0B. (Reactive Row/Column 901/902 were removed — firmware **Traverse (9)** covers that use case natively.)
- Streaming performance: sequential ACK-waited full-frame write measured ~108 ms (~9 fps); **pipelined + diff-chunk writes measure ~14.5 ms (~69 fps ceiling)** — that's what the app does. A 5-minute safety pause restores the previous firmware effect.

## Safety rules encoded in the adapter

- Re-read func-info before every write; heal stageFlag 0→6; skip direction writes when unset (255).
- Legacy saved `direction: 0` migrates to 255 unless explicitly chosen.
- Preview ids (≥900) and dead firmware 29 never emit cmd 06 writes.
- No unnecessary continuous writes: config changes go out on explicit apply; streaming only while a preview effect is selected and "Stream to keyboard" is on.

## Vendor bugs deliberately NOT replicated

1. Colour stride 55 + inserted checksum byte (shifts the whole per-key table) — correct stride is **56**, LEN = chunk length, no checksum.
2. Priming colour read before writing (shifts the read pointer).
3. Vendor layout mislabels Custom/Off as 20/21 (measured: **19/20**).
4. Vendor base-info validation checks the wrong index.
5. Sparse mode packets that zero most func bytes including stageFlag.
