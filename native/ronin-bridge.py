#!/usr/bin/env python3
"""
Ronin Bridge: unified SOCD / knob / repeat / mouse-layer / key-swap daemon
for the EvoFox Ronin TKL (host-level, Linux/evdev), plus a small HTTP
control API for the web app.

This unifies socd.py (SOCD cleaner, knob remapper, virtual keyboard) into
one process. System-audio EQ levels are intentionally NOT captured here
(they saturated CPU); use the standalone audio-bridge.py for Sys Native.
The physical keyboards are grabbed and re-emitted through a virtual
device named "Ronin Bridge"; the browser/WebHID path (hidraw) is unaffected.

Config is the single source of truth (thread-safe, CONFIG + CONFIG_LOCK
at module level, mirrored in BridgeState) and is persisted to
$XDG_CONFIG_HOME/ronin-bridge/config.json (or ~/.config/ronin-bridge/).
Live changes via POST /config rebuild the pure state machines without
recreating the uinput device.

Usage:
  python3 ronin-bridge.py [--dry-run] [--verbose] [--http-port 8766]
                          [--mode last] [--pairs "W,S;A,D"]
                          [--knob scroll] [--knob-press MIDDLE]
                          [--knob-up EXPR] [--knob-down EXPR]
                          [--config PATH]

Needs: python3-evdev for real grabbing (the pure logic classes and the
HTTP server work without it), write access to /dev/uinput.
Stdlib + evdev. Import-safe: importing this module
starts nothing; main() is guarded by __main__.
"""
import argparse, copy, json, math, os, signal, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse


# --------------------------------------------------------------------------
# evdev import (with a minimal fallback so pure logic stays importable)
# --------------------------------------------------------------------------

class _FallbackEcodes:
    """Tiny stand-in for evdev.ecodes when python-evdev is absent."""

    def __init__(self, table):
        self.ecodes = dict(table)
        for k, v in table.items():
            setattr(self, k, v)


def _fallback_ecodes():
    t = {}

    def a(name, val):
        t[name] = val

    a("EV_SYN", 0); a("EV_KEY", 1); a("EV_REL", 2); a("EV_ABS", 3)
    for i, n in enumerate(["REL_X", "REL_Y", "REL_Z", "REL_RX", "REL_RY", "REL_RZ",
                           "REL_HWHEEL", "REL_DIAL", "REL_WHEEL", "REL_MISC", "REL_MAX"]):
        a(n, i)
    a("BTN_LEFT", 0x110); a("BTN_RIGHT", 0x111); a("BTN_MIDDLE", 0x112)
    a("BTN_SIDE", 0x113); a("BTN_EXTRA", 0x114)
    a("KEY_ESC", 1)
    for i, n in enumerate(["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"]):
        a(f"KEY_{n}", 2 + i)
    a("KEY_MINUS", 12); a("KEY_EQUAL", 13); a("KEY_BACKSPACE", 14); a("KEY_TAB", 15)
    for i, n in enumerate("QWERTYUIOP"):
        a(f"KEY_{n}", 16 + i)
    a("KEY_LEFTBRACE", 26); a("KEY_RIGHTBRACE", 27); a("KEY_ENTER", 28); a("KEY_LEFTCTRL", 29)
    for i, n in enumerate("ASDFGHJKL"):
        a(f"KEY_{n}", 30 + i)
    a("KEY_SEMICOLON", 39); a("KEY_APOSTROPHE", 40); a("KEY_GRAVE", 41); a("KEY_LEFTSHIFT", 42)
    a("KEY_BACKSLASH", 43)
    for i, n in enumerate("ZXCVBNM"):
        a(f"KEY_{n}", 44 + i)
    a("KEY_COMMA", 51); a("KEY_DOT", 52); a("KEY_SLASH", 53); a("KEY_RIGHTSHIFT", 54)
    a("KEY_KPASTERISK", 55); a("KEY_LEFTALT", 56); a("KEY_SPACE", 57); a("KEY_CAPSLOCK", 58)
    for i in range(1, 11):
        a(f"KEY_F{i}", 58 + i)
    a("KEY_NUMLOCK", 69); a("KEY_SCROLLLOCK", 70)
    a("KEY_KP7", 71); a("KEY_KP8", 72); a("KEY_KP9", 73); a("KEY_KPMINUS", 74)
    a("KEY_KP4", 75); a("KEY_KP5", 76); a("KEY_KP6", 77); a("KEY_KPPLUS", 78)
    a("KEY_KP1", 79); a("KEY_KP2", 80); a("KEY_KP3", 81); a("KEY_KP0", 82); a("KEY_KPDOT", 83)
    a("KEY_F11", 87); a("KEY_F12", 88)
    a("KEY_RIGHTCTRL", 97); a("KEY_RIGHTALT", 100)
    a("KEY_HOME", 102); a("KEY_UP", 103); a("KEY_PAGEUP", 104); a("KEY_LEFT", 105)
    a("KEY_RIGHT", 106); a("KEY_END", 107); a("KEY_DOWN", 108); a("KEY_PAGEDOWN", 109)
    a("KEY_INSERT", 110); a("KEY_DELETE", 111)
    a("KEY_MUTE", 113); a("KEY_VOLUMEDOWN", 114); a("KEY_VOLUMEUP", 115)
    a("KEY_PLAYPAUSE", 164); a("KEY_NEXTSONG", 163); a("KEY_PREVIOUSSONG", 165)
    a("KEY_LEFTMETA", 125); a("KEY_RIGHTMETA", 126)
    a("KEY_BRIGHTNESSDOWN", 224); a("KEY_BRIGHTNESSUP", 225)
    return _FallbackEcodes(t)


try:
    import evdev
    from evdev import InputDevice, UInput, ecodes
except Exception:  # pure logic classes / servers stay usable without evdev
    evdev = None
    InputDevice = None
    UInput = None
    ecodes = _fallback_ecodes()

VID, PID = 0x320F, 0x5055
DEFAULT_PAIRS = "W,S;A,D;LEFT,RIGHT;UP,DOWN"
EXCLUDED_DEVICE_NAMES = {"Ronin Bridge", "Ronin SOCD"}


def _parse_key_expr(expr):
    """'CTRL+W' / 'MEDIA_PLAY_PAUSE' / 'BTN_LEFT' -> [codes]. (from socd.py)

    Also accepts a list/tuple of integer codes (passed through), which
    makes KnobMapper robust to either form. Raises ValueError on an
    unknown key (socd.py raised SystemExit; ValueError lets callers such
    as validate_config() recover instead of dying).
    """
    if isinstance(expr, (list, tuple)):
        vals = list(expr)
        if all(isinstance(v, int) and not isinstance(v, bool) for v in vals):
            return vals
        raise ValueError(f"unknown key in knob spec: {expr!r}")
    if not isinstance(expr, str) or not expr.strip():
        raise ValueError(f"unknown key in knob spec: {expr!r}")
    mods = {"CTRL": ecodes.KEY_LEFTCTRL, "SHIFT": ecodes.KEY_LEFTSHIFT,
            "ALT": ecodes.KEY_LEFTALT, "WIN": ecodes.KEY_LEFTMETA, "META": ecodes.KEY_LEFTMETA}
    codes = []
    for part in expr.upper().split("+"):
        part = part.strip()
        if not part:
            continue
        if part in mods:
            codes.append(mods[part])
        elif f"KEY_{part}" in ecodes.ecodes:
            codes.append(ecodes.ecodes[f"KEY_{part}"])
        elif part in ecodes.ecodes:
            codes.append(ecodes.ecodes[part])
        else:
            raise ValueError(f"unknown key in knob spec: {part!r}")
    if not codes:
        raise ValueError(f"unknown key in knob spec: {expr!r}")
    return codes


