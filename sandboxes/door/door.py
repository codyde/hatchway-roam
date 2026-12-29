# The door into a sandbox: one TCP port, where a caller who knows the secret gets one pi-env daemon on its stream.
import hmac, os, socket, subprocess, sys, threading

HOME = os.path.dirname(os.path.abspath(__file__))
SECRET = open(os.path.join(HOME, "secret"), "rb").read().strip()

def line(conn, most=512):
    got = b""
    while not got.endswith(b"\n"):
        one = conn.recv(1)
        if not one or len(got) >= most: return None
        got += one
    return got[:-1]

def serve(conn):
    try:
        conn.settimeout(10)
        head = line(conn)
        parts = (head or b"").split(b" ")
        if len(parts) != 3 or not hmac.compare_digest(parts[0], SECRET): return
        conn.settimeout(None)
        conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        if parts[1] == b"put":
            left, path = int(parts[2]), os.path.join(HOME, "pi-env")
            with open(path + ".new", "wb") as out:
                while left > 0:
                    data = conn.recv(min(left, 1 << 16))
                    if not data: return
                    out.write(data); left -= len(data)
            os.chmod(path + ".new", 0o700); os.replace(path + ".new", path)
            conn.sendall(b"ok\n"); return
        if parts[1] != b"serve": return
        env = dict(os.environ)
        child = subprocess.Popen([os.path.join(HOME, "pi-env"), "serve", "--token", parts[2].decode()],
            stdin=conn.fileno(), stdout=conn.fileno(), stderr=subprocess.DEVNULL, cwd=os.path.expanduser("~"), env=env, start_new_session=True)
        child.wait()
    except Exception as error:
        print("door:", error, file=sys.stderr, flush=True)
    finally:
        try: conn.shutdown(socket.SHUT_RDWR)
        except OSError: pass
        conn.close()

door = socket.socket(); door.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
door.bind(("0.0.0.0", int(sys.argv[1]))); door.listen(32)
while True:
    conn, _ = door.accept()
    threading.Thread(target=serve, args=(conn,), daemon=True).start()
