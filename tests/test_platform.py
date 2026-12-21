"""Platform-branch tests for server.py: process discovery, kill, launcher, venv paths, port probe.

The OS branches are driven by monkeypatching server.ON_WINDOWS, so every test runs on either CI
runner regardless of the host OS.
"""
import asyncio
import pathlib
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import server

NETSTAT_SAMPLE = """\
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1001
  TCP    127.0.0.1:8188         0.0.0.0:0              LISTENING       4711
  TCP    [::1]:8188             [::]:0                 LISTENING       4711
  TCP    127.0.0.1:8188         127.0.0.1:52100        ESTABLISHED     4711
  TCP    127.0.0.1:52101        127.0.0.1:8188         ESTABLISHED     999
  TCP    127.0.0.1:8290         0.0.0.0:0              LISTENING       5
"""


def fake_check_output(monkeypatch, text):
    """Swallow subprocess.check_output, return text, record the argv it was called with."""
    seen = []

    def check_output(cmd, **kw):
        seen.append(cmd)
        return text
    monkeypatch.setattr(server.subprocess, "check_output", check_output)
    return seen


def touch(p):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text("stub")
    return p


def test_venv_python_per_os(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "ON_WINDOWS", True)
    assert server.venv_python(tmp_path) == tmp_path / "Scripts" / "python.exe"
    monkeypatch.setattr(server, "ON_WINDOWS", False)
    assert server.venv_python(tmp_path) == tmp_path / "bin" / "python"


def test_netstat_pids_listeners_only(monkeypatch):
    fake_check_output(monkeypatch, NETSTAT_SAMPLE)
    assert server.netstat_pids(8188) == [4711, 4711]      # IPv4 and IPv6 rows, ESTABLISHED ignored


def test_comfy_pids_windows_dedupes_and_excludes_self(monkeypatch):
    monkeypatch.setattr(server, "ON_WINDOWS", True)
    seen = fake_check_output(monkeypatch, NETSTAT_SAMPLE)
    monkeypatch.setattr(server.os, "getpid", lambda: 999)     # own pid: ESTABLISHED row only
    monkeypatch.setattr(server.os, "getppid", lambda: 1001)   # parent: a listener on another port
    assert server.comfy_pids(8188) == [4711]
    assert seen[-1][0] == "netstat"


def test_comfy_pids_posix_uses_lsof(monkeypatch):
    monkeypatch.setattr(server, "ON_WINDOWS", False)
    seen = fake_check_output(monkeypatch, "4711\n4712\n")
    assert server.comfy_pids(8188) == [4711, 4712]
    assert seen[-1] == ["lsof", "-ti", "tcp:8188", "-sTCP:LISTEN"]   # listeners only, never clients


def test_terminate_pid_posix_signals(monkeypatch):
    monkeypatch.setattr(server, "ON_WINDOWS", False)
    sent = []
    monkeypatch.setattr(server.os, "kill", lambda pid, sig: sent.append((pid, sig)))
    assert server.terminate_pid(4711) == "stopped"
    assert sent == [(4711, server.signal.SIGTERM)]

    def gone(pid, sig):
        raise ProcessLookupError
    monkeypatch.setattr(server.os, "kill", gone)
    assert server.terminate_pid(4711) == "gone"

    def denied(pid, sig):
        raise PermissionError
    monkeypatch.setattr(server.os, "kill", denied)
    assert server.terminate_pid(4711) == "denied"


def test_terminate_pid_windows_taskkill(monkeypatch):
    monkeypatch.setattr(server, "ON_WINDOWS", True)
    runs = []
    codes = iter([0, 128, 5])          # stopped, gone, access denied

    class Done:
        def __init__(self, rc):
            self.returncode = rc

    def run(cmd, **kw):
        runs.append(cmd)
        return Done(next(codes))
    monkeypatch.setattr(server.subprocess, "run", run)
    assert server.terminate_pid(4711) == "stopped"
    assert runs[-1] == ["taskkill", "/PID", "4711", "/T", "/F"]
    assert server.terminate_pid(4711) == "gone"
    assert server.terminate_pid(4711) == "denied"