def _codes_from_expr(expr):
    """Accept None / 'CTRL+W' / [code, ...] -> [codes] (empty for None)."""
    if expr is None or expr == "":
        return []
    if isinstance(expr, (list, tuple, set)):
        vals = list(expr)
        if all(isinstance(v, int) and not isinstance(v, bool) for v in vals):
            return vals
        return _parse_key_expr("+".join(str(v) for v in vals))
    return _parse_key_expr(expr)


class KnobMapper:
    """Pure knob translator. feed(code, value, now_ms) -> [(type, code, value)].

    VOLUMEUP/VOLUMEDOWN detent ticks and MUTE press are translated per mode.
    Duplicate ticks arriving on two evdev nodes (boot + NKRO report the same
    physical detent in some modes) are deduped within 40ms per direction.
    (Copied from socd.py; press_expr/up_expr/down_expr may now be a string
    expr or a list of codes, and press="default"/"chord" are understood.)
    """

    PRESS_DEFAULTS = {
        "volume": "mute", "scroll": "middle", "hscroll": "middle",
        "zoom": "CTRL+0", "brightness": "mute", "media": "playpause", "custom": "mute",
    }

    def __init__(self, mode="volume", press=None, up_expr=None, down_expr=None, press_expr=None):
        self.mode = mode
        if press is None or press == "default":
            self.press = self.PRESS_DEFAULTS.get(mode, "mute")
        else:
            self.press = press
        self.up_codes = _codes_from_expr(up_expr) if up_expr else []
        self.down_codes = _codes_from_expr(down_expr) if down_expr else []
        self.press_codes = _codes_from_expr(press_expr) if press_expr else []
        self._last_tick = {}  # direction -> ms

    def _chord(self, codes):
        ev = []
        for c in codes[:-1]:
            ev.append((ecodes.EV_KEY, c, 1))
        if codes:
            ev.append((ecodes.EV_KEY, codes[-1], 1))
            ev.append((ecodes.EV_KEY, codes[-1], 0))
        for c in reversed(codes[:-1]):
            ev.append((ecodes.EV_KEY, c, 0))
        return ev

    def _press_action(self):
        if self.press_codes:
            return self._chord(self.press_codes)
        a = self.press
        if a == "none":
            return []
        if a == "mute":
            return [(ecodes.EV_KEY, ecodes.KEY_MUTE, 1), (ecodes.EV_KEY, ecodes.KEY_MUTE, 0)]
        if a == "playpause":
            return [(ecodes.EV_KEY, ecodes.KEY_PLAYPAUSE, 1), (ecodes.EV_KEY, ecodes.KEY_PLAYPAUSE, 0)]
        if a == "middle":
            return [(ecodes.EV_KEY, ecodes.BTN_MIDDLE, 1), (ecodes.EV_KEY, ecodes.BTN_MIDDLE, 0)]
        if a == "left":
            return [(ecodes.EV_KEY, ecodes.BTN_LEFT, 1), (ecodes.EV_KEY, ecodes.BTN_LEFT, 0)]
        if a == "prtsc":
            return [(ecodes.EV_KEY, ecodes.KEY_SYSRQ, 1), (ecodes.EV_KEY, ecodes.KEY_SYSRQ, 0)]
        return self._chord(self.press_codes)

    def feed(self, code, value, now_ms=0):
        if self.mode == "volume":
            # Stock ticks pass through; a customised press still applies.
            if code == ecodes.KEY_MUTE and (self.press_codes or self.press != "mute"):
                if value == 0:
                    return []
                if now_ms - self._last_tick.get("press", -10**9) < 40:
                    return []
                self._last_tick["press"] = now_ms
                return self._press_action()
            return [(ecodes.EV_KEY, code, value)]
        is_up = code == ecodes.KEY_VOLUMEUP
        is_down = code == ecodes.KEY_VOLUMEDOWN
        is_press = code == ecodes.KEY_MUTE
        if not (is_up or is_down or is_press):
            return [(ecodes.EV_KEY, code, value)]
        if value == 0:
            return []  # detent/press pulses: act on down edge only
        direction = "up" if is_up else "down" if is_down else "press"
        last = self._last_tick.get(direction, -10**9)
        if now_ms - last < 40:
            return []  # duplicate report from the second evdev node
        self._last_tick[direction] = now_ms
        if is_press:
            return self._press_action()
        sign = 1 if is_up else -1
        if self.mode == "scroll":
            return [(ecodes.EV_REL, ecodes.REL_WHEEL, sign)]
        if self.mode == "hscroll":
            return [(ecodes.EV_REL, ecodes.REL_HWHEEL, sign)]
        if self.mode == "zoom":
            return [(ecodes.EV_KEY, ecodes.KEY_LEFTCTRL, 1), (ecodes.EV_REL, ecodes.REL_WHEEL, sign), (ecodes.EV_KEY, ecodes.KEY_LEFTCTRL, 0)]
        if self.mode == "brightness":
            c = ecodes.KEY_BRIGHTNESSUP if is_up else ecodes.KEY_BRIGHTNESSDOWN
            return [(ecodes.EV_KEY, c, 1), (ecodes.EV_KEY, c, 0)]
        if self.mode == "media":
            c = ecodes.KEY_NEXTSONG if is_up else ecodes.KEY_PREVIOUSSONG
            return [(ecodes.EV_KEY, c, 1), (ecodes.EV_KEY, c, 0)]
        if self.mode == "custom":
            codes = self.up_codes if is_up else self.down_codes
            return self._chord(codes)
        return [(ecodes.EV_KEY, code, value)]


