"""Ronin Bridge logic tests (pure, no hardware)."""
import importlib.util, json, sys, tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "ronin_bridge", Path(__file__).parent.parent / "native" / "ronin-bridge.py")
bridge = importlib.util.module_from_spec(spec); spec.loader.exec_module(bridge)
from evdev import ecodes

A, D, W, S = ecodes.KEY_A, ecodes.KEY_D, ecodes.KEY_W, ecodes.KEY_S
EV_KEY, EV_REL = ecodes.EV_KEY, ecodes.EV_REL

fails = []
total = [0]
def check(name, got, want):
    total[0] += 1
    if got == want:
        print("PASS", name)
    else:
        fails.append(name)
        print("FAIL", name, "got", got, "want", want)

def check_true(name, got):
    check(name, bool(got), True)

# --- SOCD cleaner, last mode: A/D sequence with handback ---
c = bridge.SocdCleaner([(A, D), (W, S)], mode="last")
def seq(*steps):
    out = []
    for code, val in steps:
        out += c.feed(code, val)
    return out

check("press A -> A down", seq((A, 1)), [(A, 1)])
check("press D while A held -> A up, D down", seq((D, 1)), [(A, 0), (D, 1)])
check("repeat suppressed A (not emitted)", seq((A, 2)), [])
check("repeat passes D", seq((D, 2)), [(D, 2)])
check("release D -> D up, A handback down", seq((D, 0)), [(D, 0), (A, 1)])
check("release A -> A up", seq((A, 0)), [(A, 0)])
check("release_all after A+D emits only D",
      (c.feed(A, 1), c.feed(D, 1), c.release_all())[2], [(D, 0)])

# --- knob: scroll + 40ms dedupe ---
k = bridge.KnobMapper("scroll")
check("knob scroll up tick", k.feed(ecodes.KEY_VOLUMEUP, 1, 0), [(EV_REL, ecodes.REL_WHEEL, 1)])
check("knob scroll up 10ms dup dropped", k.feed(ecodes.KEY_VOLUMEUP, 1, 10), [])
check("knob scroll up 39ms dup dropped", k.feed(ecodes.KEY_VOLUMEUP, 1, 39), [])
check("knob scroll down after window", k.feed(ecodes.KEY_VOLUMEDOWN, 1, 100), [(EV_REL, ecodes.REL_WHEEL, -1)])
check("knob scroll press=middle click", k.feed(ecodes.KEY_MUTE, 1, 200),
      [(EV_KEY, ecodes.BTN_MIDDLE, 1), (EV_KEY, ecodes.BTN_MIDDLE, 0)])
check("knob release edges ignored", k.feed(ecodes.KEY_VOLUMEUP, 0, 300), [])

# --- RepeatScheduler: down at 0, delay 400, rate 30 (~33.3ms) ---
rep = bridge.RepeatScheduler(True, 400, 30)
rep.down(A, 0)
check("repeat due(399) empty", rep.due(399), [])
check("repeat due(400) first", rep.due(400), [A])
check("repeat due(420) empty", rep.due(420), [])
check_true("repeat due(434) contains code", A in rep.due(434))
check("repeat due(434) again empty", rep.due(434), [])
rep.up(A)
check("repeat after up empty at 1000", rep.due(1000), [])
rep_off = bridge.RepeatScheduler(False, 400, 30)
rep_off.down(A, 0)
check("repeat disabled due always []", rep_off.due(5000), [])
rep.configure(False, 400, 30)
check("repeat configure disable clears", rep.due(5000), [])

# --- MouseLayer ---
m = bridge.MouseLayer(True, ecodes.KEY_SCROLLLOCK, 12)
check("mouse inactive unmapped passthrough", m.feed(ecodes.KEY_X, 1), [(EV_KEY, ecodes.KEY_X, 1)])
check("mouse inactive movement passthrough", m.feed(W, 1), [(EV_KEY, W, 1)])
m.feed(W, 0)
check("mouse hold down swallowed", m.feed(ecodes.KEY_SCROLLLOCK, 1), [])
check_true("mouse active after hold", m.active)
check("mouse W down swallowed while active", m.feed(W, 1), [])
check("mouse hold W -> tick REL_Y negative", m.tick(), [(EV_REL, ecodes.REL_Y, -12)])
m.feed(W, 0)
check("mouse tick empty after W up", m.tick(), [])
check("mouse SPACE click down -> BTN_LEFT", m.feed(ecodes.KEY_SPACE, 1), [(EV_KEY, ecodes.BTN_LEFT, 1)])
check("mouse SPACE click up -> BTN_LEFT up", m.feed(ecodes.KEY_SPACE, 0), [(EV_KEY, ecodes.BTN_LEFT, 0)])
check("mouse unmapped passthrough while active", m.feed(ecodes.KEY_X, 1), [(EV_KEY, ecodes.KEY_X, 1)])
m.feed(ecodes.KEY_X, 0)
check("mouse hold up swallowed", m.feed(ecodes.KEY_SCROLLLOCK, 0), [])
check_true("mouse inactive after hold up", not m.active)
# reset releases a held click
m2 = bridge.MouseLayer(True, ecodes.KEY_SCROLLLOCK, 12)
m2.feed(ecodes.KEY_SCROLLLOCK, 1)
m2.feed(ecodes.KEY_SPACE, 1)
check("mouse reset releases held click", m2.reset(), [(EV_KEY, ecodes.BTN_LEFT, 0)])
check_true("mouse reset deactivates", not m2.active)
# disabled: pure passthrough
md = bridge.MouseLayer(False, ecodes.KEY_SCROLLLOCK, 12)
check("mouse disabled passthrough", md.feed(ecodes.KEY_SCROLLLOCK, 1), [(EV_KEY, ecodes.KEY_SCROLLLOCK, 1)])