def windows_install(tmp_path):
    touch(tmp_path / "launch.bat")
    touch(tmp_path / "python_embeded" / "python.exe")
    touch(tmp_path / "ComfyUI" / "main.py")
    touch(tmp_path / "repo" / "venv" / "Scripts" / "python.exe")
    return tmp_path


def test_comfy_launch_windows_candidate_order(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "ON_WINDOWS", True)
    d = windows_install(tmp_path)
    cmd, cwd = server.comfy_launch(d, 8188)                       # launch.bat wins
    assert cmd == ["cmd", "/c", "launch.bat"] and cwd == d
    (d / "launch.bat").unlink()
    cmd, cwd = server.comfy_launch(d, 8188)                       # portable layout
    assert cmd[0].endswith(str(pathlib.Path("python_embeded", "python.exe")))
    assert cmd[1:3] == ["-s", "ComfyUI/main.py"] and cwd == d and "--port" in cmd
    (d / "ComfyUI" / "main.py").unlink()                          # portable needs both files
    cmd, cwd = server.comfy_launch(d, 8188)                       # repo venv fallback
    assert cwd == d / "repo" and cmd[1] == "main.py"


@pytest.mark.parametrize("on_windows", [True, False])
def test_comfy_launch_wizard_layout(tmp_path, monkeypatch, on_windows):
    # the desktop setup wizard installs venv/ and ComfyUI/ side by side under its app folder
    monkeypatch.setattr(server, "ON_WINDOWS", on_windows)
    py = tmp_path / "venv" / ("Scripts/python.exe" if on_windows else "bin/python")
    touch(py)
    touch(tmp_path / "ComfyUI" / "main.py")
    cmd, cwd = server.comfy_launch(tmp_path, 8188)
    assert cmd[0] == str(py) and cmd[1] == "main.py" and cwd == tmp_path / "ComfyUI"
    assert "--port" in cmd
    (tmp_path / "ComfyUI" / "main.py").unlink()                   # a venv alone is not ComfyUI
    with pytest.raises(LookupError):
        server.comfy_launch(tmp_path, 8188)


def test_comfy_launch_windows_requires_a_real_install(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "ON_WINDOWS", True)
    with pytest.raises(LookupError, match="launch.bat"):
        server.comfy_launch(tmp_path, 8188)


def test_comfy_launch_posix_branches(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "ON_WINDOWS", False)
    touch(tmp_path / "launch.sh")
    touch(tmp_path / "repo" / "venv" / "bin" / "python")
    cmd, cwd = server.comfy_launch(tmp_path, 8188)
    assert cmd == ["bash", "launch.sh"] and cwd == tmp_path
    (tmp_path / "launch.sh").unlink()
    cmd, cwd = server.comfy_launch(tmp_path, 8188)
    assert cmd[0].endswith(str(pathlib.Path("repo", "venv", "bin", "python")))
    assert cwd == tmp_path / "repo" and "--fp16-intermediates" in cmd
    with pytest.raises(LookupError, match="launch.sh"):
        server.comfy_launch(tmp_path / "nowhere", 8188)


def test_spawn_flags_posix(monkeypatch):
    monkeypatch.setattr(server, "ON_WINDOWS", False)
    assert server.spawn_flags() == {"start_new_session": True}


def test_spawn_flags_windows_detaches_without_a_window(monkeypatch):
    # the constants only exist on Windows; the values match the real API constants. Not
    # DETACHED_PROCESS (8): through a venv's launcher python.exe it opens a visible console.
    monkeypatch.setattr(server.subprocess, "CREATE_NEW_PROCESS_GROUP", 512, raising=False)
    monkeypatch.setattr(server.subprocess, "CREATE_NO_WINDOW", 0x08000000, raising=False)
    monkeypatch.setattr(server, "ON_WINDOWS", True)
    assert server.spawn_flags() == {"creationflags": 512 | 0x08000000}