class SocdCleaner:
    """Pure SOCD state machine. feed(code, value) -> [(code, value), ...]
    value: 1=down, 2=repeat, 0=up.
    Modes:
      last    — SOCD: newest opposite input wins; releasing it hands back
                to the still-held opposite key.
      neutral — Snap Tap / null-bind: conflict cancels BOTH to neutral;
                releasing either resumes the other.
      first   — first input wins until released; later opposite ignored.
    (Copied from socd.py.)
    """

    def __init__(self, pairs, mode="last"):
        self.mode = mode
        self.partner = {}
        self.state = {}
        for a, b in pairs:
            self.partner[a] = b
            self.partner[b] = a
            self.state[a] = {"phys": False, "emit": False, "order": 0}
            self.state[b] = {"phys": False, "emit": False, "order": 0}
        self._seq = 0

    def feed(self, code, value):
        if code not in self.partner:
            return [(code, value)]
        st = self.state[code]
        opp_code = self.partner[code]
        opp = self.state[opp_code]
        out = []
        if value == 1:  # down
            if st["phys"]:
                return [(code, 2)] if st["emit"] else []
            st["phys"] = True
            self._seq += 1
            st["order"] = self._seq
            if self.mode == "neutral":
                if opp["emit"]:
                    out.append((opp_code, 0))
                    opp["emit"] = False
                    st["emit"] = False  # conflict: both off (Snap Tap)
                elif opp["phys"]:
                    st["emit"] = False  # already neutral: stay off
                else:
                    st["emit"] = True
                    out.append((code, 1))
            elif self.mode == "first":
                if opp["phys"]:
                    st["emit"] = False  # blocked by first input
                else:
                    st["emit"] = True
                    out.append((code, 1))
            else:  # last
                if opp["emit"]:
                    out.append((opp_code, 0))
                    opp["emit"] = False
                st["emit"] = True
                out.append((code, 1))
        elif value == 2:  # repeat
            if st["emit"]:
                out.append((code, 2))
        elif value == 0:  # up
            if not st["phys"]:
                return []
            st["phys"] = False
            if st["emit"]:
                st["emit"] = False
                out.append((code, 0))
            if opp["phys"] and not opp["emit"]:
                opp["emit"] = True
                out.append((opp_code, 1))
        return out

    def release_all(self):
        out = []
        for code, st in self.state.items():
            if st["emit"]:
                out.append((code, 0))
                st["emit"] = False
            st["phys"] = False
        return out


def parse_pairs(spec):
    """'W,S;A,D' -> [(code, code), ...]. (from socd.py; raises ValueError)"""
    if isinstance(spec, (list, tuple)):
        pairs = []
        for item in spec:
            if not isinstance(item, (list, tuple)) or len(item) != 2:
                raise ValueError(f"pair must have exactly 2 keys: {item!r}")
            codes = []
            for v in item:
                if isinstance(v, int) and not isinstance(v, bool):
                    codes.append(v)
                else:
                    c = str(v).strip().upper()
                    key = c if c.startswith("KEY_") else f"KEY_{c}"
                    if key not in ecodes.ecodes:
                        raise ValueError(f"unknown key name: {v!r} (try e.g. W, A, LEFT, SPACE)")
                    codes.append(ecodes.ecodes[key])
            pairs.append(tuple(codes))
        if not pairs:
            raise ValueError("no pairs given")
        return pairs
    if not isinstance(spec, str):
        raise ValueError(f"pair spec must be a string: {spec!r}")
    pairs = []
    for chunk in spec.split(";"):
        chunk = chunk.strip()
        if not chunk:
            continue
        names = [n.strip().upper() for n in chunk.split(",") if n.strip()]
        if len(names) != 2:
            raise ValueError(f"pair must have exactly 2 keys: {chunk!r}")
        codes = []
        for n in names:
            key = n if n.startswith("KEY_") else f"KEY_{n}"
            if key not in ecodes.ecodes:
                raise ValueError(f"unknown key name: {n!r} (try e.g. W, A, LEFT, SPACE)")
            codes.append(ecodes.ecodes[key])
        pairs.append(tuple(codes))
    if not pairs:
        raise ValueError("no pairs given")
    return pairs


class RepeatScheduler:
    """Pure key-repeat synthesizer state.

    down(code, now_ms) records the held code; the first repeat becomes
    due at now + delay_ms and then every 1000/rate_hz ms. due(now_ms)
    returns the codes whose repeat is due and advances each by one
    interval. Disabled (or rate <= 0): due() is always [] and does not
    advance timers.
    """

    def __init__(self, enabled=False, delay_ms=400, rate_hz=30, **kw):
        if "delayMs" in kw:
            delay_ms = kw["delayMs"]
        if "rateHz" in kw:
            rate_hz = kw["rateHz"]
        if "delay" in kw:
            delay_ms = kw["delay"]
        if "rate" in kw:
            rate_hz = kw["rate"]
        self.enabled = bool(enabled)
        try:
            self.delay_ms = float(delay_ms)
        except Exception:
            self.delay_ms = 400.0
        try:
            self.rate_hz = float(rate_hz)
        except Exception:
            self.rate_hz = 30.0
        self._next_due = {}  # code -> next due ms (float)

    def down(self, code, now_ms=0):
        if now_ms is None:
            now_ms = int(time.time() * 1000)
        self._next_due[code] = float(now_ms) + float(self.delay_ms)

    def up(self, code):
        self._next_due.pop(code, None)

    def due(self, now_ms=None):
        if now_ms is None:
            now_ms = int(time.time() * 1000)
        if not self.enabled or not self.rate_hz or self.rate_hz <= 0:
            return []
        interval = 1000.0 / float(self.rate_hz)
        ready = []
        for code in sorted(self._next_due, key=lambda c: (self._next_due[c], c)):
            nxt = self._next_due[code]
            if now_ms >= nxt:
                ready.append(code)
                nxt += interval
                while nxt <= now_ms:
                    nxt += interval
                self._next_due[code] = nxt
        return ready

    def configure(self, enabled=None, delay_ms=None, rate_hz=None, **kw):
        if "delayMs" in kw:
            delay_ms = kw["delayMs"]
        if "rateHz" in kw:
            rate_hz = kw["rateHz"]
        if enabled is not None:
            self.enabled = bool(enabled)
            if not self.enabled:
                self._next_due.clear()
        if delay_ms is not None:
            try:
                self.delay_ms = float(delay_ms)
            except Exception:
                pass
        if rate_hz is not None:
            try:
                self.rate_hz = float(rate_hz)
            except Exception:
                pass

    def reset(self):
        self._next_due.clear()


