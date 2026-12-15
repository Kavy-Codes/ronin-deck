#!/usr/bin/env python3
"""
SOCD cleaner for the EvoFox Ronin TKL (host-level, Linux/evdev).

Simultaneous Opposite Cardinal Directions cleaning for movement pairs
(W+S, A+D, arrows): when both directions of a pair are held, only the
most recently pressed one is emitted; releasing it hands back to the
still-held opposite key instantly. Standard competitive-SOCD behaviour
(last-input priority with handback).

How it works: grabs the physical keyboard's evdev node and re-emits
events through a virtual uinput keyboard. All non-pair keys pass through
unchanged. The browser/WebHID path (hidraw) is unaffected — the web app
still sees raw HID reports for lighting capture.

Usage:
  python3 socd.py [--pairs "W,S;A,D"] [--dry-run]
Pairs are KEY_ names without the KEY_ prefix, separated by ';' between
pairs and ',' inside a pair. Default: W,S;A,D;LEFT,RIGHT;UP,DOWN.

Needs: python3-evdev, read access to /dev/input/event*, write access to
/dev/uinput (input group + udev ACL usually sufficient). On failure it
prints the exact blocker. Hardware writes are never involved; exiting
(Ctrl+C) releases every emitted key and ungabs the device.
"""
import argparse, signal, sys, time

try:
    import evdev
    from evdev import InputDevice, UInput, ecodes
except ImportError:
    print("python-evdev not installed. Install with: sudo pacman -S python-evdev  (Arch/CachyOS)", file=sys.stderr)
    raise SystemExit(2)

VID, PID = 0x320F, 0x5055
DEFAULT_PAIRS = "W,S;A,D;LEFT,RIGHT;UP,DOWN"


def _parse_key_expr(expr):
    """'CTRL+W' / 'MEDIA_PLAY_PAUSE' / 'BTN_LEFT' -> [codes]."""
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
            raise SystemExit(f"unknown key in knob spec: {part!r}")
    return codes


class KnobMapper:
    """Pure knob translator. feed(code, value, now_ms) -> [(type, code, value)].

    VOLUMEUP/VOLUMEDOWN detent ticks and MUTE press are translated per mode.
    Duplicate ticks arriving on two evdev nodes (boot + NKRO report the same
    physical detent in some modes) are deduped within 40ms per direction.
    """

    PRESS_DEFAULTS = {
        "volume": "mute", "scroll": "middle", "hscroll": "middle",
        "zoom": "CTRL+0", "brightness": "mute", "media": "playpause", "custom": "mute",
    }

    def __init__(self, mode="volume", press=None, up_expr=None, down_expr=None, press_expr=None):
        self.mode = mode
        self.press = press or self.PRESS_DEFAULTS.get(mode, "mute")
        self.up_codes = _parse_key_expr(up_expr) if up_expr else []
        self.down_codes = _parse_key_expr(down_expr) if down_expr else []
        self.press_codes = _parse_key_expr(press_expr) if press_expr else []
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
                to the still-held opposite key. (Hold A, tap D: A cancels,
                D registers; release D: A resumes.)
      neutral — Snap Tap / null-bind: conflict cancels BOTH to neutral;
                releasing either resumes the other.
      first   — first input wins until released; later opposite ignored.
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
    pairs = []
    for chunk in spec.split(";"):
        chunk = chunk.strip()
        if not chunk:
            continue
        names = [n.strip().upper() for n in chunk.split(",") if n.strip()]
        if len(names) != 2:
            raise SystemExit(f"pair must have exactly 2 keys: {chunk!r}")
        codes = []
        for n in names:
            key = n if n.startswith("KEY_") else f"KEY_{n}"
            if key not in ecodes.ecodes:
                raise SystemExit(f"unknown key name: {n!r} (try e.g. W, A, LEFT, SPACE)")
            codes.append(ecodes.ecodes[key])
        pairs.append(tuple(codes))
    if not pairs:
        raise SystemExit("no pairs given")
    return pairs


