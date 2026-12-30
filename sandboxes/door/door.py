# The door into a sandbox: one TCP port where a caller who knows a secret gets one pi-env daemon on its stream, or
# uploads the helper. Python 3.8+ standard library only.
#
# Protocol (one line, then bytes):
#   <secret> serve <token>   one `pi-env serve --token <token>` on the stream
#   <secret> port <n>        "ok", then the bytes of localhost:<n> in the sandbox; "no" when nothing listens there
#   <secret> share <n>       also answer on the sandbox's network address for a server on localhost:<n>; unshare ends it
#   <secret> put <bytes>     replace the helper with the next <bytes> bytes, kept by sha256
#   <secret> check           "door <version>"; `--check` exits 0 only for this version
#   <secret> retire          stop accepting; live connections keep running until they end

import errno
import fcntl
import hashlib
import hmac
import os
import signal
import socket
import stat
import subprocess
import sys
import threading
import time

VERSION = 2
DEFAULT_PORT = 47600
HOME = os.path.dirname(os.path.abspath(__file__))
SECRETS = os.path.join(HOME, "secrets")
HELPERS = os.path.join(HOME, "helpers")
HELPER_POINTER = os.path.join(HOME, "helper")
SHARES = os.path.join(HOME, "shares")
LOG = os.path.join(HOME, "door.log")
PIDFILE = os.path.join(HOME, "door.pid")
LOCKFILE = os.path.join(HOME, "door.lock")

MAX_SECRETS = 16
FIRST_LINE_SECONDS = float(os.environ.get("HATCHWAY_DOOR_FIRST_LINE_SECS", "10"))
FIRST_LINE_BYTES = 256
MAX_PENDING = 32
MAX_PUT_BYTES = 64 * 1024 * 1024
LOG_MAX_BYTES = 64 * 1024
KEEPALIVE_IDLE = 30
KEEPALIVE_INTERVAL = 10
KEEPALIVE_COUNT = 3
KILL_GRACE = 5.0
TERM_GRACE = 2.0
BIND = os.environ.get("HATCHWAY_DOOR_BIND", "0.0.0.0")

_log_lock = threading.RLock()
_log_last = [0.0]
_pending_lock = threading.Lock()
_pending = [0]
_listener = [None]
_retiring = threading.Event()
_shares_lock = threading.Lock()
_shares_changed = threading.Event()
_bridges = {}