class MouseLayer:
    """Keyboard-as-mouse layer (pure).

    While enabled, `hold_code` (default Scroll Lock) held down activates
    mouse mode: movement keys are swallowed into a held-set and tick()
    emits REL_X/REL_Y; click keys emit BTN_LEFT/BTN_RIGHT; everything
    else passes through. The hold key itself is always swallowed.
    While enabled but not active, everything passes through except the
    hold key. Disabled: pure passthrough. reset() releases held clicks.
    """

    MOVES = {
        ecodes.KEY_W: (0, -1), ecodes.KEY_S: (0, 1),
        ecodes.KEY_A: (-1, 0), ecodes.KEY_D: (1, 0),
        ecodes.KEY_UP: (0, -1), ecodes.KEY_DOWN: (0, 1),
        ecodes.KEY_LEFT: (-1, 0), ecodes.KEY_RIGHT: (1, 0),
    }
    CLICKS = {
        ecodes.KEY_SPACE: ecodes.BTN_LEFT,
        ecodes.KEY_Q: ecodes.BTN_LEFT,
        ecodes.KEY_E: ecodes.BTN_RIGHT,
    }

    def __init__(self, enabled=False, hold_code=None, speed=12, **kw):
        if hold_code is None:
            hold_code = kw.get("hold_key", kw.get("holdKey", ecodes.KEY_SCROLLLOCK))
        if isinstance(hold_code, str):
            try:
                codes = _parse_key_expr(hold_code)
                hold_code = codes[0] if len(codes) == 1 else ecodes.KEY_SCROLLLOCK
            except Exception:
                hold_code = ecodes.KEY_SCROLLLOCK
        self.enabled = bool(enabled)
        self.hold_code = hold_code
        try:
            self.speed = int(speed)
        except Exception:
            self.speed = 12
        self._active = False
        self._held_moves = set()
        self._held_click_keys = set()
        self._held_clicks = {}  # BTN code -> count of physical keys holding it

    @property
    def active(self):
        return self._active

    @active.setter
    def active(self, value):
        self._active = bool(value)

    def _release_clicks(self):
        out = [(ecodes.EV_KEY, btn, 0) for btn in sorted(self._held_clicks)]
        self._held_clicks.clear()
        self._held_click_keys.clear()
        return out

    def feed(self, code, value):
        if not self.enabled:
            return [(ecodes.EV_KEY, code, value)]
        if code == self.hold_code:
            if value == 1:
                self._active = True
                return []
            if value == 0:
                out = self._release_clicks()
                self._active = False
                self._held_moves.clear()
                return out
            return []  # repeat of the hold key: swallow
        if not self._active:
            return [(ecodes.EV_KEY, code, value)]
        if code in self.MOVES:
            if value == 1:
                self._held_moves.add(code)
            elif value == 0:
                self._held_moves.discard(code)
            return []
        if code in self.CLICKS:
            if value == 2:
                return []
            btn = self.CLICKS[code]
            if value == 1:
                if code in self._held_click_keys:
                    return []
                self._held_click_keys.add(code)
                self._held_clicks[btn] = self._held_clicks.get(btn, 0) + 1
                if self._held_clicks[btn] == 1:
                    return [(ecodes.EV_KEY, btn, 1)]
                return []
            if value == 0:
                if code in self._held_click_keys:
                    self._held_click_keys.discard(code)
                    self._held_clicks[btn] -= 1
                    if self._held_clicks[btn] <= 0:
                        del self._held_clicks[btn]
                        return [(ecodes.EV_KEY, btn, 0)]
                    return []
                if btn in self._held_clicks:
                    return []  # another key still holds this button
                return [(ecodes.EV_KEY, btn, 0)]
            return []
        return [(ecodes.EV_KEY, code, value)]

    def tick(self):
        if not self.enabled or not self._active or not self._held_moves:
            return []
        sum_x = sum(self.MOVES[c][0] for c in self._held_moves)
        sum_y = sum(self.MOVES[c][1] for c in self._held_moves)
        out = []
        if sum_x:
            out.append((ecodes.EV_REL, ecodes.REL_X, sum_x * self.speed))
        if sum_y:
            out.append((ecodes.EV_REL, ecodes.REL_Y, sum_y * self.speed))
        return out

    def reset(self):
        out = self._release_clicks()
        self._held_moves.clear()
        self._active = False
        return out


MOVES = MouseLayer.MOVES
CLICKS = MouseLayer.CLICKS


class SwapMap:
    """Bidirectional key-code swap preset (pure)."""

    SWAP_PRESETS = {
        "none": [],
        "caps-ctrl": [(ecodes.KEY_CAPSLOCK, ecodes.KEY_LEFTCTRL)],
        "alt-win": [(ecodes.KEY_LEFTMETA, ecodes.KEY_LEFTALT)],
        "ctrl-alt": [(ecodes.KEY_LEFTCTRL, ecodes.KEY_LEFTALT)],
    }

    def __init__(self, preset="none"):
        self.preset = preset if preset in self.SWAP_PRESETS else "none"
        self._map = {}
        for a, b in self.SWAP_PRESETS.get(self.preset, []):
            self._map[a] = b
            self._map[b] = a

    def apply(self, code):
        return self._map.get(code, code)

    def feed(self, code, value=1):
        return [(ecodes.EV_KEY, self.apply(code), value)]


SWAP_PRESETS = SwapMap.SWAP_PRESETS


def find_keyboards():
    """All evdev nodes that carry Ronin keyboard key events.

    (Adapted from socd.py: same VID/PID/name matching and NKRO-first
    ordering, but own/legacy virtual devices are excluded by name.)
    """
    if evdev is None or InputDevice is None:
        return []
    out = []
    for path in evdev.list_devices():
        try:
            dev = InputDevice(path)
        except Exception:
            continue
        info = dev.info
        caps = dev.capabilities().get(ecodes.EV_KEY, [])
        if (dev.name or "").strip() in EXCLUDED_DEVICE_NAMES:
            try:
                dev.close()
            except Exception:
                pass
            continue  # own (or legacy virtual) device — never grab it
        is_ronin_id = info.vendor == VID and info.product in (PID, 0x5088)
        is_ronin_name = "ronin" in (dev.name or "").lower() or "telink" in (dev.name or "").lower()
        if (is_ronin_id or is_ronin_name) and ecodes.KEY_W in caps and ecodes.KEY_A in caps:
            out.append(dev)
        else:
            try:
                dev.close()
            except Exception:
                pass
    # NKRO "…Keyboard" node first (the one that actually carries typing).
    out.sort(key=lambda d: (0 if (d.name or "").endswith("Keyboard") else 1, d.path))
    return out


# --------------------------------------------------------------------------
# Config: defaults, validation, persistence (single source of truth)
# --------------------------------------------------------------------------

DEFAULT_CONFIG = {
    "socd": {"enabled": True, "mode": "last", "pairs": "W,S;A,D;LEFT,RIGHT;UP,DOWN"},
    "knob": {"mode": "volume", "press": "default", "pressExpr": "CTRL+0",
             "up": "CTRL+TAB", "down": "CTRL+SHIFT+TAB"},
    "repeat": {"enabled": False, "delayMs": 400, "rateHz": 30},
    "mouse": {"enabled": False, "holdKey": "SCROLLLOCK", "speed": 12},
    "swaps": {"preset": "none"},
}

SOCD_MODES = ("last", "neutral", "first")
SOCD_MODE_ALIASES = {"snap": "neutral", "null": "neutral", "absolute": "first"}
KNOB_MODES = ("volume", "scroll", "hscroll", "zoom", "brightness", "media", "custom")
KNOB_PRESSES = ("default", "mute", "playpause", "middle", "left", "prtsc", "none", "chord")
SWAP_PRESET_NAMES = ("none", "caps-ctrl", "alt-win", "ctrl-alt")

CONFIG = copy.deepcopy(DEFAULT_CONFIG)
CONFIG_LOCK = threading.RLock()


def _deep_merge(base, partial):
    out = copy.deepcopy(base)
    if not isinstance(partial, dict):
        return out
    for k, v in partial.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = copy.deepcopy(v)
    return out


merge_config = _deep_merge


def _as_bool(value, fallback):
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    return fallback


def _clamp_int(value, lo, hi, fallback):
    if isinstance(value, bool):
        return fallback
    try:
        n = int(float(value))
    except Exception:
        return fallback
    return max(lo, min(hi, n))


def _fallback_expr(base_value, default_value, parser):
    try:
        parser(base_value)
        return base_value
    except Exception:
        return default_value


