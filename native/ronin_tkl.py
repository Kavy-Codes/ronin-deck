#!/usr/bin/env python3
"""
Native Linux client for the RDR EvoFox Ronin TKL (VID 320f, PID 5055).

Reverse-engineered from the official ODM WebHID driver served at
https://evofox.rdmctmzt.com/ (Next.js bundle, module 28849 = class `l`,
the class the driver's factory selects for vendorId 12815 / 0x320F).

Wire format (hidraw, interface with usagePage FF1C / usage 0092):
  write: 64 bytes = [0x04 report-id] + 63 data bytes, zero padded
         data = [reportByte, a0, a1, ...]   (reportByte is the first
         argument of the JS sendDeviceData(reportByte, args) call)
  read : 64-byte report, first byte (report id 4) stripped ->
         JS response array: [0]=data[0], [1]=data[1], ...
  payload in responses starts at JS index 7 for class-l commands.

Commands (data after reportByte):
  startComm        [1, 0,1,0]        stopComm  [2, 0,2,0]
  getDeviceBaseInfo[0, 0,3,34]       expect resp[0]==0 and resp[3]==3
  getFuncInfo      [0, 0,5,34]       expect resp[0]==0, resp[2]==5, resp[6]!=255
  setFuncInfo      [0, 0,6,56,0,0,0, ...56-byte payload]  (between start/stop)
  getKeyMatrix     [p, 7,len,lo,hi,0]  (default keys, profile p)
  getUserKeyMatrix [p, 8,len,lo,hi,0]  (user keys)
  setKeyMatrix     [0, 9,len,lo,hi,p, ...56-byte chunk]   (between start/stop)
  getKeyColors     prime [0,0,10,56], then [0,0,10,len,lo,hi,0], 384 bytes
  setKeyColors     [0, 0,11,56,lo,hi,0, ...55 bytes, sum&0xff] (start/stop)
  getLightMatrix   [0, 0,27,len,lo,hi,0], 128 bytes
  restoreFactory   [0, 0,13,0,0] (between start/stop)
  setMacroDataV2   [0, 0,21,len,lo,hi,checksum, ...56] (documented, not exposed)

FuncInfo payload (56 bytes, index: JS field):
  1 lightMode 2 lightBrightness 3 lightSpeed 4 lightDirection 5 mixColor
  6 lightR 7 lightG 8 lightB 10 customBaseR 11 customBaseG 12 customBaseB
  18 lightGroup 19 keyWasd 20 sixKeyNoConflict 21 lockWin
  22 reportRate 23 hitRate 24 hitDelay 32..34 lightColor (LE 24-bit, see RE notes)

Only stdlib. Needs read/write access to the hidraw node, e.g. via the
accompanying udev rule (TAG+="uaccess") or a one-off `chmod 666`.
"""
import argparse, json, os, select, sys, time
from pathlib import Path

VID, PID = "320f", "5055"
REPORT_ID = 4
PKT = 64

# Firmware-measured effect ids (akashrchandran/ronin-config, live board fw 1.00).
# NOTE: vendor layout JSON 320f_5055_2.json labels 20=Custom/21=Off - wrong for
# this firmware: 19=Custom (per-key RGB), 20=Off (verified dark). 29/30 exist
# in firmware but are absent from the vendor layout file.
MODES = {1:"Corrugated",2:"Cloud",3:"Serpentine",4:"Spectrum",5:"Breath",
         6:"Normal",7:"Reaction",8:"Ripples",9:"Traverse",10:"Stars",
         11:"Flowers",12:"Roll",13:"Wave",14:"Cartoon",15:"Rain",16:"Scan",
         17:"Surmount",18:"Speed",19:"Custom",20:"Off",
         29:"Audio wave",30:"Shadow"}

def find_hidraw():
    """Find hidraw node whose descriptor has usagePage FF1C usage 0092."""
    cands = []
    for dev in sorted(Path("/sys/class/hidraw").glob("hidraw*")):
        node = Path("/dev") / dev.name
        try:
            uevent = (dev / "device" / "uevent").read_text()
            desc = (dev / "device" / "report_descriptor").read_bytes()
        except OSError:
            continue
        name = ""
        for line in uevent.splitlines():
            if line.startswith("HID_NAME="): name = line[9:]
        if b"\x06\x1c\xff\x09\x92" in desc:  # config collection only (hidraw on iface 1)
            cands.append((node, name, uevent.strip().replace("\n", " ")))
    return cands