def log(message):
    try:
        line = "%s %s\n" % (time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), str(message).replace("\n", " ")[:240])
        with _log_lock:
            try:
                if os.path.exists(LOG) and os.path.getsize(LOG) + len(line) > LOG_MAX_BYTES:
                    os.replace(LOG, LOG + ".1")
            except OSError:
                pass
            fd = os.open(LOG, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            try:
                os.write(fd, line.encode("utf-8", "replace"))
            finally:
                os.close(fd)
    except Exception:
        pass


def log_limited(message):
    now = time.time()
    with _log_lock:
        if now - _log_last[0] < 1.0:
            return
        _log_last[0] = now
    log(message)


def load_secrets():
    """Read the secrets folder at each connection; keep the newest MAX_SECRETS files."""
    try:
        names = [name for name in os.listdir(SECRETS) if not name.startswith(".")]
    except OSError:
        return []
    entries = []
    for name in names:
        path = os.path.join(SECRETS, name)
        try:
            info = os.lstat(path)
            if not stat.S_ISREG(info.st_mode):
                continue
            entries.append((info.st_mtime_ns, name, path))
        except OSError:
            continue
    entries.sort(reverse=True)
    for _mtime, _name, path in entries[MAX_SECRETS:]:
        try:
            os.unlink(path)
        except OSError:
            pass
    secrets = []
    for _mtime, _name, path in entries[:MAX_SECRETS]:
        try:
            with open(path, "rb") as handle:
                data = handle.read(256).strip()
            if data:
                secrets.append(data)
        except OSError:
            continue
    return secrets


def authorized(token, secrets):
    ok = 0
    for secret in secrets:
        ok |= 1 if hmac.compare_digest(token, secret) else 0
    return ok == 1


def helper_path():
    try:
        with open(HELPER_POINTER, "r") as handle:
            relative = handle.read(300).strip()
        if relative and not os.path.isabs(relative):
            path = os.path.join(HOME, relative)
            if os.path.isfile(path) and os.access(path, os.X_OK):
                return path
    except OSError:
        pass
    candidates = []
    try:
        for name in os.listdir(HELPERS):
            path = os.path.join(HELPERS, name, "pi-env")
            try:
                info = os.stat(path)
                if stat.S_ISREG(info.st_mode) and os.access(path, os.X_OK):
                    candidates.append((info.st_mtime_ns, path))
            except OSError:
                pass
    except OSError:
        pass
    candidates.sort(reverse=True)
    if candidates:
        return candidates[0][1]
    legacy = os.path.join(HOME, "pi-env")
    if os.path.isfile(legacy) and os.access(legacy, os.X_OK):
        return legacy
    return None


def read_first_line(conn):
    deadline = time.monotonic() + FIRST_LINE_SECONDS
    data = bytearray()
    while True:
        left = deadline - time.monotonic()
        if left <= 0:
            return None
        try:
            conn.settimeout(left)
            one = conn.recv(1)
        except (socket.timeout, OSError):
            return None
        if not one:
            return None
        if one == b"\n":
            return bytes(data)
        data.extend(one)
        if len(data) > FIRST_LINE_BYTES:
            return None


def set_keepalive(conn):
    try:
        conn.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
    except OSError:
        return
    for name, value in (
        ("TCP_KEEPIDLE", KEEPALIVE_IDLE),
        ("TCP_KEEPALIVE", KEEPALIVE_IDLE),
        ("TCP_KEEPINTVL", KEEPALIVE_INTERVAL),
        ("TCP_KEEPCNT", KEEPALIVE_COUNT),
    ):
        option = getattr(socket, name, None)
        if option is None:
            continue
        try:
            conn.setsockopt(socket.IPPROTO_TCP, option, value)
        except OSError:
            pass


def enter_pending():
    with _pending_lock:
        if _pending[0] >= MAX_PENDING:
            return False
        _pending[0] += 1
        return True


def leave_pending():
    with _pending_lock:
        if _pending[0] > 0:
            _pending[0] -= 1


def valid_token(token):
    if not token or len(token) > 128:
        return False
    for byte in token:
        if byte not in b"0123456789abcdefABCDEF":
            return False
    return True


def put_helper(conn, count_text):
    try:
        left = int(count_text)
    except ValueError:
        return
    if left <= 0 or left > MAX_PUT_BYTES:
        return
    temp = os.path.join(HOME, "put.%d.%d" % (os.getpid(), threading.get_ident()))
    digest = hashlib.sha256()
    try:
        os.makedirs(HELPERS, mode=0o700, exist_ok=True)
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o700)
        with os.fdopen(fd, "wb") as out:
            while left > 0:
                data = conn.recv(min(left, 1 << 16))
                if not data:
                    return
                digest.update(data)
                out.write(data)
                left -= len(data)
            out.flush()
            os.fsync(out.fileno())
        name = digest.hexdigest()
        folder = os.path.join(HELPERS, name)
        os.makedirs(folder, mode=0o700, exist_ok=True)
        path = os.path.join(folder, "pi-env")
        os.replace(temp, path)
        temp = None
        os.chmod(path, 0o700)
        pointer_temp = os.path.join(HOME, "helper.new.%d" % threading.get_ident())
        pfd = os.open(pointer_temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(pfd, "w") as out:
            out.write("helpers/%s/pi-env\n" % name)
            out.flush()
            os.fsync(out.fileno())
        os.replace(pointer_temp, HELPER_POINTER)
        try:
            conn.sendall(b"ok\n")
        except OSError:
            pass
    except Exception as error:
        log_limited("put failed: %s" % (str(error)[:120],))
    finally:
        if temp is not None:
            try:
                os.unlink(temp)
            except OSError:
                pass


def terminate_group(pgid, sig):
    try:
        os.killpg(pgid, sig)
    except OSError:
        try:
            os.kill(pgid, sig)
        except OSError:
            pass


def serve_helper(conn, token):
    helper = helper_path()
    if helper is None:
        log_limited("no helper")
        return
    try:
        child = subprocess.Popen(
            [helper, "serve", "--token", token],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            cwd=os.path.expanduser("~"),
            close_fds=True,
            start_new_session=True,
            # Vite refuses hosts it doesn't know; a public link's is the hub's.
            env={"__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS": ".hatchway.run", **os.environ},
        )
    except Exception as error:
        log_limited("helper didn't start: %s" % (str(error)[:120],))
        return
    pgid = child.pid
    done_in = threading.Event()
    done_out = threading.Event()
    wake = threading.Event()

    def to_child():
        try:
            while True:
                data = conn.recv(65536)
                if not data:
                    break
                child.stdin.write(data)
                child.stdin.flush()
        except Exception:
            pass
        finally:
            try:
                child.stdin.close()
            except Exception:
                pass
            done_in.set()
            wake.set()

    def to_client():
        try:
            fd = child.stdout.fileno()
            while True:
                data = os.read(fd, 65536)
                if not data:
                    break
                conn.sendall(data)
        except Exception:
            pass
        finally:
            try:
                conn.shutdown(socket.SHUT_WR)
            except OSError:
                pass
            done_out.set()
            wake.set()
            try:
                child.stdout.close()
            except Exception:
                pass

    tin = threading.Thread(target=to_child)
    tout = threading.Thread(target=to_client)
    tin.daemon = True
    tout.daemon = True
    tin.start()
    tout.start()
    try:
        while not done_in.is_set() and not done_out.is_set():
            wake.wait(0.2)
            wake.clear()
        if done_in.is_set() and not done_out.is_set():
            # The caller stopped sending (half close, or gone). The daemon exits on stdin EOF.
            if not done_out.wait(KILL_GRACE):
                terminate_group(pgid, signal.SIGTERM)
                if not done_out.wait(TERM_GRACE):
                    terminate_group(pgid, signal.SIGKILL)
                    done_out.wait(1.0)
        else:
            # The helper ended. Give the caller a moment to close, then close our read side.
            if not done_in.is_set():
                done_in.wait(TERM_GRACE)
            if not done_in.is_set():
                try:
                    conn.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                done_in.wait(1.0)
        if child.poll() is None:
            terminate_group(pgid, signal.SIGTERM)
            try:
                child.wait(timeout=TERM_GRACE)
            except subprocess.TimeoutExpired:
                terminate_group(pgid, signal.SIGKILL)
                try:
                    child.wait(timeout=1.0)
                except subprocess.TimeoutExpired:
                    pass
        # Clean anything left in the helper's own process group; kept terminals live in sessions of their own.
        terminate_group(pgid, signal.SIGKILL)
    finally:
        if child.poll() is None:
            terminate_group(pgid, signal.SIGKILL)
        try:
            child.wait(timeout=1.0)
        except Exception:
            pass
        try:
            child.stdin.close()
        except Exception:
            pass
        try:
            child.stdout.close()
        except Exception:
            pass


def connect_local(port):
    for host in ("127.0.0.1", "::1"):
        try:
            return socket.create_connection((host, port), timeout=5.0)
        except OSError:
            continue
    return None


def splice_port(conn, port_text):
    """A preview's bytes: a dev server often listens on localhost only, which the hub's own tunnel can't reach."""
    try:
        port = int(port_text)
    except ValueError:
        return
    if port < 1 or port > 65535:
        return
    app = connect_local(port)
    if app is None:
        try:
            conn.sendall(b"no\n")
        except OSError:
            pass
        return
    set_keepalive(conn)
    try:
        conn.sendall(b"ok\n")
    except OSError:
        app.close()
        return
    splice(conn, app)


def splice(conn, app):
    """Carries bytes between two sockets until the app's side ends, then ends both."""
    try:
        app.settimeout(None)
        app.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)

        def copy(source, target):
            try:
                while True:
                    data = source.recv(65536)
                    if not data:
                        break
                    target.sendall(data)
            except OSError:
                pass
            try:
                target.shutdown(socket.SHUT_WR)
            except OSError:
                pass

        up = threading.Thread(target=copy, args=(conn, app), daemon=True)
        up.start()
        copy(app, conn)
        # The app is done: nothing it would answer is coming, so the caller's half ends too.
        try:
            conn.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        up.join(5.0)
    except OSError:
        pass
    finally:
        app.close()