def _sanitize_config(raw, base):
    """Sanitize `raw` (partial or full) over the already-sanitized `base`."""
    out = copy.deepcopy(base)
    out.pop("audio", None)  # audio capture removed (standalone audio-bridge.py); tolerate old configs
    if not isinstance(raw, dict):
        return out

    def sec(name):
        v = raw.get(name)
        return v if isinstance(v, dict) else {}

    # --- socd ---
    s = sec("socd")
    if "enabled" in s:
        out["socd"]["enabled"] = _as_bool(s["enabled"], out["socd"]["enabled"])
    if "mode" in s:
        m = s["mode"].strip().lower() if isinstance(s["mode"], str) else ""
        m = SOCD_MODE_ALIASES.get(m, m)
        if m in SOCD_MODES:
            out["socd"]["mode"] = m
    if "pairs" in s and isinstance(s["pairs"], str) and s["pairs"].strip():
        v = s["pairs"].strip()
        if out["socd"]["enabled"]:
            # pairs are only parsed when used; bad pairs keep the old ones.
            try:
                parse_pairs(v)
                out["socd"]["pairs"] = v
            except Exception:
                out["socd"]["pairs"] = _fallback_expr(
                    out["socd"]["pairs"], DEFAULT_CONFIG["socd"]["pairs"], parse_pairs)
        else:
            out["socd"]["pairs"] = v

    # --- knob ---
    k = sec("knob")
    if "mode" in k:
        m = k["mode"].strip().lower() if isinstance(k["mode"], str) else ""
        if m in KNOB_MODES:
            out["knob"]["mode"] = m
    if "press" in k:
        p = k["press"].strip().lower() if isinstance(k["press"], str) else ""
        if p in KNOB_PRESSES:
            out["knob"]["press"] = p
    if "pressExpr" in k and isinstance(k["pressExpr"], str) and k["pressExpr"].strip():
        v = k["pressExpr"].strip()
        if out["knob"]["press"] == "chord":
            try:
                _parse_key_expr(v)
                out["knob"]["pressExpr"] = v
            except Exception:
                out["knob"]["pressExpr"] = _fallback_expr(
                    out["knob"]["pressExpr"], DEFAULT_CONFIG["knob"]["pressExpr"], _parse_key_expr)
        else:
            out["knob"]["pressExpr"] = v
    for field in ("up", "down"):
        if field in k and isinstance(k[field], str) and k[field].strip():
            v = k[field].strip()
            if out["knob"]["mode"] == "custom":
                try:
                    _parse_key_expr(v)
                    out["knob"][field] = v
                except Exception:
                    out["knob"][field] = _fallback_expr(
                        out["knob"][field], DEFAULT_CONFIG["knob"][field], _parse_key_expr)
            else:
                out["knob"][field] = v

    # --- repeat ---
    r = sec("repeat")
    if "enabled" in r:
        out["repeat"]["enabled"] = _as_bool(r["enabled"], out["repeat"]["enabled"])
    if "delayMs" in r:
        out["repeat"]["delayMs"] = _clamp_int(r["delayMs"], 100, 2000, out["repeat"]["delayMs"])
    if "rateHz" in r:
        out["repeat"]["rateHz"] = _clamp_int(r["rateHz"], 1, 80, out["repeat"]["rateHz"])

    # --- mouse ---
    m = sec("mouse")
    if "enabled" in m:
        out["mouse"]["enabled"] = _as_bool(m["enabled"], out["mouse"]["enabled"])
    if "holdKey" in m and isinstance(m["holdKey"], str) and m["holdKey"].strip():
        v = m["holdKey"].strip()
        if out["mouse"]["enabled"]:
            try:
                codes = _parse_key_expr(v)
                if len(codes) != 1:
                    raise ValueError("holdKey must be a single key")
                out["mouse"]["holdKey"] = v
            except Exception:
                out["mouse"]["holdKey"] = _fallback_expr(
                    out["mouse"]["holdKey"], DEFAULT_CONFIG["mouse"]["holdKey"], _parse_key_expr)
        else:
            out["mouse"]["holdKey"] = v
    if "speed" in m:
        out["mouse"]["speed"] = _clamp_int(m["speed"], 2, 40, out["mouse"]["speed"])

    # --- swaps ---
    w = sec("swaps")
    if "preset" in w:
        p = w["preset"].strip().lower() if isinstance(w["preset"], str) else ""
        if p in SWAP_PRESET_NAMES:
            out["swaps"]["preset"] = p
    return out


def validate_config(cfg=None, old_cfg=None, **kw):
    """Return a sanitized full config.

    Enum checks fall back to the old value (or the default when no old
    config is given); numbers are clamped (delayMs 100..2000, rateHz
    1..80, speed 2..40); pairs / holdKey / knob exprs are parsed only
    when the corresponding feature is used, and a bad value keeps the
    old one instead of raising.
    """
    if old_cfg is None:
        old_cfg = kw.get("old", kw.get("fallback", kw.get("base")))
    if isinstance(old_cfg, dict) and old_cfg:
        base = _sanitize_config(old_cfg, copy.deepcopy(DEFAULT_CONFIG))
    else:
        base = copy.deepcopy(DEFAULT_CONFIG)
    return _sanitize_config(cfg, base)


def get_config():
    with CONFIG_LOCK:
        return copy.deepcopy(CONFIG)


def set_config(cfg, old_cfg=None):
    validated = validate_config(cfg, old_cfg=old_cfg if old_cfg is not None else get_config())
    with CONFIG_LOCK:
        CONFIG.clear()
        CONFIG.update(copy.deepcopy(validated))
    return validated


def default_config_path():
    xdg = os.environ.get("XDG_CONFIG_HOME")
    base = Path(xdg) if xdg else (Path.home() / ".config")
    return base / "ronin-bridge" / "config.json"


config_file_path = default_config_path
config_path = default_config_path


def load_config(path=None):
    """Load + validate the persisted config, or defaults if absent/bad."""
    p = Path(path) if path else default_config_path()
    try:
        data = json.loads(p.read_text())
    except FileNotFoundError:
        return validate_config({})
    except Exception as e:
        print(f"[bridge] WARNING: could not load config {p}: {e}; using defaults", file=sys.stderr, flush=True)
        return validate_config({})
    if not isinstance(data, dict):
        print(f"[bridge] WARNING: config {p} is not an object; using defaults", file=sys.stderr, flush=True)
        return validate_config({})
    return validate_config(data)


def save_config(cfg, path=None):
    p = Path(path) if path else default_config_path()
    validated = validate_config(cfg, old_cfg=cfg)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(validated, indent=2) + "\n")
    return p


# --------------------------------------------------------------------------
# Builders: config section -> pure objects (exprs parsed only when used)
# --------------------------------------------------------------------------

def build_cleaner(cfg):
    socd_cfg = cfg.get("socd", {}) if isinstance(cfg, dict) else {}
    try:
        pairs = parse_pairs(socd_cfg.get("pairs", DEFAULT_PAIRS))
    except Exception:
        pairs = parse_pairs(DEFAULT_PAIRS)
    return SocdCleaner(pairs, mode=socd_cfg.get("mode", "last"))


def parse_hold_key(name):
    """'SCROLLLOCK' -> key code; falls back to KEY_SCROLLLOCK."""
    try:
        codes = _parse_key_expr(name)
        if len(codes) == 1:
            return codes[0]
    except Exception:
        pass
    return ecodes.KEY_SCROLLLOCK


