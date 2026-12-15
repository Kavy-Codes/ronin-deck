"""SOCD cleaner logic tests (pure, no hardware)."""
import importlib.util, sys
from pathlib import Path

spec = importlib.util.spec_from_file_location("socd", Path(__file__).parent.parent / "native" / "socd.py")
socd = importlib.util.module_from_spec(spec); spec.loader.exec_module(socd)
from evdev import ecodes

A, D, W, S = ecodes.KEY_A, ecodes.KEY_D, ecodes.KEY_W, ecodes.KEY_S
c = socd.SocdCleaner([(A, D), (W, S)])

def seq(*steps):
    out = []
    for code, val in steps:
        out += c.feed(code, val)
    return out

fails = []
def check(name, got, want):
    if got == want:
        print("PASS", name)
    else:
        fails.append(name)
        print("FAIL", name, "got", got, "want", want)

check("press A -> A down", seq((A, 1)), [(A, 1)])
check("press D while A held -> A up, D down", seq((D, 1)), [(A, 0), (D, 1)])
check("repeat suppressed A (not emitted)", seq((A, 2)), [])
check("repeat passes D", seq((D, 2)), [(D, 2)])
check("release D -> D up, A handback down", seq((D, 0)), [(D, 0), (A, 1)])
check("release A -> A up", seq((A, 0)), [(A, 0)])
check("release unpressed A -> nothing", seq((A, 0)), [])
check("W independent pair", seq((W, 1), (S, 1), (S, 0), (W, 0)), [(W, 1), (W, 0), (S, 1), (S, 0), (W, 1), (W, 0)])
check("non-pair passthrough", seq((ecodes.KEY_E, 1), (ecodes.KEY_E, 0)), [(ecodes.KEY_E, 1), (ecodes.KEY_E, 0)])
# release_all strands nothing
c.feed(A, 1); c.feed(D, 1)
check("release_all emits only active D", c.release_all(), [(D, 0)])

# neutral (Snap Tap): conflict cancels both, release resumes other
cn = socd.SocdCleaner([(A, D)], mode="neutral")
check("neutral: A down", cn.feed(A, 1), [(A, 1)])
check("neutral: D down cancels A, D silent", cn.feed(D, 1), [(A, 0)])
check("neutral: D up resumes A", cn.feed(D, 0), [(A, 1)])
check("neutral: A up", cn.feed(A, 0), [(A, 0)])
cn.feed(A, 1); cn.feed(D, 1)
check("neutral: A up while both held resumes D", cn.feed(A, 0), [(D, 1)])
check("neutral: D up", cn.feed(D, 0), [(D, 0)])

# first: first input wins until released
cf = socd.SocdCleaner([(A, D)], mode="first")
check("first: A down", cf.feed(A, 1), [(A, 1)])
check("first: D down blocked", cf.feed(D, 1), [])
check("first: A up hands to held D", cf.feed(A, 0), [(A, 0), (D, 1)])
check("first: D up", cf.feed(D, 0), [(D, 0)])

# knob mapper (scroll/zoom/media/custom + dedupe window)
k = socd.KnobMapper("scroll")
check("knob scroll up tick", k.feed(ecodes.KEY_VOLUMEUP, 1, 0), [(ecodes.EV_REL, ecodes.REL_WHEEL, 1)])
check("knob scroll up 10ms dup dropped", k.feed(ecodes.KEY_VOLUMEUP, 1, 10), [])
check("knob scroll down after window", k.feed(ecodes.KEY_VOLUMEDOWN, 1, 100), [(ecodes.EV_REL, ecodes.REL_WHEEL, -1)])
check("knob scroll press=middle click", k.feed(ecodes.KEY_MUTE, 1, 200), [(ecodes.EV_KEY, ecodes.BTN_MIDDLE, 1), (ecodes.EV_KEY, ecodes.BTN_MIDDLE, 0)])
check("knob release edges ignored", k.feed(ecodes.KEY_VOLUMEUP, 0, 300), [])
check("knob zoom chord", socd.KnobMapper("zoom").feed(ecodes.KEY_VOLUMEUP, 1, 0),
      [(ecodes.EV_KEY, ecodes.KEY_LEFTCTRL, 1), (ecodes.EV_REL, ecodes.REL_WHEEL, 1), (ecodes.EV_KEY, ecodes.KEY_LEFTCTRL, 0)])
check("knob custom chord", socd.KnobMapper("custom", up_expr="CTRL+W").feed(ecodes.KEY_VOLUMEUP, 1, 0),
      [(ecodes.EV_KEY, ecodes.KEY_LEFTCTRL, 1), (ecodes.EV_KEY, ecodes.KEY_W, 1), (ecodes.EV_KEY, ecodes.KEY_W, 0), (ecodes.EV_KEY, ecodes.KEY_LEFTCTRL, 0)])
check("knob volume passthrough", socd.KnobMapper("volume").feed(ecodes.KEY_VOLUMEUP, 1, 0), [(ecodes.EV_KEY, ecodes.KEY_VOLUMEUP, 1)])

kv = socd.KnobMapper("volume", press="playpause")
check("knob volume ticks stay passthrough with custom press", kv.feed(ecodes.KEY_VOLUMEUP, 1, 0), [(ecodes.EV_KEY, ecodes.KEY_VOLUMEUP, 1)])
check("knob volume+playpause press", kv.feed(ecodes.KEY_MUTE, 1, 100), [(ecodes.EV_KEY, ecodes.KEY_PLAYPAUSE, 1), (ecodes.EV_KEY, ecodes.KEY_PLAYPAUSE, 0)])
check("knob volume custom-press release ignored", kv.feed(ecodes.KEY_MUTE, 0, 200), [])
print(f"\n{29 - len(fails)} passed, {len(fails)} failed")
sys.exit(1 if fails else 0)