# Shares: the hub's public links dial the sandbox's network address, where a server on localhost doesn't answer. For a
# shared port the door listens there itself and carries to localhost, but only while the app listens on localhost alone:
# an app that stops, or listens everywhere, gets the port to itself again.


def load_shares():
    try:
        with open(SHARES, encoding="ascii") as file:
            return {int(line) for line in file.read().split() if line.isdigit()}
    except (OSError, ValueError):
        return set()


def set_share(port_text, on):
    try:
        port = int(port_text)
    except ValueError:
        return False
    if port < 1 or port > 65535:
        return False
    with _shares_lock:
        shares = load_shares()
        if on:
            shares.add(port)
        else:
            shares.discard(port)
        partial = SHARES + ".new"
        with open(partial, "w", encoding="ascii") as file:
            file.write("".join("%d\n" % one for one in sorted(shares)))
        os.replace(partial, SHARES)
    _shares_changed.set()
    return True


def loopback_only():
    """The ports with a listener on localhost and none elsewhere, from Linux's own tables."""
    local, wide = set(), set()
    for name in ("tcp", "tcp6"):
        try:
            with open("/proc/net/" + name, encoding="ascii") as file:
                rows = file.read().splitlines()[1:]
        except OSError:
            continue
        for row in rows:
            cells = row.split()
            if len(cells) < 4 or cells[3] != "0A":
                continue
            address, port = cells[1].rsplit(":", 1)
            number = int(port, 16)
            if number in _bridges and address == _bridges[number][1]:
                continue
            on_loopback = address.endswith("7F") if name == "tcp" else address == "0" * 24 + "01000000"
            (local if on_loopback else wide).add(number)
    return local - wide