def build_mouse_layer(cfg):
    mouse_cfg = cfg.get("mouse", {}) if isinstance(cfg, dict) else {}
    return MouseLayer(
        bool(mouse_cfg.get("enabled", False)),
        parse_hold_key(mouse_cfg.get("holdKey", "SCROLLLOCK")),
        mouse_cfg.get("speed", 12),
    )


def build_repeat_scheduler(cfg):
    rep_cfg = cfg.get("repeat", {}) if isinstance(cfg, dict) else {}
    return RepeatScheduler(
        bool(rep_cfg.get("enabled", False)),
        rep_cfg.get("delayMs", 400),
        rep_cfg.get("rateHz", 30),
    )


def build_knob_mapper(cfg):
    """Rebuild a KnobMapper from the knob config section.

    Reuses socd.py's CLI chord parsing: a named press passes through as
    `press`, anything else is treated as a chord via pressExpr; the
    up/down exprs are only parsed in custom mode.
    """
    knob_cfg = cfg.get("knob", {}) if isinstance(cfg, dict) else {}
    mode = knob_cfg.get("mode", "volume")
    press_cfg = knob_cfg.get("press", "default")
    press = None
    press_expr = None
    if press_cfg == "chord":
        press = "custom"
        press_expr = knob_cfg.get("pressExpr") or None
    elif press_cfg in ("default", None, ""):
        press = None
    elif press_cfg in ("mute", "playpause", "middle", "left", "prtsc", "none"):
        press = press_cfg
    else:
        # A raw chord string (socd.py --knob-press "CTRL+0" style).
        press = "custom"
        press_expr = press_cfg
    up_expr = knob_cfg.get("up") if mode == "custom" else None
    down_expr = knob_cfg.get("down") if mode == "custom" else None
    try:
        return KnobMapper(mode, press=press, up_expr=up_expr, down_expr=down_expr, press_expr=press_expr)
    except Exception:
        return KnobMapper("volume")


def knob_is_active(knob):
    return knob.mode != "volume" or bool(knob.press_codes) or knob.press != "mute"


# --------------------------------------------------------------------------
# BridgeState: config + pure machines + ui writes
# --------------------------------------------------------------------------

_REV_ECODES = {}
try:
    for _k, _v in ecodes.ecodes.items():
        _REV_ECODES.setdefault(_v, _k)
except Exception:
    _REV_ECODES = {}


def _code_name(code):
    return _REV_ECODES.get(code, str(code))


class BridgeState:
    def __init__(self, cfg=None, dry_run=False, verbose=False,
                 http_port=8766, config_path=None):
        self.lock = threading.RLock()
        self.ui_write_lock = threading.RLock()
        self.config = validate_config(cfg if isinstance(cfg, dict) else {})
        self.dry_run = bool(dry_run)
        self.verbose = bool(verbose)
        self.http_port = int(http_port)
        self.config_path = Path(config_path) if config_path else default_config_path()
        self.start_time = time.time()
        self.shutdown_event = threading.Event()

        self.cleaner = build_cleaner(self.config)
        self.knob = build_knob_mapper(self.config)
        self.swaps = SwapMap(self.config.get("swaps", {}).get("preset", "none"))
        self.mouse = build_mouse_layer(self.config)
        self.repeat = build_repeat_scheduler(self.config)

        self.ui = None
        self.read_devices = []
        self.grabbed_devices = []

        self.http_server = None
        self.http_thread = None

        with CONFIG_LOCK:
            CONFIG.clear()
            CONFIG.update(copy.deepcopy(self.config))

    # --- config ------------------------------------------------------
    def get_config(self):
        with self.lock:
            return copy.deepcopy(self.config)

    def apply_config(self, new_cfg):
        """Validate + apply live. Returns the sanitized full config.

        Pairs change: release held keys through ui first, then rebuild
        the cleaner and reset repeat. Mode-only change: set cleaner.mode
        in place. Knob/mouse/repeat/swap sections rebuild their machine
        when changed.
        """
        validated = validate_config(new_cfg, old_cfg=self.get_config())
        with self.lock:
            old = copy.deepcopy(self.config)
            pairs_changed = old["socd"]["pairs"] != validated["socd"]["pairs"]
            mode_changed = old["socd"]["mode"] != validated["socd"]["mode"]
            socd_just_enabled = (not old["socd"]["enabled"]) and validated["socd"]["enabled"]
            mouse_changed = old["mouse"] != validated["mouse"]

            releases = []
            if pairs_changed or socd_just_enabled:
                releases += [(ecodes.EV_KEY, c, v) for c, v in self.cleaner.release_all()]
            if mouse_changed:
                # reset() yields click releases only if a click was held.
                releases += list(self.mouse.reset())
            if releases:
                self._log_outputs(releases, context="release")
                self._write_outputs(releases)

            self.config = copy.deepcopy(validated)
            with CONFIG_LOCK:
                CONFIG.clear()
                CONFIG.update(copy.deepcopy(validated))

            if pairs_changed or socd_just_enabled:
                self.cleaner = build_cleaner(validated)
                self.repeat.reset()
            elif mode_changed:
                self.cleaner.mode = validated["socd"]["mode"]

            if old["knob"] != validated["knob"]:
                self.knob = build_knob_mapper(validated)
            self.swaps = SwapMap(validated["swaps"]["preset"])
            if mouse_changed:
                self.mouse = build_mouse_layer(validated)
            if old["repeat"] != validated["repeat"]:
                self.repeat.configure(
                    validated["repeat"]["enabled"],
                    validated["repeat"]["delayMs"],
                    validated["repeat"]["rateHz"],
                )
        return copy.deepcopy(validated)

    # --- status --------------------------------------------------------
    def grabbed_paths(self):
        with self.lock:
            return [getattr(d, "path", str(d)) for d in list(self.grabbed_devices)]

    def status_dict(self):
        return {
            "ok": True,
            "name": "ronin-bridge",
            "version": 1,
            "uptimeSec": int(time.time() - self.start_time),
            "dryRun": bool(self.dry_run),
            "grabbed": self.grabbed_paths(),
            "config": self.get_config(),
        }

    # --- ui output -----------------------------------------------------
    def _write_outputs(self, outputs):
        """Write a batch + one syn under the global ui lock. No-op if no ui."""
        if not outputs or self.ui is None:
            return outputs
        with self.ui_write_lock:
            try:
                for etype, code, value in outputs:
                    self.ui.write(etype, code, value)
                self.ui.syn()
            except Exception as e:
                print(f"[bridge] WARNING: ui write failed: {e}", file=sys.stderr, flush=True)
        return outputs

    write_outputs = _write_outputs

    def _log_outputs(self, outputs, in_code=None, in_value=None, context=""):
        if not (self.verbose or self.dry_run):
            return
        for etype, code, value in outputs:
            if in_code is not None:
                print(f"[bridge] in {_code_name(in_code)}={in_value} -> out type={etype} {_code_name(code)}={value}", flush=True)
            elif context:
                print(f"[bridge] {context} out type={etype} {_code_name(code)}={value}", flush=True)
            else:
                print(f"[bridge] out type={etype} {_code_name(code)}={value}", flush=True)

    def _track_repeat(self, outputs, now_ms):
        for etype, code, value in outputs:
            if etype != ecodes.EV_KEY:
                continue
            if value == 1:
                self.repeat.down(code, now_ms)
            elif value == 0:
                self.repeat.up(code)

    # --- event routing ---------------------------------------------------
    def handle_key_event(self, code, value, now_ms=None):
        """Route one EV_KEY event; returns the output triples written."""
        if now_ms is None:
            now_ms = int(time.time() * 1000)
        with self.lock:
            cfg = self.config
            mouse = self.mouse
            # a. mouse layer
            if (cfg["mouse"]["enabled"] and mouse.enabled
                    and (code == mouse.hold_code or mouse.active
                         or code in MouseLayer.MOVES or code in MouseLayer.CLICKS)):
                outs = mouse.feed(code, value)
                self._log_outputs(outs, code, value, context="mouse")
                self._write_outputs(outs)
                return outs
            # b. key swaps
            code = self.swaps.apply(code)
            # c. knob
            if knob_is_active(self.knob) and code in (ecodes.KEY_VOLUMEUP, ecodes.KEY_VOLUMEDOWN, ecodes.KEY_MUTE):
                outs = self.knob.feed(code, value, now_ms)
                self._track_repeat(outs, now_ms)
                self._log_outputs(outs, code, value, context="knob")
                self._write_outputs(outs)
                return outs
            # d. repeat synthesizer owns repeats
            if cfg["repeat"]["enabled"] and value == 2:
                if self.verbose or self.dry_run:
                    print(f"[bridge] drop repeat {_code_name(code)}=2 (synthesizer owns repeats)", flush=True)
                return []
            # e. SOCD cleaner or passthrough
            if cfg["socd"]["enabled"]:
                outs = [(ecodes.EV_KEY, c, v) for c, v in self.cleaner.feed(code, value)]
            else:
                outs = [(ecodes.EV_KEY, code, value)]
            self._track_repeat(outs, now_ms)
            self._log_outputs(outs, code, value)
            self._write_outputs(outs)
            return outs

    def handle_ticks(self, now_ms=None):
        """Repeat-due + mouse movement outputs for this tick."""
        if now_ms is None:
            now_ms = int(time.time() * 1000)
        with self.lock:
            cfg = self.config
            outs = []
            if cfg["repeat"]["enabled"]:
                for code in self.repeat.due(now_ms):
                    outs.append((ecodes.EV_KEY, code, 2))
            if cfg["mouse"]["enabled"]:
                outs += self.mouse.tick()
            if outs:
                if self.verbose or self.dry_run:
                    for etype, code, value in outs:
                        print(f"[bridge] tick out type={etype} {_code_name(code)}={value}", flush=True)
                self._write_outputs(outs)
            return outs

    def ticks_active(self):
        with self.lock:
            return bool(self.config["repeat"]["enabled"] or self.config["mouse"]["enabled"])

