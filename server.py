#!/usr/bin/env python3
"""H3 Studio: a local web frontend for MiniMax H3 in ComfyUI (text to image, image edit, multi-reference
edit, video). Serves static/ and proxies ComfyUI (HTTP + websocket) under /comfy so the browser stays
same-origin. Every queued run is appended to runs.jsonl (record for the AI-use declaration).
Usage  ./run.sh (run.bat on Windows) [--port 8190] [--comfy http://127.0.0.1:8188] [--comfy-dir ~/comfyui] [--log PATH]
"""
import argparse, asyncio, hashlib, hmac, json, os, pathlib, re, secrets, signal, socket, subprocess, sys, time, webbrowser
from urllib.parse import urlencode, urlparse
import aiohttp
from aiohttp import web

HERE = pathlib.Path(__file__).resolve().parent
ON_WINDOWS = os.name == "nt"
STUDIO_MARKER = "<title>SUTDio</title>"
DROP = {"host", "origin", "referer", "content-length", "transfer-encoding", "connection", "upgrade",
        "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "accept-encoding", "x-sutdio-token"}
# What the page gets back from ComfyUI. A part of a file has to say which part it is, or Chromium will not play the video.
KEEP = {"content-type", "content-disposition", "cache-control", "accept-ranges", "content-range"}
LOOPBACK = {"127.0.0.1", "localhost", "::1"}
TOKEN_HEADER = "X-SUTDio-Token"
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
# The app runs only its own script: an injected onerror= or <script> does nothing. Inline styles
# stay allowed (the UI sets positions with style=); images and media may be blob: for the live
# preview and data: for the stylesheet's SVG icons.
APP_CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
           "media-src 'self' blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; "
           "form-action 'none'; frame-ancestors 'none'")
# Whatever ComfyUI answers is served under this origin, so it must never run as a page here:
# sandbox gives an HTML answer an opaque origin with scripts off, and nosniff stops a browser
# from guessing a type the server did not send.
PROXY_CSP = "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'"
# The ComfyUI routes the UI uses, and nothing else: the proxy is not a general door into ComfyUI.
PROXY_ROUTES = {
    "GET": re.compile(r"(view|system_stats|queue|object_info(/[\w.-]+)?|history/[\w-]+)"),
    "POST": re.compile(r"(prompt|queue|interrupt|free|upload/image)"),
}
# How long Stop waits for ComfyUI to say who it is. A busy GPU can slow /system_stats, so this
# is generous; a ComfyUI frozen past it is left for the student to close (see stop_comfy).
STOP_PROBE_S = 15
# Limits, so a stalled or abusive client cannot hold memory or connections. Bodies sent on to
# ComfyUI (picture, video and audio uploads) are streamed, never held whole, and capped. The
# server's own endpoints take small JSON only. WebSocket frames from ComfyUI carry progress and
# preview images; frames from the page are tiny. A proxied request whose answer stops arriving
# for PROXY_READ_S fails instead of waiting forever; the WebSocket uses heartbeats instead.
MAX_UPLOAD = 1024 ** 3
MAX_OWN_BODY = 8 * 1024 ** 2
WS_FROM_COMFY = 64 * 1024 ** 2
WS_FROM_PAGE = 1024 ** 2
WS_HEARTBEAT_S = 30
PROXY_READ_S = 300

# The run record's fields and their JSON types, as docs/runs-log.md describes them. Every field
# is optional and may be null; anything else is refused, so the log holds only run records.
# `logged` is the server's to set.
STR, NUM, STRS, OBJ = (str,), (int, float), "strings", (dict,)
RUN_FIELDS = {
    "prompt_id": STR, "status": STR, "error": STR, "mode": STR, "video_mode": STR, "prompt": STR,
    "seed": NUM, "prompt_source": STR, "settings": STR, "model": STR, "loras": STRS, "run_info": STR,
    "inputs": STRS, "outputs": STRS, "seconds": STR, "graph": OBJ,
}