# --- SwapMap ---
sw = bridge.SwapMap("caps-ctrl")
check("swap caps->ctrl", sw.apply(ecodes.KEY_CAPSLOCK), ecodes.KEY_LEFTCTRL)
check("swap ctrl->caps (bidirectional)", sw.apply(ecodes.KEY_LEFTCTRL), ecodes.KEY_CAPSLOCK)
check("swap unmapped unchanged", sw.apply(A), A)
check("swap none identity", bridge.SwapMap("none").apply(ecodes.KEY_CAPSLOCK), ecodes.KEY_CAPSLOCK)
check("swap alt-win win->alt", bridge.SwapMap("alt-win").apply(ecodes.KEY_LEFTMETA), ecodes.KEY_LEFTALT)
check("swap alt-win alt->win", bridge.SwapMap("alt-win").apply(ecodes.KEY_LEFTALT), ecodes.KEY_LEFTMETA)

# --- validate_config ---
v = bridge.validate_config({"repeat": {"enabled": True, "delayMs": 99999, "rateHz": 0},
                            "socd": {"mode": "bogus"}, "knob": {"mode": "bogus2"},
                            "mouse": {"speed": 999}, "swaps": {"preset": "bogus"}})
check("validate delayMs clamped to 2000", v["repeat"]["delayMs"], 2000)
check("validate rateHz clamped to 1", v["repeat"]["rateHz"], 1)
check("validate bad socd mode -> default last", v["socd"]["mode"], "last")
check("validate bad knob mode -> default volume", v["knob"]["mode"], "volume")
check("validate mouse speed clamped to 40", v["mouse"]["speed"], 40)
check("validate bad swap preset -> none", v["swaps"]["preset"], "none")
check_true("validate returns full shape", all(
    k in v for k in ("socd", "knob", "repeat", "mouse", "swaps")))
old = bridge.validate_config({"socd": {"enabled": True, "pairs": "W,S"}})
check("validate keeps good pairs", old["socd"]["pairs"], "W,S")
v2 = bridge.validate_config({"socd": {"pairs": "BADKEY,ZZZNOPE"}}, old_cfg=old)
check("validate bad pairs keeps old pairs", v2["socd"]["pairs"], "W,S")
v3 = bridge.validate_config({"repeat": {"delayMs": 5}})
check("validate delayMs clamped to 100", v3["repeat"]["delayMs"], 100)

# --- config persistence round-trip (temp file only) ---
with tempfile.TemporaryDirectory() as td:
    p = Path(td) / "ronin-bridge" / "config.json"
    bridge.save_config(v, p)
    loaded = bridge.load_config(p)
    check("config save/load round-trip delayMs", loaded["repeat"]["delayMs"], 2000)
    check("config file is valid JSON", json.loads(p.read_text())["mouse"]["speed"], 40)

kp = bridge.KnobMapper("scroll", press="prtsc")
check("knob press prtsc emits SYSRQ down/up", kp.feed(ecodes.KEY_MUTE, 1, 0),
      [(ecodes.EV_KEY, ecodes.KEY_SYSRQ, 1), (ecodes.EV_KEY, ecodes.KEY_SYSRQ, 0)])
check("validate knob press prtsc kept", bridge.validate_config({"knob": {"press": "prtsc"}})["knob"]["press"], "prtsc")
check_true("validate drops legacy audio section", "audio" not in bridge.validate_config({"audio": {"enabled": True}}))
check("build_knob_mapper prtsc", bridge.build_knob_mapper({"knob": {"mode": "volume", "press": "prtsc"}})._press_action(),
      [(ecodes.EV_KEY, ecodes.KEY_SYSRQ, 1), (ecodes.EV_KEY, ecodes.KEY_SYSRQ, 0)])

print(f"\n{total[0] - len(fails)} passed, {len(fails)} failed")
sys.exit(1 if fails else 0)