# --------------------------------------------------------------------------
# HTTP control API
# --------------------------------------------------------------------------

def start_http_server(state):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def _send_json(self, status, obj):
            body = json.dumps(obj).encode()
            try:
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_OPTIONS(self):
            try:
                self.send_response(204)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
                self.send_header("Content-Length", "0")
                self.end_headers()
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_GET(self):
            path = urlparse(self.path).path
            if path == "/status":
                self._send_json(200, state.status_dict())
            else:
                self._send_json(404, {"ok": False, "error": "not found"})

        def do_POST(self):
            path = urlparse(self.path).path
            if path != "/config":
                self._send_json(404, {"ok": False, "error": "not found"})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except Exception:
                self._send_json(400, {"ok": False, "error": "bad Content-Length"})
                return
            body = self.rfile.read(length) if length > 0 else b""
            try:
                partial = json.loads(body.decode("utf-8") or "{}")
            except Exception as e:
                self._send_json(400, {"ok": False, "error": str(e)})
                return
            if not isinstance(partial, dict):
                self._send_json(400, {"ok": False, "error": "JSON body must be an object"})
                return
            try:
                validated = state.apply_config(partial)
            except Exception as e:
                print(f"[bridge] WARNING: config apply failed: {e!r}", file=sys.stderr, flush=True)
                self._send_json(500, {"ok": False, "error": str(e)})
                return
            try:
                save_config(validated, state.config_path)
            except Exception as e:
                print(f"[bridge] WARNING: could not save config to {state.config_path}: {e}", file=sys.stderr, flush=True)
            self._send_json(200, {"ok": True, "config": validated})

    try:
        server = ThreadingHTTPServer(("127.0.0.1", state.http_port), Handler)
    except OSError as e:
        print(f"[bridge] WARNING: HTTP control port {state.http_port} unavailable ({e}); continuing without HTTP control (evdev still works)", file=sys.stderr, flush=True)
        return None
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True, name="ronin-bridge-http")
    state.http_server = server
    state.http_thread = thread
    thread.start()
    print(f"[bridge] HTTP control listening http://127.0.0.1:{state.http_port}/status", flush=True)
    return server


# --------------------------------------------------------------------------
# main
# --------------------------------------------------------------------------

def _cli_partial(args):
    """Build the config partial implied by CLI flags (non-None only)."""
    partial = {}
    socd = {}
    if getattr(args, "mode", None):
        socd["mode"] = args.mode
    if getattr(args, "pairs", None) is not None:
        socd["pairs"] = args.pairs
    if socd:
        partial["socd"] = socd
    knob = {}
    if getattr(args, "knob", None):
        knob["mode"] = args.knob
    knob_press = getattr(args, "knob_press", None)
    if knob_press:
        # socd.py CLI chord parsing: named press vs chord expression.
        if knob_press in ("mute", "playpause", "middle", "left", "prtsc", "none"):
            knob["press"] = knob_press
        elif knob_press == "default":
            knob["press"] = "default"
        else:
            knob["press"] = "chord"
            knob["pressExpr"] = knob_press
    if getattr(args, "knob_up", None) is not None:
        knob["up"] = args.knob_up
    if getattr(args, "knob_down", None) is not None:
        knob["down"] = args.knob_down
    if knob:
        partial["knob"] = knob
    return partial