class Ronin:
    def __init__(self, node):
        self.node = str(node)
        try:
            self.fd = os.open(self.node, os.O_RDWR | os.O_NONBLOCK)
        except PermissionError:
            sys.exit(f"error: permission denied opening {self.node}.\n"
                     "Install the udev rule (99-ronin-tkl.rules) and re-plug,\n"
                     "or run once: sudo chmod 666 " + self.node)
        except OSError as e:
            sys.exit(f"error: cannot open {self.node}: {e}")
    def close(self):
        os.close(self.fd)
    def _drain(self):
        end = time.time() + 0.05
        while time.time() < end:
            r, _, _ = select.select([self.fd], [], [], 0.01)
            if not r: break
            try: os.read(self.fd, PKT)
            except OSError: break
    def transact(self, report_byte, args, timeout=1.0):
        """Mirror JS webhid_write_command: write, then read one response (1s race)."""
        data = bytes([report_byte, *args])
        pkt = (bytes([REPORT_ID]) + data).ljust(PKT, b"\x00")[:PKT]
        self._drain()
        os.write(self.fd, pkt)
        buf = b""
        end = time.time() + timeout
        while time.time() < end:
            r, _, _ = select.select([self.fd], [], [], max(0.0, end - time.time()))
            if not r: break
            chunk = os.read(self.fd, PKT)
            if not chunk: continue
            if chunk[0] == REPORT_ID:   # skip keyboard/mouse reports on same node
                buf = chunk
                break
        return list(buf[1:]) if buf else []   # JS array: report id stripped
    # --- commands, byte-for-byte as in driver class `l` ---
    def start_comm(self): self.transact(1, [0, 1, 0])
    def stop_comm(self):  self.transact(2, [0, 2, 0])
    def get_base_info(self):
        # Vendor JS validates r[3]==3 (that's the LEN echo) and always fails;
        # correct checks: r[2]==cmd echo, r[6]==0 ACK, magic AA55 at r[7:9].
        for _ in range(2):
            r = self.transact(0, [0, 3, 34])
            if len(r) > 8 and r[2] == 3 and r[6] == 0 and r[7] == 0xAA and r[8] == 0x55:
                return r
            time.sleep(0.1)
        return []
    def get_func_info_raw(self, profile=0):
        off = profile * 0x40
        for args in ([0, 5, 56, off & 255, off >> 8, 0], [0, 5, 34]):
            r = self.transact(0, args)
            if len(r) > 6 and r[2] == 5 and r[6] == 0:
                return r
            time.sleep(0.1)
        return []
    def set_func_info_raw(self, payload56, profile=0):
        assert len(payload56) == 56
        off = profile * 0x40
        self.start_comm()
        self.transact(0, [0, 6, 56, off & 255, off >> 8, 0, *payload56])
        self.stop_comm()
    def _read_chunks(self, opcode_args_fn, total, first_args=None):
        if first_args: self.transact(0, first_args)
        out = []
        off = 0
        while off < total:
            n = min(total - off, 56)
            r = self.transact(0, opcode_args_fn(n, off))
            if len(r) < 7 and not r:
                r = self.transact(0, opcode_args_fn(n, off))  # JS retries once for keys
            out += r[7:7+n]
            off += n
        return out
    def get_key_matrix(self, profile=0, default=False):
        op = 7 if default else 8
        raw = self._read_chunks(lambda n, o: [profile, op, n, o & 255, o >> 8, 0], 384)
        return [[raw[i], raw[i+1], raw[i+2]] for i in range(0, 384, 3)]
    def set_key_matrix(self, triples, profile=0):
        flat = [b for t in triples for b in t][:384]
        flat += [0] * (384 - len(flat))
        self.start_comm()
        for off in range(0, 384, 56):
            chunk = flat[off:off+56]
            self.transact(0, [0, 9, len(chunk), off & 255, off >> 8, profile, *chunk])
        self.stop_comm()
    def get_key_colors(self):
        # No priming read: vendor app's throwaway [0,10,56] advances the
        # firmware read pointer and shifts the whole table (akash measured).
        raw = self._read_chunks(lambda n, o: [0, 10, n, o & 255, o >> 8, 0], 384)
        return ["%02x%02x%02x" % (raw[i], raw[i+1], raw[i+2]) for i in range(0, 384, 3)]
    def set_key_colors(self, hexlist):
        flat = []
        for h in hexlist:
            h = h.lstrip("#")
            flat += [int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)]
        # akash measured: vendor frame (55-byte stride + trailing checksum,
        # LEN=56) misaligns - firmware copies LEN bytes verbatim. Correct:
        # 56-byte chunks, LEN=chunk len, incrementing offset, no checksum.
        self.start_comm()
        for off in range(0, len(flat), 56):
            chunk = flat[off:off+56]
            self.transact(0, [0, 11, len(chunk), off & 255, off >> 8, 0, *chunk])
        self.stop_comm()
    def get_light_matrix(self):
        return self._read_chunks(lambda n, o: [0, 27, n, o & 255, o >> 8, 0], 128)
    def restore_factory(self):
        self.start_comm(); self.transact(0, [0, 13, 0, 0]); self.stop_comm()