def run_record_problem(rec):
    """Why rec is not a run record, or None if it is one."""
    if not isinstance(rec, dict):
        return "a run record must be a JSON object"
    for key, value in rec.items():
        kind = RUN_FIELDS.get(key)
        if kind is None:
            return f"unknown field {key!r}"
        if value is None:
            continue
        if kind == STRS:
            ok = isinstance(value, list) and all(isinstance(v, str) for v in value)
        else:
            ok = isinstance(value, kind) and not isinstance(value, bool)
        if not ok:
            return f"field {key!r} has the wrong type"
    return None


def append_private(path, line):
    """Append a line to a file only its owner can read: the log holds prompts and file names.
    A log made before this, with the umask's group and world read bits, is tightened too.
    On Windows, chmod only sets read-only; the file sits in the user's own profile there."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | getattr(os, "O_BINARY", 0), 0o600)
    try:
        if os.name != "nt" and os.fstat(fd).st_mode & 0o077:
            os.fchmod(fd, 0o600)
        os.write(fd, line.encode("utf-8"))
    finally:
        os.close(fd)


def host_name(host):
    """The name part of a Host header: '127.0.0.1:8190' -> '127.0.0.1', '[::1]:8190' -> '::1'."""
    host = (host or "").strip().lower()
    if host.startswith("["):
        return host[1:host.find("]")] if "]" in host else ""
    return host.rsplit(":", 1)[0] if ":" in host else host


def refuse(request, token):
    """Why a request may not reach a handler, or None. The server binds loopback, but any web page
    the student visits can still send requests to it, so the browser is the threat here:
    - Host must be a loopback name. A DNS-rebound attacker domain resolves to 127.0.0.1 but keeps
      its own name in Host, so this check stops it.
    - Origin, when sent, must be this page's own origin. Browsers send it on every cross-origin
      request, including WebSocket handshakes and simple text/plain POSTs that skip CORS preflight.
    - Sec-Fetch-Site on the API and proxy must be same-origin or none (typed into the address bar).
    - Anything that changes state, and the WebSocket, carries the per-run token, which only a page
      served by this process can read."""
    if host_name(request.host) not in LOOPBACK:
        return "unexpected Host"
    origin = request.headers.get("Origin")
    if origin is not None and origin != f"http://{request.host}":
        return "cross-origin request"
    path = request.path
    guarded = path.startswith(("/api/", "/comfy/"))
    if guarded and request.headers.get("Sec-Fetch-Site", "same-origin") not in ("same-origin", "none"):
        return "cross-site request"
    if path == "/comfy/ws":
        sent = request.query.get("token", "")
    elif request.method not in SAFE_METHODS:
        sent = request.headers.get(TOKEN_HEADER, "")
    else:
        return None
    if not hmac.compare_digest(sent.encode(), token.encode()):
        return "missing or wrong token"
    return None


def comfy_port(comfy):
    return urlparse(comfy).port or 8188


def venv_python(venv_dir):
    """The interpreter inside a venv directory: bin/ on POSIX, Scripts/ on Windows."""
    return venv_dir / ("Scripts/python.exe" if ON_WINDOWS else "bin/python")


def comfy_pids(port):
    """PIDs listening on ComfyUI's port (deduplicated). We never return our own process or our
    parent's, so this can't accidentally stop H3 Studio itself."""
    pids = netstat_pids(port) if ON_WINDOWS else lsof_pids(port)
    return list(dict.fromkeys(p for p in pids if p not in (os.getpid(), os.getppid())))


def lsof_pids(port):
    """POSIX: LISTEN sockets only, so Stop can never SIGTERM a browser or client that happens
    to be connected to ComfyUI (lsof without -sTCP:LISTEN also returns those)."""
    try:
        out = subprocess.check_output(["lsof", "-ti", f"tcp:{port}", "-sTCP:LISTEN"], text=True,
                                      stderr=subprocess.DEVNULL, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return []
    pids = []
    for tok in out.split():
        try:
            pids.append(int(tok))
        except ValueError:
            continue
    return pids


def netstat_pids(port):
    """Windows: netstat ships with every install, so discovery there adds no dependency."""
    try:
        out = subprocess.check_output(["netstat", "-ano", "-p", "tcp"], text=True, errors="replace",
                                      stderr=subprocess.DEVNULL, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return []
    pids = []
    for line in out.splitlines():
        f = line.split()
        if len(f) >= 5 and f[0].lower() == "tcp" and f[3].upper() == "LISTENING" \
                and f[1].rsplit(":", 1)[-1] == str(port):
            try:
                pids.append(int(f[4]))
            except ValueError:
                pass
    return pids


def terminate_pid(pid):
    """Stop one PID: 'stopped', 'gone' or 'denied'. SIGTERM is graceful on POSIX. Windows has no
    equivalent (os.kill there hard-kills and raises SystemError, not ProcessLookupError, for a
    dead PID), so taskkill stops the process tree; taskkill's 128 means the process is gone, any
    other failure is reported like the POSIX permission error."""
    if ON_WINDOWS:
        try:
            r = subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, timeout=10)
        except (OSError, subprocess.SubprocessError):
            return "denied"
        if r.returncode == 0:
            return "stopped"
        return "gone" if r.returncode == 128 else "denied"
    try:
        os.kill(pid, signal.SIGTERM)
        return "stopped"
    except ProcessLookupError:
        return "gone"
    except PermissionError:
        return "denied"


def comfy_launch(comfy_dir, port):
    """(cmd, cwd) for the Start button; raises LookupError if nothing looks like ComfyUI.
    Windows prefers launch.bat, then the ComfyUI_windows_portable layout (python_embeded +
    ComfyUI/main.py), then the desktop setup wizard's layout (venv + ComfyUI/main.py), then the
    repo venv. POSIX keeps launch.sh, then the wizard layout, then the repo venv."""
    flags = ["--disable-pinned-memory", "--fp16-intermediates", "--fast-disk", "--port", str(port)]
    repo = comfy_dir / "repo"
    wizard_py = venv_python(comfy_dir / "venv")
    wizard_main = comfy_dir / "ComfyUI" / "main.py"
    if ON_WINDOWS:
        bat = comfy_dir / "launch.bat"
        if bat.exists():
            return ["cmd", "/c", "launch.bat"], comfy_dir
        embed = comfy_dir / "python_embeded" / "python.exe"
        pmain = comfy_dir / "ComfyUI" / "main.py"
        if embed.exists() and pmain.exists():
            return [str(embed), "-s", "ComfyUI/main.py", *flags], comfy_dir
        if wizard_py.exists() and wizard_main.exists():
            return [str(wizard_py), "main.py", *flags], comfy_dir / "ComfyUI"
        py = venv_python(repo / "venv")
        if py.exists():
            return [str(py), "main.py", *flags], repo
        raise LookupError(f"No ComfyUI launcher under {comfy_dir}: none of {bat}, {embed} "
                          f"together with {pmain}, or {py} (ComfyUI repo venv) matched")
    if (comfy_dir / "launch.sh").exists():
        return ["bash", "launch.sh"], comfy_dir
    if wizard_py.exists() and wizard_main.exists():
        return [str(wizard_py), "main.py", *flags], comfy_dir / "ComfyUI"
    py = venv_python(repo / "venv")
    if py.exists():
        return [str(py), "main.py", *flags], repo
    raise LookupError(f"Neither {comfy_dir}/launch.sh nor {py} found")


def spawn_flags():
    """Detaches ComfyUI from this server's console so it outlives it. start_new_session is POSIX
    only (Windows silently ignores it), so Windows gets a new process group with a console of its
    own that is never shown. DETACHED_PROCESS (no console at all) is not enough: a venv's
    python.exe is a launcher, and the real python.exe it starts then opens a visible console
    window for as long as ComfyUI runs. CREATE_NO_WINDOW gives it a hidden console to inherit."""
    if ON_WINDOWS:
        return {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW}
    return {"start_new_session": True}


def port_state(port):
    """'free', 'studio' (an H3 Studio instance already serves this port) or 'busy' (something
    answered, or the connect misbehaved, but it is not our marker). Startup acts only on studio:
    some Windows hosts (Hyper-V/winnat) answer or stall TCP connects to ports nobody owns, so
    the bind decides port ownership, not this probe. The probe is a raw socket request, not
    urllib: urllib routes even 127.0.0.1 through the system HTTP proxy when one is configured
    and wraps failures differently per platform."""
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=1) as s:
            s.sendall(b"GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
            buf = b""
            while len(buf) < 65536:  # the marker can sit past the first TCP segment
                chunk = s.recv(4096)
                if not chunk:
                    break
                buf += chunk
                if STUDIO_MARKER.encode() in buf:
                    return "studio"
        return "busy"
    except ConnectionRefusedError:
        return "free"          # nothing is listening on the port
    except Exception:          # timeouts, resets, unknown answers: not our marker, advisory
        return "busy"


def make_app(comfy, comfy_dir, log_path, ui_url=None, token=None):
    token = token or secrets.token_urlsafe(32)

    @web.middleware
    async def guard(request, handler):
        why = refuse(request, token)
        if why:
            return web.json_response({"error": f"Refused: {why}"}, status=403)
        return await handler(request)

    app = web.Application(client_max_size=MAX_OWN_BODY, middlewares=[guard])
    session = {}

    async def startup(_):
        session["s"] = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None, sock_connect=5))

    async def open_ui(_):
        await asyncio.sleep(0.3)  # run_app binds the socket after on_startup callbacks begin
        await asyncio.to_thread(webbrowser.open, ui_url)

    async def cleanup(_):
        await session["s"].close()

    async def index(request):
        # The page carries this run's token, so only it can make state-changing calls. A restart
        # changes the token and so the ETag, and the browser fetches the new page.
        html = (HERE / "static/index.html").read_text(encoding="utf-8")
        html = html.replace('<meta charset="utf-8">',
                            f'<meta charset="utf-8">\n<meta name="sutdio-token" content="{token}">', 1)
        tag = '"' + hashlib.sha256(html.encode()).hexdigest()[:32] + '"'
        if request.headers.get("If-None-Match") == tag:
            return web.Response(status=304, headers={"ETag": tag})
        return web.Response(text=html, content_type="text/html", headers={"ETag": tag})

    async def set_headers(request, response):
        # Without a Cache-Control header Chromium guesses a lifetime from Last-Modified and keeps
        # serving its stored app.js and style.css, so an updated app shows the old UI. no-cache
        # still stores them but asks first; an unchanged file costs one 304 on localhost.
        if request.path == "/" or request.path.startswith(("/static/", "/docs/")):
            response.headers["Cache-Control"] = "no-cache"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Content-Security-Policy"] = PROXY_CSP if request.path.startswith("/comfy/") else APP_CSP

    async def ws_proxy(request):
        client = web.WebSocketResponse(max_msg_size=WS_FROM_PAGE, heartbeat=WS_HEARTBEAT_S)
        await client.prepare(request)
        query = urlencode([(k, v) for k, v in request.query.items() if k != "token"])
        url = comfy.replace("http", "ws", 1) + "/ws?" + query
        try:
            async with session["s"].ws_connect(url, max_msg_size=WS_FROM_COMFY, heartbeat=WS_HEARTBEAT_S) as upstream:
                async def pump(src, dst):
                    async for msg in src:
                        if msg.type == aiohttp.WSMsgType.TEXT:
                            await dst.send_str(msg.data)
                        elif msg.type == aiohttp.WSMsgType.BINARY:
                            await dst.send_bytes(msg.data)
                        else:
                            break
                tasks = [asyncio.create_task(pump(upstream, client)), asyncio.create_task(pump(client, upstream))]
                await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                for t in tasks:
                    t.cancel()
        except aiohttp.ClientError:
            pass
        await client.close()
        return client

    def refuse_upload():
        size = f"{MAX_UPLOAD / 1024 ** 3:g} GB" if MAX_UPLOAD >= 1024 ** 3 else f"{MAX_UPLOAD} bytes"
        return web.json_response({"error": f"That file is too large. Uploads are limited to {size}."}, status=413)

    async def http_proxy(request):
        tail = request.match_info["tail"]
        allowed = PROXY_ROUTES.get("GET" if request.method == "HEAD" else request.method)
        if not allowed or not allowed.fullmatch(tail):
            return web.json_response({"error": f"{request.method} /{tail} is not proxied"}, status=404)
        headers = {k: v for k, v in request.headers.items() if k.lower() not in DROP}
        if request.content_length is not None and request.content_length > MAX_UPLOAD:
            return refuse_upload()

        too_large = []

        async def stream():  # hand the body on as it arrives; a body without a length is counted
            sent = 0
            async for chunk in request.content.iter_chunked(1 << 16):
                sent += len(chunk)
                if sent > MAX_UPLOAD:
                    too_large.append(True)  # aiohttp wraps what this raises, so say it here
                    raise ValueError("upload too large")
                yield chunk

        body = stream() if request.can_read_body else None
        resp = None
        timeout = aiohttp.ClientTimeout(total=None, sock_connect=5, sock_read=PROXY_READ_S)
        try:
            async with session["s"].request(request.method, f"{comfy}/{tail}", params=request.query, headers=headers,
                                            data=body, allow_redirects=False, timeout=timeout) as up:
                resp = web.StreamResponse(status=up.status)
                for k, v in up.headers.items():
                    if k.lower() in KEEP:
                        resp.headers[k] = v
                await resp.prepare(request)
                async for chunk in up.content.iter_chunked(1 << 16):
                    await resp.write(chunk)
                await resp.write_eof()
                return resp
        except aiohttp.ClientConnectorError:
            return web.json_response({"error": "ComfyUI is not running", "comfy": comfy}, status=502)
        except asyncio.TimeoutError:
            if resp is not None and resp.prepared:  # the answer had started: end it where it stalled
                return resp
            return web.json_response({"error": f"ComfyUI did not answer within {PROXY_READ_S} s"}, status=504)
        except (aiohttp.ClientError, ConnectionResetError, ValueError) as e:
            if too_large:
                return refuse_upload()
            if isinstance(e, ConnectionResetError):  # browser went away mid-response (aiohttp's reset error subclasses it)
                return web.Response(status=499)
            raise

    async def log_run(request):
        try:
            rec = await request.json()
        except ValueError:
            return web.json_response({"error": "The body is not JSON"}, status=400)
        problem = run_record_problem(rec)
        if problem:
            return web.json_response({"error": f"Not logged: {problem}"}, status=400)
        rec["logged"] = time.strftime("%Y-%m-%d %H:%M:%S")
        # UTF-8 with LF endings everywhere, so records stay uniform when the server runs on Windows.
        # The reply leaves out where the log is: the page has no use for a path on disk.
        append_private(log_path, json.dumps(rec, ensure_ascii=False) + "\n")
        return web.json_response({"ok": True})

    async def start_comfy(_):
        try:
            cmd, cwd = comfy_launch(comfy_dir, comfy_port(comfy))
        except LookupError as e:
            return web.json_response({"ok": False, "error": str(e)}, status=404)
        log = comfy_dir / "comfyui.log"
        out = log.open("ab")
        subprocess.Popen(cmd, cwd=cwd, stdout=out, stderr=subprocess.STDOUT, **spawn_flags())
        return web.json_response({"ok": True, "log": str(log)})

    async def probe_comfyui():
        """Who answers on ComfyUI's port: 'comfyui' (its /system_stats names a comfyui_version),
        'other' (another program on a reused or mistyped port), 'silent' (connected, but no answer
        within STOP_PROBE_S, as from a frozen ComfyUI) or 'nothing' (no one listening)."""
        try:
            async with session["s"].get(f"{comfy}/system_stats", timeout=aiohttp.ClientTimeout(total=STOP_PROBE_S)) as r:
                body = await r.json(content_type=None) if r.status == 200 else {}
        except asyncio.TimeoutError:
            return "silent"
        except aiohttp.ClientConnectorError:
            return "nothing"
        except (aiohttp.ClientError, ValueError):
            return "other"
        ok = isinstance(body, dict) and isinstance(body.get("system"), dict) and "comfyui_version" in body["system"]
        return "comfyui" if ok else "other"

    async def stop_comfy(_):
        # Stop finds ComfyUI by the port it listens on, so it must first make sure that port is
        # on this machine and that ComfyUI is what answers there; otherwise it would stop
        # whichever unrelated program holds the port.
        if host_name(urlparse(comfy).netloc) not in LOOPBACK:
            return web.json_response({"ok": False, "error": f"ComfyUI at {comfy} is not on this computer, "
                                      "so SUTDio cannot stop it"}, status=409)
        who = await probe_comfyui()
        if who != "comfyui":
            why = {
                "silent": f"ComfyUI did not answer within {STOP_PROBE_S} seconds, so SUTDio cannot tell that it is "
                          "ComfyUI holding the port and did not stop anything. If ComfyUI is frozen, close its "
                          "window, or end its python process (Task Manager on Windows, kill on Linux or macOS).",
                "nothing": f"Nothing is answering at {comfy}, so there is no ComfyUI to stop.",
                "other": f"Something other than ComfyUI answers at {comfy}. SUTDio did not stop it.",
            }[who]
            return web.json_response({"ok": False, "error": why}, status=409)
        pids = comfy_pids(comfy_port(comfy))
        if not pids:
            return web.json_response({"ok": False, "error": "No ComfyUI process found on the configured port"}, status=404)
        stopped = []
        for pid in pids:
            outcome = terminate_pid(pid)
            if outcome == "denied":
                return web.json_response({"ok": False, "error": f"Not allowed to stop PID {pid}"}, status=403)
            if outcome == "stopped":
                stopped.append(pid)
        return web.json_response({"ok": True, "stopped": stopped})

    app.on_startup.append(startup)
    app.on_response_prepare.append(set_headers)
    if ui_url:  # desktop entry point: show the UI without the student typing a URL
        app.on_startup.append(open_ui)
    app.on_cleanup.append(cleanup)
    app.router.add_get("/", index)
    app.router.add_static("/static", HERE / "static")
    app.router.add_static("/docs", HERE / "docs")  # official prompt guides shown by the builder's Guide button
    app.router.add_get("/comfy/ws", ws_proxy)
    app.router.add_route("*", "/comfy/{tail:.*}", http_proxy)
    app.router.add_post("/api/log", log_run)
    app.router.add_post("/api/start-comfy", start_comfy)
    app.router.add_post("/api/stop-comfy", stop_comfy)
    return app


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8190)
    ap.add_argument("--comfy", default="http://127.0.0.1:8188")
    ap.add_argument("--comfy-dir", default=str(pathlib.Path.home() / "comfyui"), help="used by the Start ComfyUI button")
    ap.add_argument("--log", default=str(HERE / "runs.jsonl"))
    ap.add_argument("--no-browser", action="store_true", help="do not open the default browser on start")
    a = ap.parse_args()
    url = f"http://127.0.0.1:{a.port}"
    if port_state(a.port) == "studio":  # shortcut clicked twice: just show the window
        print(f"SUTDio is already running on {url}" + ("; not opening a browser" if a.no_browser
                                                       else "; opening it in the browser"))
        if not a.no_browser:
            webbrowser.open(url)
        sys.exit(0)
    # A "busy" probe result is deliberately not acted on: some Windows hosts answer or stall
    # TCP connects to ports nobody owns, so the bind, not the probe, judges port ownership.
    print(f"H3 Studio on {url}  (ComfyUI {a.comfy}, log {a.log})")
    app = make_app(a.comfy.rstrip("/"), pathlib.Path(a.comfy_dir).expanduser(),
                   pathlib.Path(a.log).expanduser(), ui_url=None if a.no_browser else url)
    try:
        web.run_app(app, host="127.0.0.1", port=a.port, print=None)
    except OSError as e:  # the port is genuinely taken: words, not a bind traceback
        sys.exit(f"Port {a.port} is already used by another program ({e}); pick another with --port")