def main(argv=None):
    ap = argparse.ArgumentParser(description="Ronin Bridge: SOCD/knob/repeat/mouse/swaps + HTTP control")
    ap.add_argument("--dry-run", action="store_true", help="log decisions without grabbing/emitting")
    ap.add_argument("--verbose", action="store_true", help="log every decision")
    ap.add_argument("--http-port", type=int, default=8766, help="HTTP control port (default 8766)")
    ap.add_argument("--mode", default=None, choices=["last", "neutral", "first", "snap", "null", "absolute"],
                    help="SOCD mode override")
    ap.add_argument("--pairs", default=None, help="e.g. 'W,S;A,D;LEFT,RIGHT;UP,DOWN'")
    ap.add_argument("--knob", default=None, choices=["volume", "scroll", "hscroll", "zoom", "brightness", "media", "custom"],
                    help="volume knob repurpose override")
    ap.add_argument("--knob-press", default=None, help="knob press action: mute|playpause|middle|left|prtsc|none|default or a chord like CTRL+0")
    ap.add_argument("--knob-up", default=None, help="custom mode: key/chord for clockwise (e.g. CTRL+W)")
    ap.add_argument("--knob-down", default=None, help="custom mode: key/chord for counter-clockwise")
    ap.add_argument("--config", default=None, help="config file path (default $XDG_CONFIG_HOME/ronin-bridge/config.json)")
    args = ap.parse_args(argv)

    cfg_path = Path(args.config) if args.config else default_config_path()
    loaded = load_config(cfg_path)
    cfg = validate_config(_deep_merge(loaded, _cli_partial(args)), old_cfg=loaded)
    state = BridgeState(cfg, dry_run=args.dry_run, verbose=args.verbose,
                        http_port=args.http_port, config_path=cfg_path)

    def _stop(signum, frame):
        state.shutdown_event.set()
    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    devices = find_keyboards()
    print(f"[bridge] mode={state.cleaner.mode} pairs={cfg['socd']['pairs']} socd_enabled={cfg['socd']['enabled']}")
    if knob_is_active(state.knob):
        print(f"[bridge] knob mode={state.knob.mode} press={state.knob.press}")
    print(f"[bridge] config={cfg_path} repeat={cfg['repeat']} mouse={cfg['mouse']} swaps={cfg['swaps']}")
    for d in devices:
        print(f"[bridge] candidate: {d.path} '{d.name}' vid={d.info.vendor:04X} pid={d.info.product:04X}")
    if not devices:
        print("[bridge] WARNING: Ronin keyboard evdev node not found yet; will rescan (plug in USB/dongle/BT).", file=sys.stderr, flush=True)

    ui = None
    grabbed = []       # really-grabbed devices
    read_devices = []  # devices select()ed (== grabbed, or candidates in dry-run)
    if not args.dry_run:
        if evdev is None or UInput is None:
            print("[bridge] python-evdev not installed. Install with: sudo pacman -S python-evdev  (Arch/CachyOS)", file=sys.stderr, flush=True)
            return 2
        key_caps = []
        seen = set()

        def _add_cap(c):
            if c not in seen:
                seen.add(c); key_caps.append(c)

        for d in devices:
            for c in d.capabilities().get(ecodes.EV_KEY, []):
                _add_cap(c)
        extra_caps = [ecodes.BTN_LEFT, ecodes.BTN_MIDDLE, ecodes.BTN_RIGHT,
                      ecodes.KEY_BRIGHTNESSUP, ecodes.KEY_BRIGHTNESSDOWN,
                      ecodes.KEY_NEXTSONG, ecodes.KEY_PREVIOUSSONG, ecodes.KEY_PLAYPAUSE, ecodes.KEY_SYSRQ]
        for c in extra_caps:
            _add_cap(c)
        # Knob codes now, plus exprs from the config so later live knob
        # changes never need the uinput device to be recreated.
        for c in list(state.knob.up_codes) + list(state.knob.down_codes) + list(state.knob.press_codes):
            _add_cap(c)
        for expr in (cfg["knob"].get("up"), cfg["knob"].get("down"), cfg["knob"].get("pressExpr")):
            try:
                for c in _parse_key_expr(expr):
                    _add_cap(c)
            except Exception:
                pass
        try:
            ui = UInput({ecodes.EV_KEY: key_caps,
                         ecodes.EV_REL: [ecodes.REL_X, ecodes.REL_Y, ecodes.REL_WHEEL, ecodes.REL_HWHEEL]},
                        name="Ronin Bridge")
        except PermissionError:
            print("[bridge] No write access to /dev/uinput. Add yourself to the 'input' group (usually sufficient with the udev ACL):", file=sys.stderr, flush=True)
            print("[bridge]   sudo usermod -aG input $USER   # then re-login", file=sys.stderr, flush=True)
            return 3
        except Exception as ex:
            print(f"[bridge] could not create virtual device: {ex}", file=sys.stderr, flush=True)
            return 3
        state.ui = ui
        for d in devices:
            try:
                d.grab()
                grabbed.append(d)
                print(f"[bridge] grabbed {d.path}")
            except Exception as ex:
                print(f"[bridge] could not grab {d.path}: {ex}", file=sys.stderr, flush=True)
                try:
                    d.close()
                except Exception:
                    pass
        if devices and not grabbed:
            print("[bridge] no device could be grabbed — is another instance running?", file=sys.stderr, flush=True)
            try:
                ui.close()
            except Exception:
                pass
            return 4
        if grabbed:
            print("[bridge] virtual keyboard 'Ronin Bridge' live. Ctrl+C to stop.")
        read_devices = grabbed  # same list object: rescan appends are visible
    else:
        print("[bridge] DRY RUN: logging decisions, not grabbing/emitting.")
        read_devices = list(devices)
    state.grabbed_devices = grabbed
    state.read_devices = read_devices

    http_server = start_http_server(state)

    import select
    last_scan = time.monotonic()
    try:
        while not state.shutdown_event.is_set():
            if not args.dry_run and time.monotonic() - last_scan > 2.0:
                last_scan = time.monotonic()
                grabbed_paths = [g.path for g in grabbed]
                for d in find_keyboards():
                    if d.path in grabbed_paths:
                        try:
                            d.close()
                        except Exception:
                            pass
                        continue
                    try:
                        d.grab()
                        grabbed.append(d)
                        print(f"[bridge] grabbed (reconnected) {d.path} '{d.name}'")
                    except Exception:
                        try:
                            d.close()
                        except Exception:
                            pass
            timeout = 0.02 if state.ticks_active() else 0.25
            try:
                r, _, _ = select.select(list(read_devices), [], [], timeout)
            except (ValueError, OSError):
                r = []
                time.sleep(timeout)
            for dev in list(r):
                try:
                    events = dev.read()
                except OSError:
                    print(f"[bridge] device gone: {dev.path} (will rescan)")
                    try: dev.ungrab()
                    except Exception: pass
                    try: dev.close()
                    except Exception: pass
                    if dev in grabbed: grabbed.remove(dev)
                    if read_devices is not grabbed and dev in read_devices: read_devices.remove(dev)
                    continue
                for event in events:
                    if event.type != ecodes.EV_KEY:
                        continue
                    state.handle_key_event(event.code, event.value, int(time.time() * 1000))
            state.handle_ticks(int(time.time() * 1000))
            if not read_devices and not args.dry_run:
                time.sleep(0.05)
    except KeyboardInterrupt:
        pass
    finally:
        state.shutdown_event.set()
        with state.lock:
            cleaner_outs = [(ecodes.EV_KEY, c, v) for c, v in state.cleaner.release_all()]
            mouse_outs = list(state.mouse.reset())
            state.repeat.reset()
            if cleaner_outs or mouse_outs:
                state._write_outputs(cleaner_outs + mouse_outs)
                if ui is not None:
                    with state.ui_write_lock:
                        try: ui.syn()
                        except Exception: pass
        if http_server is not None:
            try:
                http_server.shutdown(); http_server.server_close()
            except Exception:
                pass
        if not args.dry_run:
            if ui is not None:
                try: ui.close()
                except Exception: pass
            for d in list(grabbed):
                try: d.ungrab()
                except Exception: pass
                try: d.close()
                except Exception: pass
        else:
            for d in list(read_devices):
                try: d.close()
                except Exception: pass
        print("[bridge] stopped; keys released, devices ungrabbed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