def find_keyboards():
    """All evdev nodes that carry Ronin keyboard key events.

    The board exposes several input devices (boot keyboard, NKRO keyboard,
    consumer, mouse). Only the NKRO "...Keyboard" node carries typing in
    NKRO mode, but which node is which varies with transport (wired
    320f:5055, 2.4G dongle 320f:5088, Bluetooth by name). Return every
    candidate with movement-key caps; the caller grabs them all so mode
    switches (Fn+1..5 re-enumerate the USB device) can't strand it.
    """
    out = []
    for path in evdev.list_devices():
        try:
            dev = InputDevice(path)
        except Exception:
            continue
        info = dev.info
        caps = dev.capabilities().get(ecodes.EV_KEY, [])
        if (dev.name or "").strip() == "Ronin SOCD":
            continue  # own virtual device from a previous run — never grab it
        is_ronin_id = info.vendor == VID and info.product in (PID, 0x5088)
        is_ronin_name = "ronin" in (dev.name or "").lower() or "telink" in (dev.name or "").lower()
        if (is_ronin_id or is_ronin_name) and ecodes.KEY_W in caps and ecodes.KEY_A in caps:
            out.append(dev)
    # NKRO "…Keyboard" node first (the one that actually carries typing).
    out.sort(key=lambda d: (0 if (d.name or "").endswith("Keyboard") else 1, d.path))
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    ap.add_argument("--pairs", default=DEFAULT_PAIRS, help="e.g. 'W,S;A,D;LEFT,RIGHT;UP,DOWN'")
    ap.add_argument("--mode", default="last", choices=["last", "neutral", "first", "snap", "null", "absolute"],
                    help="last=SOCD newest wins (default), neutral/snap/null=Snap Tap (both cancel), first=first wins")
    ap.add_argument("--dry-run", action="store_true", help="log cleaned events without grabbing/emitting")
    ap.add_argument("--knob", default="volume", choices=["volume", "scroll", "hscroll", "zoom", "brightness", "media", "custom"],
                    help="volume knob repurpose (default volume = untouched passthrough)")
    ap.add_argument("--knob-press", default=None, help="knob press action: mute|playpause|middle|left|none or a chord like CTRL+0")
    ap.add_argument("--knob-up", default=None, help="custom mode: key/chord for clockwise (e.g. CTRL+W)")
    ap.add_argument("--knob-down", default=None, help="custom mode: key/chord for counter-clockwise")
    ap.add_argument("--verbose", action="store_true", help="log every pair decision")
    args = ap.parse_args()

    pairs = parse_pairs(args.pairs)
    mode_alias = {"snap": "neutral", "null": "neutral", "absolute": "first"}
    cleaner = SocdCleaner(pairs, mode_alias.get(args.mode, args.mode))
    knob_press_codes = None
    knob_press = args.knob_press
    if knob_press and knob_press not in ("mute", "playpause", "middle", "left", "none"):
        knob_press_codes = _parse_key_expr(knob_press)
        knob_press = "custom"
    knob = KnobMapper(args.knob, press=knob_press, up_expr=args.knob_up, down_expr=args.knob_down, press_expr=knob_press_codes)
    _rev = {v: k for k, v in ecodes.ecodes.items()}
    names = {c: _rev.get(c, str(c)) for pair in pairs for c in pair}

    devices = find_keyboards()
    if not devices:
        print(f"Ronin keyboard evdev node not found (VID {VID:04X}).", file=sys.stderr)
        print("Plug it in (USB/dongle/BT) — nodes are /dev/input/event*.", file=sys.stderr)
        return 2
    print(f"[socd] mode={cleaner.mode} pairs={args.pairs}")
    knob_active = args.knob != "volume" or knob.press_codes or knob.press != "mute"
    if knob_active:
        print(f"[socd] knob mode={args.knob} press={knob.press}")
    for d in devices:
        print(f"[socd] candidate: {d.path} '{d.name}' vid={d.info.vendor:04X} pid={d.info.product:04X}")

    ui = None
    grabbed = []
    if not args.dry_run:
        key_caps = []
        seen = set()
        for d in devices:
            for c in d.capabilities().get(ecodes.EV_KEY, []):
                if c not in seen:
                    seen.add(c); key_caps.append(c)
        extra_caps = [ecodes.BTN_LEFT, ecodes.BTN_MIDDLE, ecodes.BTN_RIGHT,
                      ecodes.KEY_BRIGHTNESSUP, ecodes.KEY_BRIGHTNESSDOWN,
                      ecodes.KEY_NEXTSONG, ecodes.KEY_PREVIOUSSONG, ecodes.KEY_PLAYPAUSE]
        for c in extra_caps + knob.up_codes + knob.down_codes + knob.press_codes:
            if c not in key_caps:
                key_caps.append(c)
        try:
            ui = UInput({ecodes.EV_KEY: key_caps, ecodes.EV_REL: [ecodes.REL_WHEEL, ecodes.REL_HWHEEL]}, name="Ronin SOCD")
        except PermissionError:
            print("No write access to /dev/uinput. Add yourself to the 'input' group (usually sufficient with the udev ACL):", file=sys.stderr)
            print("  sudo usermod -aG input $USER   # then re-login", file=sys.stderr)
            return 3
        for d in devices:
            try:
                d.grab()
                grabbed.append(d)
                print(f"[socd] grabbed {d.path}")
            except Exception as ex:
                print(f"[socd] could not grab {d.path}: {ex}", file=sys.stderr)
        if not grabbed:
            print("[socd] no device could be grabbed — is another instance running?", file=sys.stderr)
            return 4
        print("[socd] virtual keyboard 'Ronin SOCD' live. Ctrl+C to stop.")
    else:
        print("[socd] DRY RUN: logging cleaned events, not grabbing/emitting.")
        grabbed = list(devices)

    running = [True]
    def _stop(signum, frame):
        running[0] = False
    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    import select
    last_scan = time.time()
    try:
        while running[0]:
            if not args.dry_run and time.time() - last_scan > 2.0:
                last_scan = time.time()
                for d in find_keyboards():
                    if d.path not in [g.path for g in grabbed]:
                        try:
                            d.grab(); grabbed.append(d)
                            print(f"[socd] grabbed (reconnected) {d.path} '{d.name}'")
                        except Exception:
                            pass
            r, _, _ = select.select(grabbed, [], [], 0.25)
            for dev in list(r):
                try:
                    events = dev.read()
                except OSError:
                    print(f"[socd] device gone: {dev.path} (will rescan)")
                    try: dev.ungrab()
                    except Exception: pass
                    if dev in grabbed: grabbed.remove(dev)
                    continue
                batch = []
                for event in events:
                    if event.type != ecodes.EV_KEY:
                        continue
                    if knob_active and event.code in (ecodes.KEY_VOLUMEUP, ecodes.KEY_VOLUMEDOWN, ecodes.KEY_MUTE):
                        for etype, code, value in knob.feed(event.code, event.value, int(time.time() * 1000)):
                            if args.verbose or args.dry_run:
                                print(f"[socd] knob in {event.code}={event.value} -> out type={etype} {code}={value}", flush=True)
                            if not args.dry_run:
                                ui.write(etype, code, value)
                                batch.append(code)
                        continue
                    for code, value in cleaner.feed(event.code, event.value):
                        if args.verbose or args.dry_run:
                            print(f"[socd] in {names.get(event.code, event.code)}={event.value} -> out {names.get(code, code)}={value}", flush=True)
                        if not args.dry_run:
                            ui.write(ecodes.EV_KEY, code, value)
                            batch.append(code)
                if batch and not args.dry_run:
                    ui.syn()
            if not grabbed and not args.dry_run:
                time.sleep(0.25)
    finally:
        for code, value in cleaner.release_all():
            if not args.dry_run:
                try: ui.write(ecodes.EV_KEY, code, value)
                except Exception: pass
        if not args.dry_run:
            try: ui.syn()
            except Exception: pass
            ui.close()
            for d in grabbed:
                try: d.ungrab()
                except Exception: pass
        print("[socd] stopped; keys released, devices ungrabbed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