def network_address():
    """The sandbox's own address; no packet is sent to find it."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe_socket:
        probe_socket.connect(("192.0.2.1", 9))
        return probe_socket.getsockname()[0]


def open_bridge(port):
    address = network_address()
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((address, port))
        listener.listen(64)
    except OSError:
        listener.close()
        raise
    # As /proc/net/tcp writes it: the four bytes in the machine's order.
    _bridges[port] = (listener, "%08X" % int.from_bytes(socket.inet_aton(address), sys.byteorder))

    def carry(conn):
        try:
            app = connect_local(port)
            if app is not None:
                set_keepalive(conn)
                splice(conn, app)
        finally:
            conn.close()

    def accept():
        while True:
            try:
                conn, _ = listener.accept()
            except OSError:
                return
            threading.Thread(target=carry, args=(conn,), daemon=True).start()

    threading.Thread(target=accept, daemon=True).start()


def close_bridge(port):
    listener, _ = _bridges.pop(port)
    try:
        # Ends the waiting accept too, which holds the port otherwise.
        listener.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass
    listener.close()


def watch_shares():
    while not _retiring.is_set():
        try:
            shares = load_shares()
            wanted = shares & loopback_only() if shares else set()
            for port in list(_bridges):
                if port not in wanted:
                    close_bridge(port)
            for port in wanted:
                if port not in _bridges:
                    open_bridge(port)
        except Exception as error:
            log_limited("a share failed: %s" % (str(error)[:120],))
        _shares_changed.wait(1.0 if load_shares() else 30.0)
        _shares_changed.clear()
    for port in list(_bridges):
        close_bridge(port)


def handle_connection(conn):
    held = True
    try:
        try:
            conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass
        head = read_first_line(conn)
        if head is None:
            return
        parts = head.split(b" ")
        if len(parts) < 2:
            return
        secrets = load_secrets()
        if not authorized(parts[0], secrets):
            log_limited("refused a connection")
            return
        leave_pending()
        held = False
        conn.settimeout(None)
        op = parts[1]
        if op == b"check" and len(parts) == 2:
            try:
                conn.sendall(("door %d\n" % VERSION).encode("ascii"))
            except OSError:
                pass
            return
        if op == b"retire" and len(parts) == 2:
            try:
                conn.sendall(b"ok\n")
            except OSError:
                pass
            _retiring.set()
            _shares_changed.set()
            return
        if op == b"put" and len(parts) == 3:
            put_helper(conn, parts[2])
            return
        if op == b"port" and len(parts) == 3:
            splice_port(conn, parts[2])
            return
        if op in (b"share", b"unshare") and len(parts) == 3:
            conn.sendall(b"ok\n" if set_share(parts[2], op == b"share") else b"no\n")
            return
        if op == b"serve" and len(parts) == 3:
            token = parts[2]
            if not valid_token(token):
                return
            try:
                token_text = token.decode("ascii")
            except UnicodeDecodeError:
                return
            set_keepalive(conn)
            serve_helper(conn, token_text)
            return
    except Exception as error:
        log_limited("connection failed: %s" % (str(error)[:120],))
    finally:
        if held:
            leave_pending()
        try:
            conn.close()
        except OSError:
            pass


def probe(port):
    """Ask a listening door for its version; None when none answers with one."""
    secrets = load_secrets()
    if not secrets:
        return None
    try:
        conn = socket.create_connection(("127.0.0.1", port), timeout=1.0)
    except OSError:
        return None
    try:
        conn.settimeout(1.0)
        conn.sendall(secrets[0] + b" check\n")
        line = b""
        while not line.endswith(b"\n") and len(line) < 64:
            chunk = conn.recv(1)
            if not chunk:
                break
            line += chunk
        parts = line.strip().split(b" ")
        if len(parts) == 2 and parts[0] == b"door":
            try:
                return int(parts[1])
            except ValueError:
                return None
        return None
    except OSError:
        return None
    finally:
        try:
            conn.close()
        except OSError:
            pass


def request_retire(port):
    secrets = load_secrets()
    if not secrets:
        return False
    try:
        conn = socket.create_connection(("127.0.0.1", port), timeout=1.0)
    except OSError:
        return False
    try:
        conn.settimeout(1.0)
        conn.sendall(secrets[0] + b" retire\n")
        line = b""
        while not line.endswith(b"\n") and len(line) < 16:
            chunk = conn.recv(1)
            if not chunk:
                break
            line += chunk
        return line.strip() == b"ok"
    except OSError:
        return False
    finally:
        try:
            conn.close()
        except OSError:
            pass


def check(port):
    if probe(port) == VERSION:
        print("door %d" % VERSION)
        return 0
    return 1


def acquire_lock(timeout=5.0):
    fd = os.open(LOCKFILE, os.O_RDWR | os.O_CREAT, 0o600)
    deadline = time.monotonic() + timeout
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except OSError:
            if time.monotonic() >= deadline:
                os.close(fd)
                return None
            time.sleep(0.05)


def bind_listener(port, bind_addr, timeout=5.0):
    deadline = time.monotonic() + timeout
    while True:
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind((bind_addr, port))
            listener.listen(64)
            listener.settimeout(0.2)
            return listener
        except OSError as error:
            listener.close()
            if error.errno != errno.EADDRINUSE or time.monotonic() >= deadline:
                return None
            time.sleep(0.05)


def write_pid():
    path = PIDFILE + ".new"
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as out:
        out.write("%d\n" % os.getpid())
    os.replace(path, PIDFILE)


def remove_pid():
    try:
        with open(PIDFILE, "r") as handle:
            if handle.read().strip() != str(os.getpid()):
                return
        os.unlink(PIDFILE)
    except OSError:
        pass


def serve_loop(listener, port):
    _listener[0] = listener
    try:
        threading.Thread(target=watch_shares, daemon=True).start()
        while not _retiring.is_set():
            try:
                conn, _addr = listener.accept()
            except socket.timeout:
                continue
            except OSError:
                if _retiring.is_set():
                    break
                time.sleep(0.05)
                continue
            if not enter_pending():
                log_limited("too many unauthenticated connections")
                try:
                    conn.close()
                except OSError:
                    pass
                continue
            thread = threading.Thread(target=handle_connection, args=(conn,))
            thread.daemon = False
            thread.start()
    finally:
        try:
            listener.close()
        except OSError:
            pass
        _listener[0] = None
        remove_pid()


def start(port, daemonize):
    lock = acquire_lock()
    if lock is None:
        log_limited("another start holds the lock")
        return 1
    try:
        running = probe(port)
        if running == VERSION:
            return 0
        if running is not None and running > VERSION:
            return 0
        if running is not None and running < VERSION:
            request_retire(port)
        listener = bind_listener(port, BIND, 5.0)
        if listener is None:
            log_limited("port %d didn't come free" % port)
            return 1
        if not daemonize:
            os.close(lock)
            lock = None
            write_pid()
            serve_loop(listener, port)
            return 0
        read_end, write_end = os.pipe()
        pid = os.fork()
        if pid > 0:
            os.close(write_end)
            try:
                listener.close()
            except OSError:
                pass
            ready = b""
            try:
                ready = os.read(read_end, 1)
            except OSError:
                ready = b""
            finally:
                os.close(read_end)
            return 0 if ready == b"1" else 1
        os.close(read_end)
        try:
            os.setsid()
            os.umask(0o077)
            null = os.open(os.devnull, os.O_RDWR)
            os.dup2(null, 0)
            os.dup2(null, 1)
            os.dup2(null, 2)
            if null > 2:
                os.close(null)
            try:
                os.close(lock)
            except OSError:
                pass
            lock = None
            listener.settimeout(0.2)
            _listener[0] = listener
            write_pid()
            try:
                os.write(write_end, b"1")
            finally:
                os.close(write_end)
            serve_loop(listener, port)
        except Exception as error:
            log_limited("start failed: %s" % (str(error)[:120],))
            try:
                os.write(write_end, b"0")
            except OSError:
                pass
            os._exit(1)
        return 0
    finally:
        if lock is not None:
            try:
                os.close(lock)
            except OSError:
                pass


def parse_args(argv):
    mode = "start"
    port = DEFAULT_PORT
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg == "--check":
            mode = "check"
        elif arg == "--start":
            mode = "start"
        elif arg == "--foreground":
            mode = "foreground"
        elif arg == "--version":
            mode = "version"
        elif arg == "--port":
            index += 1
            if index >= len(argv):
                raise SystemExit("door: --port needs a number")
            port = int(argv[index])
        elif arg.isdigit():
            port = int(arg)
        else:
            raise SystemExit("door: unknown argument %s" % arg)
        index += 1
    return mode, port


def main(argv):
    os.umask(0o077)
    mode, port = parse_args(argv)
    if mode == "version":
        print(VERSION)
        return 0
    if mode == "check":
        return check(port)
    signal.signal(signal.SIGTERM, lambda _sig, _frame: _retiring.set())
    signal.signal(signal.SIGINT, lambda _sig, _frame: _retiring.set())
    return start(port, mode == "start")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
