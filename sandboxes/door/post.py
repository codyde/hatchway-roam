#!/usr/bin/env python3
# The post box on a connected computer: one detached keeper per pi-env connection, with one `pi-env serve` behind it.
# Reached only by running it over the hub's machine exec:
#   post.py send <id> <offset> [<meta_b64>]   base64 stdin goes in at offset; <meta_b64> starts the connection
#   post.py take <id> <offset> <seconds>      base64 of the bytes from offset, waiting at most 25 s
#   post.py end <id>                          end the stream now (kept terminals stay)
#   post.py put <hash> <offset> <total>       base64 stdin is a chunk of the helper, atomic and verified once complete
#   post.py --version                         prints the protocol version
# Offsets make every send and take safe to repeat; the keeper buffers both ways with a cap and backpressure, ends 90 s
# after its last call, and kills its helper's process group but never kept terminals. Python 3.8+ standard library only.

import base64
import collections
import fcntl
import hashlib
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time

try:
    import resource
except ImportError:  # pragma: no cover - not on the two systems this runs on
    resource = None

VERSION = 1
DEFAULT_IDLE_SECONDS = 90.0
MAX_TAKE_WAIT = 25.0
KILL_GRACE = 3.0
TERM_GRACE = 2.0
IN_CAP = 2 * 1024 * 1024
OUT_CAP = 2 * 1024 * 1024
TAKE_MAX = 1024 * 1024
MAX_PUT_BYTES = 64 * 1024 * 1024
HEX = "0123456789abcdefABCDEF"


def home_dir():
    value = os.environ.get("HOME")
    if value:
        return value
    return os.path.expanduser("~")


def base_dir():
    return os.path.abspath(os.path.join(home_dir(), ".hatchway-roam"))


def conn_dir(cid):
    return os.path.join(base_dir(), "c", cid)


def helpers_dir():
    return os.path.join(base_dir(), "helpers")


def valid_id(value):
    return isinstance(value, str) and 4 <= len(value) <= 40 and all(c in HEX for c in value)


def valid_hash(value):
    return isinstance(value, str) and len(value) == 64 and all(c in HEX for c in value)