class FakeSock:
    """Stand-in for the probe's connected socket. A chunk that is an Exception instance gets
    raised from recv instead of returned; send_exc raises from sendall."""

    def __init__(self, chunks, send_exc=None):
        self.chunks = list(chunks)
        self.send_exc = send_exc

    def sendall(self, data):
        if self.send_exc:
            raise self.send_exc

    def recv(self, n):
        if not self.chunks:
            return b""
        chunk = self.chunks.pop(0)
        if isinstance(chunk, Exception):
            raise chunk
        return chunk

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def patch_connect(monkeypatch, sock=None, exc=None):
    def create_connection(address, timeout=None):
        if exc:
            raise exc
        return sock
    monkeypatch.setattr(server.socket, "create_connection", create_connection)


# Startup only acts on "studio"; bind decides port ownership, so free/busy is advisory. The
# shapes below match what live listeners produced in testing and on CI: a silent acceptor
# resets or stalls, a non-HTTP service answers chatter, and urllib proved unusable for this
# probe (system-proxy routing on Windows, varying wrap types per failure).

def test_port_state_free(monkeypatch):
    patch_connect(monkeypatch, exc=ConnectionRefusedError)
    assert server.port_state(8190) == "free"


def test_port_state_busy_connect_timeout(monkeypatch):
    patch_connect(monkeypatch, exc=TimeoutError)   # firewalled or reserved port: not ours to take
    assert server.port_state(8190) == "busy"


def test_port_state_studio(monkeypatch):
    head = b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n"
    body = ("<html><head>" + server.STUDIO_MARKER + "</head><body>x</body></html>").encode()
    patch_connect(monkeypatch, sock=FakeSock([head, body]))   # marker past the first segment
    assert server.port_state(8190) == "studio"


def test_port_state_busy_foreign_page(monkeypatch):
    patch_connect(monkeypatch, sock=FakeSock([b"HTTP/1.1 200 OK\r\n\r\n<title>Something else</title>"]))
    assert server.port_state(8190) == "busy"


def test_port_state_busy_stalling_listener(monkeypatch):
    patch_connect(monkeypatch, sock=FakeSock([TimeoutError()]))   # accepts, never answers
    assert server.port_state(8190) == "busy"


def test_port_state_busy_listener_resets(monkeypatch):
    patch_connect(monkeypatch, sock=FakeSock([], send_exc=ConnectionResetError()))
    assert server.port_state(8190) == "busy"


def test_port_state_busy_non_http_chatter(monkeypatch):
    patch_connect(monkeypatch, sock=FakeSock([b"HELLO NOT HTTP\r\n"]))
    assert server.port_state(8190) == "busy"


def test_ui_files_revalidate_but_proxy_headers_pass_through(tmp_path):
    # the UI must never come from a stale browser cache after an update; ComfyUI's own
    # responses keep whatever caching ComfyUI chose
    from aiohttp.test_utils import TestClient, TestServer

    async def check():
        app = server.make_app("http://127.0.0.1:9", str(tmp_path), tmp_path / "runs.jsonl", token="t")
        async with TestClient(TestServer(app)) as client:
            for path in ("/", "/static/style.css", "/docs/usage.md"):
                r = await client.get(path)
                assert r.status == 200, path
                assert r.headers.get("Cache-Control") == "no-cache", path
                tag = r.headers["ETag"]
                again = await client.get(path, headers={"If-None-Match": tag})
                assert again.status == 304, path
            r = await client.post("/api/log", json={}, headers={server.TOKEN_HEADER: "t"})
            assert r.status == 200
            assert "Cache-Control" not in r.headers

    asyncio.run(check())
