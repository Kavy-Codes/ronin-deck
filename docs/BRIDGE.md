# Host bridges (native/)

Two stdlib-only Python daemons (evdev required for grabbing). **Run only one evdev-grabbing bridge at a time.**

| Script | Role | Ports |
|---|---|---|
| `native/ronin-bridge.py` | Unified daemon: SOCD, knob remap, key repeat, mouse layer, key swaps + HTTP control | HTTP `127.0.0.1:8766` |
| `native/audio-bridge.py` | Standalone system-audio EQ levels (PipeWire/Pulse monitor via `parec`, numpy FFT or stdlib fallback) | WS `ws://127.0.0.1:8765` → `{"levels":[24 floats]}` |
| `native/socd.py` | Legacy standalone SOCD+knob (superseded; same pure logic) | — |

Audio is deliberately **not** in `ronin-bridge.py` (continuous capture saturated CPU). The webapp's Mic Wave "Sys Native" source consumes `audio-bridge.py`.

Always smoke-test bridges with `--dry-run` (logs decisions, never grabs). Kill test instances **by PID variable**, never `pkill -f` (matches your own shell).

## ronin-bridge.py

Grabs **all** Ronin evdev nodes (wired `320f:5055`, dongle `5088`, BT by name; NKRO `…Keyboard` node first) and re-emits through a virtual device named **`Ronin Bridge`** (own/legacy virtual devices are excluded from grabs to prevent feedback loops). Auto-regrabs on USB re-enumeration (Fn+1..5 mode switches). UInput caps are a permanent superset (all device keys + BTN_L/M/R, brightness/media keys, `KEY_SYSRQ`, REL_X/Y/WHEEL/HWHEEL) so live config changes never recreate the device. Ctrl+C/SIGTERM releases every emitted key and ungabs.

### Config (single source of truth, persisted)

`~/.config/ronin-bridge/config.json` (or `$XDG_CONFIG_HOME/ronin-bridge/`). Loaded at start; CLI flags override; `POST /config` deep-merges, validates, applies live, saves.

```json
{
  "socd":  {"enabled": true,  "mode": "last", "pairs": "W,S;A,D;LEFT,RIGHT;UP,DOWN"},
  "knob":  {"mode": "volume", "press": "default", "pressExpr": "CTRL+0", "up": "CTRL+TAB", "down": "CTRL+SHIFT+TAB"},
  "repeat":{"enabled": false, "delayMs": 400, "rateHz": 30},
  "mouse": {"enabled": false, "holdKey": "SCROLLLOCK", "speed": 12},
  "swaps": {"preset": "none"}
}
```

- `socd.mode`: `last` (SOCD — newest opposite key wins, release hands back), `neutral` (Snap Tap — conflict cancels both), `first` (first input wins). Aliases snap/null→neutral, absolute→first.
- `knob.mode`: `volume` (stock passthrough) | `scroll` | `hscroll` | `zoom` (Ctrl+wheel) | `brightness` | `media` (next/prev track) | `custom` (per-detent chords from `up`/`down`).
- `knob.press`: `default|mute|playpause|middle|left|prtsc|none|chord` — `prtsc` emits `KEY_SYSRQ` (Print Screen/screenshot). `chord` uses `pressExpr`. A custom press also applies in `volume` mode (ticks stay volume). Detent pulses act on the down edge only; duplicate ticks from the second evdev node are deduped within 40 ms per direction.
- `repeat`: when enabled, incoming kernel repeats (value 2) are dropped and `RepeatScheduler` synthesizes repeats for every held emitted key (first at down+delay, then every 1000/rateHz ms).
- `mouse`: hold `holdKey` (single key name, e.g. `SCROLLLOCK`, `F13`, `F14`, `MENU`) → WASD/arrows steer cursor (`REL_X/Y` at `speed` per tick), Space/Q = left click, E = right click. Hold key and mapped keys are swallowed while the layer is active.
- `swaps.preset`: `none|caps-ctrl|alt-win|ctrl-alt` (bidirectional pairs applied before everything else).

### Event routing order (per EV_KEY)

mouse layer (if enabled/active/mapped) → key swaps → knob (if active and code is VOLUMEUP/VOLUMEDOWN/MUTE) → repeat-drop (value 2 when repeat on) → SOCD cleaner or passthrough. Repeat tracking is fed from knob/SOCD emitted outputs only. Tick loop polls at 20 ms when repeat/mouse are on, else 250 ms.

### HTTP API

- `GET /status` → `{ok, name:"ronin-bridge", version:1, uptimeSec, dryRun, grabbed:[paths], config:{...}}`
- `POST /config` (nested partial JSON) → `{ok:true, config:<full>}`; bad JSON → 400. CORS `*`, `OPTIONS` → 204.

```bash
python3 native/ronin-bridge.py --dry-run &
curl -s http://127.0.0.1:8766/status
curl -s -X POST http://127.0.0.1:8766/config -H 'Content-Type: application/json' \
  -d '{"knob":{"mode":"scroll","press":"prtsc"}}'
kill $!
```

### Pure logic classes (hardware-free, unit-tested in `tests/test_bridge.py`)

`SocdCleaner(pairs, mode)`, `KnobMapper(mode, press, up_expr, down_expr, press_expr)`, `RepeatScheduler`, `MouseLayer` (MOVES/CLICKS maps, `tick()`, `reset()`), `SwapMap`, `validate_config()`, `parse_pairs()`, `_parse_key_expr()` (`"CTRL+W"` style). Changing pairs releases held keys and rebuilds the cleaner; mode-only changes set `cleaner.mode` in place.

CLI also accepts `--mode/--pairs/--knob/--knob-press/--knob-up/--knob-down/--verbose/--http-port/--config`.