def emit(value):
    sys.stdout.write(json.dumps(value, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def die(message):
    emit({"ok": False, "error": message})
    sys.exit(1)


def parse_int(text):
    try:
        return int(text)
    except (TypeError, ValueError):
        raise RuntimeError("bad number")


def parse_float(text):
    try:
        return float(text)
    except (TypeError, ValueError):
        raise RuntimeError("bad number")


class Reader:
    def __init__(self, sock):
        self.sock = sock
        self.buf = bytearray()

    def read_line(self):
        while True:
            index = self.buf.find(b"\n")
            if index >= 0:
                line = bytes(self.buf[:index])
                del self.buf[:index + 1]
                return line
            try:
                chunk = self.sock.recv(65536)
            except OSError:
                return None
            if not chunk:
                return None
            self.buf.extend(chunk)

    def read_exact(self, count):
        while len(self.buf) < count:
            try:
                chunk = self.sock.recv(min(65536, count - len(self.buf)))
            except OSError:
                return None
            if not chunk:
                return None
            self.buf.extend(chunk)
        data = bytes(self.buf[:count])
        del self.buf[:count]
        return data


def connect_keeper(cdir, timeout):
    """Connects to the connection's socket by its short relative name (macOS allows 103 bytes of socket path)."""
    os.chdir(cdir)
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    try:
        sock.connect("s")
    except OSError:
        sock.close()
        raise
    return sock


def can_connect(cdir):
    here = os.getcwd()
    try:
        os.chdir(cdir)
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(0.3)
        try:
            sock.connect("s")
            return True
        except OSError:
            return False
        finally:
            sock.close()
    finally:
        os.chdir(here)


def request_keeper(cdir, request, payload=None, timeout=20.0):
    if not os.path.isdir(cdir):
        return False, {"ok": False, "error": "the connection is gone"}
    try:
        sock = connect_keeper(cdir, timeout)
    except OSError:
        return False, {"ok": False, "error": "the connection is gone"}
    try:
        reader = Reader(sock)
        sock.sendall((json.dumps(request, separators=(",", ":")) + "\n").encode("utf-8"))
        if payload is not None and len(payload) > 0:
            sock.sendall(payload)
        line = reader.read_line()
        if line is None:
            return False, {"ok": False, "error": "the keeper closed the connection"}
        try:
            answer = json.loads(line.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return False, {"ok": False, "error": "the keeper gave a bad answer"}
        if not isinstance(answer, dict):
            return False, {"ok": False, "error": "the keeper gave a bad answer"}
        return True, answer
    except OSError:
        return False, {"ok": False, "error": "the keeper closed the connection"}
    finally:
        try:
            sock.close()
        except OSError:
            pass


def write_private(path, text):
    temp = path + ".new.%d" % os.getpid()
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, text.encode("utf-8"))
    finally:
        os.close(fd)
    os.replace(temp, path)


def start_keeper(cid, cdir):
    """Starts the detached keeper by a double fork: its own session (an exec timeout kills only its own process
    group), no inherited stdio, and no inherited lock file description."""
    try:
        pid = os.fork()
    except OSError as error:
        raise RuntimeError("couldn't start the keeper: %s" % error)
    if pid > 0:
        try:
            os.waitpid(pid, 0)
        except OSError:
            pass
        return
    try:
        os.setsid()
        pid2 = os.fork()
        if pid2 > 0:
            os._exit(0)
        os.umask(0o077)
        devnull = os.open(os.devnull, os.O_RDWR)
        for fd in (0, 1, 2):
            try:
                os.dup2(devnull, fd)
            except OSError:
                pass
        if devnull > 2:
            os.close(devnull)
        highest = 4096
        if resource is not None:
            try:
                soft, _hard = resource.getrlimit(resource.RLIMIT_NOFILE)
                if soft and soft > 0:
                    highest = min(int(soft), 4096)
            except (OSError, ValueError):
                pass
        try:
            os.closerange(3, highest)
        except OSError:
            pass
        os.chdir(cdir)
        keeper_main(cid, cdir)
    except BaseException:
        try:
            write_private(os.path.join(cdir, "error"), "the keeper didn't start")
        except Exception:
            pass
        os._exit(1)


def wait_for_keeper(cdir, timeout=10.0):
    deadline = time.monotonic() + timeout
    error_path = os.path.join(cdir, "error")
    while time.monotonic() < deadline:
        if os.path.exists(error_path):
            try:
                with open(error_path, "r") as handle:
                    text = handle.read(240).strip()
            except OSError:
                text = ""
            raise RuntimeError(text or "the keeper didn't start")
        if can_connect(cdir):
            return
        time.sleep(0.03)
    raise RuntimeError("the keeper didn't start")


def ensure_connection(cid, cdir, meta):
    os.makedirs(os.path.join(base_dir(), "c"), mode=0o700, exist_ok=True)
    os.makedirs(cdir, mode=0o700, exist_ok=True)
    try:
        os.chmod(cdir, 0o700)
    except OSError:
        pass
    lock_fd = os.open(os.path.join(cdir, ".lock"), os.O_WRONLY | os.O_CREAT, 0o600)
    fcntl.flock(lock_fd, fcntl.LOCK_EX)
    try:
        meta_path = os.path.join(cdir, "meta")
        if not os.path.exists(meta_path):
            write_private(meta_path, json.dumps(meta, separators=(",", ":")))
        if not can_connect(cdir):
            for name in ("s", "error"):
                try:
                    os.unlink(os.path.join(cdir, name))
                except OSError:
                    pass
            start_keeper(cid, cdir)
            wait_for_keeper(cdir)
    finally:
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_UN)
        finally:
            os.close(lock_fd)


def cmd_send(args):
    if len(args) < 2:
        die("usage: post.py send <id> <offset> [<meta>]")
    cid = args[0]
    if not valid_id(cid):
        die("bad connection id")
    offset = parse_int(args[1])
    if offset < 0:
        die("bad offset")
    try:
        raw = base64.b64decode(sys.stdin.buffer.read().strip())
    except Exception:
        die("bad base64")
    cdir = conn_dir(cid)
    if len(args) >= 3 and args[2]:
        try:
            meta = json.loads(base64.b64decode(args[2]).decode("utf-8"))
        except Exception:
            die("bad connection settings")
        token = meta.get("token") if isinstance(meta, dict) else None
        helper = meta.get("helper") if isinstance(meta, dict) else None
        if not isinstance(token, str) or not token or len(token) > 128 or not all(c in HEX for c in token):
            die("bad token")
        if not valid_hash(helper):
            die("bad helper")
        try:
            ensure_connection(cid, cdir, {"token": token, "helper": helper})
        except RuntimeError as error:
            die(str(error))
    ok, answer = request_keeper(cdir, {"op": "send", "offset": offset, "length": len(raw)}, raw, timeout=55.0)
    emit(answer)
    return 0 if ok and answer.get("ok") else 1


def cmd_take(args):
    if len(args) < 3:
        die("usage: post.py take <id> <offset> <seconds>")
    cid = args[0]
    if not valid_id(cid):
        die("bad connection id")
    offset = parse_int(args[1])
    if offset < 0:
        die("bad offset")
    seconds = parse_float(args[2])
    if seconds < 0:
        seconds = 0.0
    if seconds > MAX_TAKE_WAIT:
        seconds = MAX_TAKE_WAIT
    ok, answer = request_keeper(
        conn_dir(cid), {"op": "take", "offset": offset, "seconds": seconds}, None, timeout=seconds + 10.0
    )
    emit(answer)
    return 0 if ok and answer.get("ok") else 1


def cmd_end(args):
    if len(args) < 1:
        die("usage: post.py end <id>")
    cid = args[0]
    if not valid_id(cid):
        die("bad connection id")
    cdir = conn_dir(cid)
    if not os.path.isdir(cdir):
        emit({"ok": True})
        return 0
    ok, answer = request_keeper(cdir, {"op": "end"}, None, timeout=20.0)
    if not ok:
        # The keeper is gone already: tidy what it left behind.
        shutil.rmtree(cdir, ignore_errors=True)
        emit({"ok": True})
        return 0
    emit(answer)
    return 0 if answer.get("ok") else 1


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            chunk = handle.read(65536)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def cmd_put(args):
    if len(args) < 3:
        die("usage: post.py put <hash> <offset> <total>")
    digest = args[0]
    if not valid_hash(digest):
        die("bad helper hash")
    digest = digest.lower()
    offset = parse_int(args[1])
    total = parse_int(args[2])
    if offset < 0 or total <= 0 or total > MAX_PUT_BYTES or offset > total:
        die("bad helper size")
    try:
        raw = base64.b64decode(sys.stdin.buffer.read().strip())
    except Exception:
        die("bad base64")
    if offset + len(raw) > total:
        die("too many bytes for the helper")
    helpers = helpers_dir()
    os.makedirs(helpers, mode=0o700, exist_ok=True)
    try:
        os.chmod(helpers, 0o700)
    except OSError:
        pass
    folder = os.path.join(helpers, digest)
    final = os.path.join(folder, "pi-env")
    if os.path.isfile(final) and os.access(final, os.X_OK):
        emit({"ok": True, "done": True})
        return 0
    lock_fd = os.open(os.path.join(helpers, ".lock"), os.O_WRONLY | os.O_CREAT, 0o600)
    fcntl.flock(lock_fd, fcntl.LOCK_EX)
    try:
        if os.path.isfile(final) and os.access(final, os.X_OK):
            emit({"ok": True, "done": True})
            return 0
        part = os.path.join(helpers, "." + digest + ".part")
        if offset == 0:
            fd = os.open(part, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        else:
            try:
                fd = os.open(part, os.O_RDWR, 0o600)
            except FileNotFoundError:
                raise RuntimeError("missing part of the helper")
            if os.fstat(fd).st_size < offset:
                os.close(fd)
                raise RuntimeError("missing part of the helper")
        try:
            os.lseek(fd, offset, os.SEEK_SET)
            view = memoryview(raw)
            while len(view) > 0:
                written = os.write(fd, view)
                if written <= 0:
                    raise RuntimeError("couldn't write the helper")
                view = view[written:]
            os.fsync(fd)
        finally:
            os.close(fd)
        done = offset + len(raw) == total
        if done:
            if sha256_file(part) != digest:
                try:
                    os.unlink(part)
                except OSError:
                    pass
                raise RuntimeError("the helper didn't match its hash")
            os.makedirs(folder, mode=0o700, exist_ok=True)
            try:
                os.chmod(folder, 0o700)
            except OSError:
                pass
            os.chmod(part, 0o700)
            os.replace(part, final)
        emit({"ok": True, "done": done})
        return 0
    finally:
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_UN)
        finally:
            os.close(lock_fd)


def terminate_group(pgid, sig):
    if pgid is None:
        return
    try:
        os.killpg(pgid, sig)
    except OSError:
        try:
            os.kill(pgid, sig)
        except OSError:
            pass


class Keeper:
    def __init__(self, cid, cdir, token, helper_digest):
        self.cid = cid
        self.cdir = cdir
        self.token = token
        self.helper_digest = helper_digest
        self.home = home_dir()
        self.lock = threading.RLock()
        self.cond = threading.Condition(self.lock)
        self.segments = []  # (start offset, bytes) not yet contiguous
        self.in_base = 0
        self.in_buffered = 0
        self.ready = collections.deque()
        self.stdin_close = False
        self.out_base = 0
        self.out_buf = bytearray()
        self.child = None
        self.pgid = None
        self.exit_code = None
        self.stdout_eof = False
        self.child_ended = False
        self.stopping = threading.Event()
        self.finishing = False
        self.active = 0
        self.last_done = time.monotonic()
        self.listener = None
        self.shutdown_done = False
        try:
            self.idle_seconds = float(os.environ.get("HATCHWAY_ROAM_POST_IDLE", "") or DEFAULT_IDLE_SECONDS)
            if self.idle_seconds <= 0:
                self.idle_seconds = DEFAULT_IDLE_SECONDS
        except ValueError:
            self.idle_seconds = DEFAULT_IDLE_SECONDS

    def start(self):
        helper = os.path.join(helpers_dir(), self.helper_digest, "pi-env")
        if not (os.path.isfile(helper) and os.access(helper, os.X_OK)):
            raise RuntimeError("the helper is missing")
        self.child = subprocess.Popen(
            [helper, "serve", "--token", self.token],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            cwd=self.home,
            close_fds=True,
            start_new_session=True,
        )
        self.pgid = self.child.pid
        try:
            write_private(os.path.join(self.cdir, "helper.pid"), "%d\n" % self.pgid)
        except OSError:
            pass
        for target in (self._writer_loop, self._reader_loop, self._reaper, self._watchdog):
            thread = threading.Thread(target=target)
            thread.daemon = True
            thread.start()

    def _carve_locked(self):
        while self.segments and self.segments[0][0] == self.in_base:
            _start, data = self.segments.pop(0)
            self.ready.append(data)
            self.in_base += len(data)

    def _writer_loop(self):
        child = self.child
        try:
            while True:
                with self.cond:
                    while (
                        not self.ready
                        and not self.stdin_close
                        and not self.stopping.is_set()
                        and not self.child_ended
                    ):
                        self.cond.wait(0.2)
                    if self.ready:
                        chunk = self.ready.popleft()
                    else:
                        break
                try:
                    child.stdin.write(chunk)
                    child.stdin.flush()
                except Exception:
                    with self.cond:
                        self.stdin_close = True
                        self.cond.notify_all()
                    break
                with self.cond:
                    self.in_buffered -= len(chunk)
                    self.cond.notify_all()
        finally:
            try:
                child.stdin.close()
            except Exception:
                pass

    def _reader_loop(self):
        child = self.child
        try:
            descriptor = child.stdout.fileno()
            while True:
                try:
                    data = os.read(descriptor, 65536)
                except OSError:
                    break
                if not data:
                    break
                with self.cond:
                    while (
                        not self.finishing
                        and not self.stopping.is_set()
                        and len(self.out_buf) >= OUT_CAP
                        and not self.child_ended
                    ):
                        self.cond.wait(0.2)
                    if self.stopping.is_set():
                        break
                    if self.finishing:
                        # Being closed: drain and discard so the helper never blocks on its output.
                        continue
                    self.out_buf.extend(data)
                    self.cond.notify_all()
        finally:
            with self.cond:
                self.stdout_eof = True
                self.cond.notify_all()
            try:
                child.stdout.close()
            except Exception:
                pass

    def _reaper(self):
        code = None
        try:
            code = self.child.wait()
        except Exception:
            pass
        # Everything the helper started in its own process group goes; kept terminals have sessions of their own.
        terminate_group(self.pgid, signal.SIGKILL)
        with self.cond:
            deadline = time.monotonic() + 2.0
            while not self.stdout_eof and time.monotonic() < deadline:
                self.cond.wait(0.1)
            self.exit_code = code
            self.child_ended = True
            self.cond.notify_all()

    def _watchdog(self):
        while not self.stopping.is_set():
            time.sleep(0.2)
            expired = False
            with self.cond:
                if self.active == 0 and not self.finishing:
                    if time.monotonic() - self.last_done >= self.idle_seconds:
                        expired = True
                        self.stopping.set()
                        self.cond.notify_all()
            if expired:
                try:
                    if self.listener is not None:
                        self.listener.close()
                except OSError:
                    pass
                return

    def send(self, offset, data):
        with self.cond:
            if self.child_ended or self.stdin_close or self.finishing:
                return False, "the connection ended"
            if offset + len(data) <= self.in_base:
                return True, None
            if offset < self.in_base:
                data = data[self.in_base - offset:]
                offset = self.in_base
            if len(data) == 0:
                return True, None
            pieces = [(offset, data)]
            if self.segments:
                for start, existing in sorted(self.segments, key=lambda item: item[0]):
                    s_end = start + len(existing)
                    next_pieces = []
                    for c_off, c_data in pieces:
                        c_end = c_off + len(c_data)
                        if c_end <= start or c_off >= s_end:
                            next_pieces.append((c_off, c_data))
                            continue
                        if c_off < start:
                            next_pieces.append((c_off, c_data[: start - c_off]))
                        if c_end > s_end:
                            next_pieces.append((s_end, c_data[s_end - c_off :]))
                    pieces = next_pieces
                    if not pieces:
                        break
            added = sum(len(piece) for _off, piece in pieces)
            if added == 0:
                return True, None
            if added > IN_CAP:
                return False, "too much at once"
            while self.in_buffered + added > IN_CAP:
                if self.child_ended or self.stdin_close or self.finishing or self.stopping.is_set():
                    return False, "the connection ended"
                self.cond.wait(0.2)
            if self.child_ended or self.stdin_close or self.finishing:
                return False, "the connection ended"
            for c_off, c_data in pieces:
                self.segments.append((c_off, c_data))
            self.segments.sort(key=lambda item: item[0])
            self.in_buffered += added
            self._carve_locked()
            self.cond.notify_all()
            return True, None

    def take(self, offset, seconds):
        with self.cond:
            if offset < self.out_base:
                return False, "the stream moved past that offset"
            if offset > self.out_base + len(self.out_buf):
                return False, "ahead of the stream"
            if offset > self.out_base:
                del self.out_buf[: offset - self.out_base]
                self.out_base = offset
                self.cond.notify_all()
            wait = max(0.0, min(seconds, MAX_TAKE_WAIT))
            deadline = time.monotonic() + wait
            had_data = len(self.out_buf) > 0
            while (
                len(self.out_buf) == 0
                and not self.child_ended
                and not self.finishing
                and not self.stopping.is_set()
            ):
                left = deadline - time.monotonic()
                if left <= 0:
                    break
                self.cond.wait(min(left, 0.25))
            if len(self.out_buf) == 0 and (self.finishing or self.stopping.is_set()):
                return False, "the connection ended"
            # A small answer often lands in a couple of reads: let the burst settle briefly so one take carries it all.
            if not had_data and len(self.out_buf) > 0 and not self.child_ended:
                settle = time.monotonic() + 0.01
                while len(self.out_buf) < TAKE_MAX and not self.finishing and not self.stopping.is_set():
                    left = settle - time.monotonic()
                    if left <= 0:
                        break
                    self.cond.wait(left)
            data = bytes(self.out_buf[:TAKE_MAX])
            return True, {
                "offset": self.out_base,
                "ended": self.child_ended,
                "data": base64.b64encode(data).decode("ascii"),
            }

    def close_stream(self):
        with self.cond:
            if self.finishing:
                return
            self.finishing = True
            self.stdin_close = True
            self.cond.notify_all()
        deadline = time.monotonic() + KILL_GRACE
        with self.cond:
            while not self.child_ended and time.monotonic() < deadline:
                self.cond.wait(0.1)
            ended = self.child_ended
        if not ended:
            terminate_group(self.pgid, signal.SIGTERM)
            deadline = time.monotonic() + TERM_GRACE
            with self.cond:
                while not self.child_ended and time.monotonic() < deadline:
                    self.cond.wait(0.1)
                ended = self.child_ended
        if not ended:
            terminate_group(self.pgid, signal.SIGKILL)
            deadline = time.monotonic() + 1.0
            with self.cond:
                while not self.child_ended and time.monotonic() < deadline:
                    self.cond.wait(0.1)
        terminate_group(self.pgid, signal.SIGKILL)

    def shutdown(self):
        with self.cond:
            if self.shutdown_done:
                return
            self.shutdown_done = True
            self.stopping.set()
            self.cond.notify_all()
        try:
            self.close_stream()
        except Exception:
            pass
        try:
            os.unlink(os.path.join(self.cdir, "s"))
        except OSError:
            pass
        shutil.rmtree(self.cdir, ignore_errors=True)


def send_json(conn, value):
    conn.sendall((json.dumps(value, separators=(",", ":")) + "\n").encode("utf-8"))


def handle_request(conn, state):
    try:
        conn.settimeout(30.0)
    except OSError:
        pass
    reader = Reader(conn)
    with state.cond:
        state.active += 1
        state.last_done = time.monotonic()
    try:
        line = reader.read_line()
        if line is None:
            return
        try:
            request = json.loads(line.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            send_json(conn, {"ok": False, "error": "bad request"})
            return
        if not isinstance(request, dict):
            send_json(conn, {"ok": False, "error": "bad request"})
            return
        op = request.get("op")
        if op == "send":
            offset = int(request.get("offset", -1))
            length = int(request.get("length", -1))
            if offset < 0 or length < 0 or length > IN_CAP:
                send_json(conn, {"ok": False, "error": "bad send"})
                return
            data = reader.read_exact(length) if length > 0 else b""
            if data is None:
                return
            ok, error = state.send(offset, data)
            if ok:
                send_json(conn, {"ok": True})
            else:
                send_json(conn, {"ok": False, "error": error})
        elif op == "take":
            offset = int(request.get("offset", -1))
            seconds = float(request.get("seconds", 0))
            if offset < 0:
                send_json(conn, {"ok": False, "error": "bad take"})
                return
            ok, result = state.take(offset, seconds)
            if ok:
                result["ok"] = True
                send_json(conn, result)
            else:
                send_json(conn, {"ok": False, "error": result})
        elif op == "end":
            state.close_stream()
            send_json(conn, {"ok": True})
            state.stopping.set()
            with state.cond:
                state.cond.notify_all()
            try:
                if state.listener is not None:
                    state.listener.close()
            except OSError:
                pass
        else:
            send_json(conn, {"ok": False, "error": "unknown operation"})
    except Exception as error:
        try:
            send_json(conn, {"ok": False, "error": str(error)[:200]})
        except Exception:
            pass
    finally:
        with state.cond:
            state.active -= 1
            state.last_done = time.monotonic()
        try:
            conn.close()
        except OSError:
            pass


def keeper_main(cid, cdir):
    try:
        with open(os.path.join(cdir, "meta"), "r") as handle:
            meta = json.load(handle)
        token = meta["token"]
        helper = meta["helper"]
        state = Keeper(cid, cdir, token, helper)
        state.start()
    except Exception as error:
        try:
            write_private(os.path.join(cdir, "error"), str(error)[:200] or "the keeper didn't start")
        except Exception:
            pass
        os._exit(1)
    try:
        write_private(os.path.join(cdir, "keeper.pid"), "%d\n" % os.getpid())
    except OSError:
        pass
    listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        os.unlink(os.path.join(cdir, "s"))
    except OSError:
        pass
    try:
        listener.bind("s")
        os.chmod(os.path.join(cdir, "s"), 0o600)
        listener.listen(32)
        listener.settimeout(0.2)
    except Exception as error:
        try:
            write_private(os.path.join(cdir, "error"), str(error)[:200])
        except Exception:
            pass
        state.shutdown()
        os._exit(1)
    state.listener = listener

    def on_signal(_sig, _frame):
        state.stopping.set()
        with state.cond:
            state.cond.notify_all()
        try:
            listener.close()
        except OSError:
            pass

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)
    signal.signal(signal.SIGHUP, on_signal)
    try:
        while not state.stopping.is_set():
            try:
                conn, _address = listener.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            thread = threading.Thread(target=handle_request, args=(conn, state))
            thread.daemon = True
            thread.start()
    finally:
        state.shutdown()
        try:
            listener.close()
        except OSError:
            pass
        os._exit(0)


def main(argv):
    if not argv or argv[0] in ("--version", "version"):
        sys.stdout.write("%d\n" % VERSION)
        return 0
    command = argv[0]
    args = argv[1:]
    try:
        if command == "send":
            return cmd_send(args)
        if command == "take":
            return cmd_take(args)
        if command == "end":
            return cmd_end(args)
        if command == "put":
            return cmd_put(args)
    except SystemExit:
        raise
    except Exception as error:
        emit({"ok": False, "error": str(error)[:240]})
        return 1
    sys.stderr.write("post.py: unknown command %s\n" % command)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
