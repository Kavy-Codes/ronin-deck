#!/usr/bin/env python3
"""
System-audio bridge for Ronin Deck.

Captures the default PulseAudio/PipeWire MONITOR source (i.e. everything
the PC plays, system-wide) with parec, computes 24 EQ bucket levels, and
serves them over a tiny stdlib WebSocket on ws://127.0.0.1:8765.
The web app's "Sys Native" audio source consumes these levels.

Usage:
  python3 audio-bridge.py [--port 8765] [--source @DEFAULT_MONITOR@]
                          [--demo]   # synthetic levels, no audio device needed
Keep this running in a terminal while using Sys Native in the browser.
No third-party packages: stdlib socket server + numpy if available
(falls back to segment-RMS band levels without numpy).
"""
import argparse, base64, hashlib, json, math, socket, struct, subprocess, sys, threading, time

GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
BUCKETS = 24

def ws_accept(key: str) -> str:
    digest = hashlib.sha1((key + GUID).encode()).digest()
    return base64.b64encode(digest).decode()

def send_frame(conn, payload: bytes):
    header = bytearray([0x81])
    n = len(payload)
    if n < 126:
        header.append(n)
    elif n < 65536:
        header.append(126); header += struct.pack(">H", n)
    else:
        header.append(127); header += struct.pack(">Q", n)
    conn.sendall(bytes(header) + payload)

def handle_client(conn):
    try:
        req = b""
        while b"\r\n\r\n" not in req and len(req) < 16384:
            chunk = conn.recv(4096)
            if not chunk: return
            req += chunk
        head = req.decode("iso-8859-1", "ignore")
        key = next((l.split(":", 1)[1].strip() for l in head.splitlines() if l.lower().startswith("sec-websocket-key:")), "")
        if not key: return
        conn.sendall((
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\nConnection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {ws_accept(key)}\r\n\r\n"
        ).encode())
        print("[bridge] client connected", flush=True)
        with CLIENT_LOCK:
            CLIENTS.add(conn)
        try:
            while conn.recv(4096):
                pass  # hold open; browser sends no frames (close/ping only)
        except Exception:
            pass
        with CLIENT_LOCK:
            CLIENTS.discard(conn)
    except Exception as e:
        print("[bridge] handshake failed:", e, file=sys.stderr, flush=True)
    finally:
        try: conn.close()
        except Exception: pass

CLIENTS = set()
CLIENT_LOCK = threading.Lock()

def broadcast(msg: dict):
    data = json.dumps(msg).encode()
    dead = []
    with CLIENT_LOCK:
        targets = list(CLIENTS)
    for c in targets:
        try: send_frame(c, data)
        except Exception: dead.append(c)
    if dead:
        with CLIENT_LOCK:
            for c in dead: CLIENTS.discard(c)

def levels_from_pcm(chunk: bytes, rate=48000, channels=2):
    """24 bucket levels (0..1) from s16le PCM. numpy FFT if available."""
    try:
        import numpy as np
        x = np.frombuffer(chunk, dtype=np.int16).astype(np.float32) / 32768.0
        if channels == 2 and len(x) >= 2:
            x = x.reshape(-1, 2).mean(axis=1)
        if len(x) < 64: return [0.0] * BUCKETS
        win = np.hanning(len(x))
        mag = np.abs(np.fft.rfft(x * win))
        edges = np.unique(np.geomspace(1, len(mag), BUCKETS + 1).astype(int))
        out = []
        for i in range(BUCKETS):
            lo = edges[i] if i < len(edges) else len(mag) - 1
            hi = edges[i + 1] if i + 1 < len(edges) else len(mag)
            seg = mag[lo:hi]
            out.append(float(min(1.0, math.sqrt(float(seg.mean()) / (len(x) / 8 + 1e-9)) * 1.6)) if len(seg) else 0.0)
        return out
    except Exception:
        # stdlib fallback: segment RMS bands with rising emphasis
        import array
        a = array.array("h"); a.frombytes(chunk[:len(chunk) - (len(chunk) % 2)])
        mono = [a[i] / 32768.0 for i in range(0, len(a) - 1, 2)] or [a[i] / 32768.0 for i in range(0, len(a), 1)]
        n = max(1, len(mono) // BUCKETS)
        out = []
        for b in range(BUCKETS):
            seg = mono[b*n:(b+1)*n] or [0.0]
            rms = math.sqrt(sum(v*v for v in seg) / len(seg))
            out.append(min(1.0, rms * (1.2 + b * 0.05) * 3.0))
        return out

def capture_loop(source, demo):
    if demo:
        t0 = time.time()
        while True:
            t = time.time() - t0
            levels = [max(0.0, 0.55 + 0.45 * math.sin(t * 2.1 + i * 0.6) * math.sin(t * 0.7 + i * 0.23)) for i in range(BUCKETS)]
            broadcast({"levels": levels})
            time.sleep(0.04)
    cmd = ["parec", "--format=s16le", "--rate=48000", "--channels=2", source]
    print("[bridge] capturing:", " ".join(cmd), flush=True)
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    frame_bytes = 4096 * 2 * 2  # 4096 frames * stereo * s16
    try:
        while True:
            chunk = proc.stdout.read(frame_bytes)
            if not chunk: break
            broadcast({"levels": levels_from_pcm(chunk)})
    finally:
        proc.terminate()

def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--source", default="@DEFAULT_MONITOR@")
    ap.add_argument("--demo", action="store_true", help="synthetic levels (no audio device needed)")
    args = ap.parse_args()
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", args.port)); srv.listen(8)
    print(f"[bridge] listening ws://127.0.0.1:{args.port} (source={args.source}{' demo' if args.demo else ''})", flush=True)
    threading.Thread(target=capture_loop, args=(args.source, args.demo), daemon=True).start()
    try:
        while True:
            conn, _ = srv.accept()
            threading.Thread(target=handle_client, args=(conn,), daemon=True).start()
    except KeyboardInterrupt:
        print("\n[bridge] stopped")

if __name__ == "__main__":
    main()