def parse_func(r):
    if len(r) < 42: return {}
    e = r[7:]  # JS slice(7)
    return {
        "lightMode": e[1], "lightModeName": MODES.get(e[1], "?"),
        "lightBrightness(raw 0-4)": e[2], "hwSpeed(stored)": e[3],
        "lightSpeed(ui=4-stored)": max(0, 4 - e[3]), "lightDirection": e[4],
        "mixColor": e[5], "lightR": e[6], "lightG": e[7], "lightB": e[8],
        "customBaseColorR": e[10], "customBaseColorG": e[11], "customBaseColorB": e[12],
        "lightGroup": e[18], "keyWasd": e[19], "sixKeyNoConflict": e[20],
        "lockWin": e[21], "reportRate": e[22], "hitRate": e[23], "hitDelay": e[24],
        "lightColorBytes_LE": [e[32], e[33], e[34]],
    }

def open_kb(explicit=None):
    if explicit: return Ronin(explicit)
    c = find_hidraw()
    if not c: sys.exit("error: Ronin TKL hidraw node not found (is it plugged in, wired mode?)")
    if len(c) > 1: print("candidates:", c, file=sys.stderr)
    return Ronin(c[0][0])

def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    ap.add_argument("--device", help="explicit /dev/hidrawN (default: autodetect)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("discover")
    sub.add_parser("info")
    p = sub.add_parser("func"); p.add_argument("--profile", type=int, default=0, choices=[0,1,2])
    p = sub.add_parser("set-light"); p.add_argument("--profile", type=int, default=0, choices=[0,1,2])
    p.add_argument("--mode", help="1-18,20=Custom,21=Off, or a mode name")
    p.add_argument("--brightness", type=int)
    p.add_argument("--speed", type=int)
    p.add_argument("--direction", type=int, help="raw byte (e.g. 255); vendor UI has 8 direction values")
    p.add_argument("--color", help="RRGGBB for lightR/G/B (and lightColor LE bytes)")
    p.add_argument("--mix-color", type=int, choices=[0, 1])
    p.add_argument("--off", action="store_true", help="set mode 21 (Off)")
    p = sub.add_parser("set-flags"); p.add_argument("--profile", type=int, default=0, choices=[0,1,2])
    p.add_argument("--lock-win", type=int, choices=[0, 1])
    p.add_argument("--wasd", type=int, choices=[0, 1])
    p.add_argument("--six-key", type=int, choices=[0, 1])
    p.add_argument("--report-rate", type=int)
    p = sub.add_parser("colors-get")
    p = sub.add_parser("colors-set")
    p.add_argument("--all", help="RRGGBB applied to all 128 keys")
    p.add_argument("--file", help="JSON list of 128 RRGGBB strings")
    p = sub.add_parser("keys-get"); p.add_argument("--profile", type=int, default=0)
    p.add_argument("--default", action="store_true"); p.add_argument("-o", required=True)
    p = sub.add_parser("keys-set"); p.add_argument("--profile", type=int, default=0)
    p.add_argument("file", help="JSON list of [type,code1,code2] triples (128)")
    sub.add_parser("restore-factory")
    a = ap.parse_args()

    if a.cmd == "discover":
        for node, name, ue in find_hidraw():
            print(node, name); print("  ", ue)
        return
    kb = open_kb(a.device)
    try:
        if a.cmd == "info":
            r = kb.get_base_info()
            print("baseInfo raw (JS array):", r)
            print("baseInfo hex:", bytes(r).hex() if r else "(no response)")
            f = parse_func(kb.get_func_info_raw())
            print("funcInfo:", json.dumps(f, indent=1) if f else "(no response)")
            if r and len(r) >= 34:
                pl = r[7:]
                print(f"baseInfo parsed: magic={pl[0]:02x}{pl[1]:02x} VID={pl[21]|pl[22]<<8:04x} "
                      f"PID={pl[23]|pl[24]<<8:04x} fw=0x{pl[25]|pl[26]<<8:04x} profile={pl[27]} "
                      f"kbdId={pl[29]} kbdType={pl[30]} protocol={pl[31]}")
        elif a.cmd == "func":
            f = parse_func(kb.get_func_info_raw(a.profile))
            print(json.dumps(f, indent=1) if f else "error: no valid response")
        elif a.cmd in ("set-light", "set-flags"):
            prof = getattr(a, "profile", 0)
            cur = kb.get_func_info_raw(prof)
            if len(cur) < 42: sys.exit("error: cannot read current funcInfo, refusing to write")
            t = bytearray(cur[7:7+56]); t += b"\x00" * (56 - len(t))
            if a.cmd == "set-light":
                if a.off: t[1] = 20   # firmware-measured Off (vendor JSON says 21)
                if a.mode is not None:
                    t[1] = int(a.mode) if str(a.mode).isdigit() else \
                        {v.lower(): k for k, v in MODES.items()}[str(a.mode).lower()]
                if a.brightness is not None:
                    if a.brightness > 4: print("warning: firmware brightness scale is 0-4", file=sys.stderr)
                    t[2] = a.brightness & 255
                if a.speed is not None: t[3] = (4 - max(0, min(4, a.speed))) & 255  # stored inverted
                if a.direction is not None: t[4] = a.direction
                if a.mix_color is not None: t[5] = a.mix_color
                if a.color:
                    h = a.color.lstrip("#"); R, G, B = int(h[0:2],16), int(h[2:4],16), int(h[4:6],16)
                    R, G, B = min(R, 0xF7), min(G, 0xF7), min(B, 0xF7)  # firmware clamp
                    t[6], t[7], t[8] = R, G, B
                    val = (R << 16) | (G << 8) | B   # JS eK(): LE bytes of the int
                    t[32], t[33], t[34] = val & 255, (val >> 8) & 255, (val >> 16) & 255
            else:
                if a.lock_win is not None: t[21] = a.lock_win
                if a.wasd is not None: t[19] = a.wasd
                if a.six_key is not None: t[20] = a.six_key
                if a.report_rate is not None: t[22] = a.report_rate & 255
            t[0] = prof
            kb.set_func_info_raw(bytes(t), prof)
            print("written. new funcInfo:")
            print(json.dumps(parse_func(kb.get_func_info_raw(prof)), indent=1))
        elif a.cmd == "colors-get":
            print(json.dumps(kb.get_key_colors()))
        elif a.cmd == "colors-set":
            cols = json.load(open(a.file)) if a.file else [a.all] * 128
            kb.set_key_colors(cols); print(f"set {len(cols)} key colors")
            cur = kb.get_func_info_raw()
            if len(cur) >= 42:
                t = bytearray(cur[7:63]); t += b"\x00" * (56 - len(t)); t[1] = 19
                kb.set_func_info_raw(bytes(t)); print("switched to Custom (mode 19) so per-key colours show")
        elif a.cmd == "keys-get":
            json.dump(kb.get_key_matrix(a.profile, a.default), open(a.o, "w"))
            print("wrote", a.o)
        elif a.cmd == "keys-set":
            triples = json.load(open(a.file))
            kb.set_key_matrix(triples, a.profile)
            print(f"wrote {len(triples)} key triples (profile {a.profile})")
        elif a.cmd == "restore-factory":
            kb.restore_factory(); print("restore-factory sent")
    finally:
        kb.close()

if __name__ == "__main__":
    main()
