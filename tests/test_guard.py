"""The local server's browser boundary: Host, Origin, Sec-Fetch-Site, the per-run token, and the
proxy allowlist. Each case is a request some other web page or a DNS-rebound domain could send."""
import asyncio
import pathlib
import re
import sys

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import server

TOKEN = "test-token"
AUTH = {server.TOKEN_HEADER: TOKEN}


def run(tmp_path, check, comfy="http://127.0.0.1:9"):
    async def go():
        app = server.make_app(comfy, tmp_path, tmp_path / "runs.jsonl", token=TOKEN)
        async with TestClient(TestServer(app)) as client:
            await check(client)
    asyncio.run(go())


@pytest.mark.parametrize("host,name", [
    ("127.0.0.1:8190", "127.0.0.1"), ("localhost", "localhost"), ("[::1]:8190", "::1"),
    ("LOCALHOST:8190", "localhost"), ("evil.example:8190", "evil.example"), ("", ""),
])
def test_host_name(host, name):
    assert server.host_name(host) == name


def test_page_carries_the_token_and_revalidates(tmp_path):
    async def check(client):
        r = await client.get("/")
        html = await r.text()
        assert server.STUDIO_MARKER in html
        assert re.search(r'<meta name="sutdio-token" content="test-token">', html)
        again = await client.get("/", headers={"If-None-Match": r.headers["ETag"]})
        assert again.status == 304
    run(tmp_path, check)


def test_log_needs_the_token(tmp_path):
    async def check(client):
        assert (await client.post("/api/log", json={"prompt": "x"})).status == 403
        # a text/plain POST needs no CORS preflight, so the token is what stops it
        r = await client.post("/api/log", data='{"prompt":"x"}', headers={"Content-Type": "text/plain"})
        assert r.status == 403
        assert (await client.post("/api/log", json={"prompt": "x"}, headers={server.TOKEN_HEADER: "nope"})).status == 403
        assert not (tmp_path / "runs.jsonl").exists()
        assert (await client.post("/api/log", json={"prompt": "x"}, headers=AUTH)).status == 200
        assert (tmp_path / "runs.jsonl").exists()
    run(tmp_path, check)


def test_process_control_needs_the_token(tmp_path, monkeypatch):
    def boom(*a, **k):
        raise AssertionError("process control ran without the token")
    monkeypatch.setattr(server, "comfy_pids", boom)
    monkeypatch.setattr(server, "comfy_launch", boom)

    async def check(client):
        assert (await client.post("/api/stop-comfy")).status == 403
        assert (await client.post("/api/start-comfy")).status == 403
    run(tmp_path, check)


@pytest.mark.parametrize("path,method", [
    ("/", "GET"), ("/api/log", "POST"), ("/api/stop-comfy", "POST"), ("/comfy/queue", "GET"),
])
def test_foreign_origin_is_refused_even_with_the_token(tmp_path, path, method):
    async def check(client):
        for origin in ("http://evil.example", "null", "http://127.0.0.1:8190@evil.example"):
            r = await client.request(method, path, headers={**AUTH, "Origin": origin}, json={})
            assert r.status == 403, origin
    run(tmp_path, check)


def test_same_origin_header_is_accepted(tmp_path):
    async def check(client):
        origin = f"http://127.0.0.1:{client.port}"
        r = await client.post("/api/log", json={}, headers={**AUTH, "Origin": origin})
        assert r.status == 200
    run(tmp_path, check)


def test_rebound_host_is_refused(tmp_path):
    async def check(client):
        for path in ("/", "/static/app.js", "/comfy/queue"):
            r = await client.get(path, headers={"Host": "evil.example:8190"})
            assert r.status == 403, path
    run(tmp_path, check)


def test_cross_site_fetch_metadata_is_refused_on_api_and_proxy(tmp_path):
    async def check(client):
        r = await client.get("/comfy/view?filename=a.png", headers={"Sec-Fetch-Site": "cross-site"})
        assert r.status == 403
        r = await client.get("/comfy/queue", headers={"Sec-Fetch-Site": "same-site"})
        assert r.status == 403
        # a link from elsewhere may still open the app itself
        assert (await client.get("/", headers={"Sec-Fetch-Site": "cross-site"})).status == 200
    run(tmp_path, check)


def test_websocket_needs_the_token_and_own_origin(tmp_path):
    async def check(client):
        r = await client.get("/comfy/ws?clientId=a", headers={"Upgrade": "websocket", "Connection": "Upgrade"})
        assert r.status == 403
        r = await client.get(f"/comfy/ws?clientId=a&token={TOKEN}",
                             headers={"Origin": "http://evil.example", "Upgrade": "websocket", "Connection": "Upgrade"})
        assert r.status == 403
    run(tmp_path, check)


def test_websocket_token_is_not_forwarded_to_comfyui(tmp_path):
    seen = {}

    async def upstream_ws(request):
        seen.update(request.query)
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        await ws.close()
        return ws

    async def go():
        up = web.Application()
        up.router.add_get("/ws", upstream_ws)
        async with TestServer(up) as up_srv:
            app = server.make_app(f"http://127.0.0.1:{up_srv.port}", tmp_path, tmp_path / "runs.jsonl", token=TOKEN)
            async with TestClient(TestServer(app)) as client:
                ws = await client.ws_connect(f"/comfy/ws?clientId=abc&token={TOKEN}")
                await ws.receive()
                await ws.close()
    asyncio.run(go())
    assert seen == {"clientId": "abc"}


@pytest.mark.parametrize("method,tail", [
    ("GET", "userdata/secret.json"), ("POST", "userdata/x"), ("GET", "api/extensions"),
    ("DELETE", "queue"), ("PUT", "prompt"), ("POST", "view"), ("GET", "history/../../x"),
])
def test_proxy_refuses_routes_the_ui_does_not_use(tmp_path, method, tail):
    async def check(client):
        r = await client.request(method, "/comfy/" + tail, headers=AUTH)
        assert r.status == 404
    run(tmp_path, check)


@pytest.mark.parametrize("method,tail", [
    ("GET", "view?filename=a.png"), ("GET", "system_stats"), ("GET", "queue"), ("GET", "object_info/KSampler"),
    ("GET", "history/1b2c-3d"), ("POST", "prompt"), ("POST", "queue"), ("POST", "interrupt"),
    ("POST", "free"), ("POST", "upload/image"),
])
def test_proxy_forwards_the_routes_the_ui_uses(tmp_path, method, tail):
    async def check(client):
        r = await client.request(method, "/comfy/" + tail, headers=AUTH)
        assert r.status == 502          # allowed through; nothing listens on the fake ComfyUI port
    run(tmp_path, check)


def test_app_pages_run_only_their_own_script(tmp_path):
    async def check(client):
        for path in ("/", "/static/app.js", "/docs/usage.md"):
            r = await client.get(path)
            csp = r.headers["Content-Security-Policy"]
            assert "script-src 'self'" in csp and "'unsafe-inline'" not in csp.split("script-src")[1].split(";")[0], path
            assert "object-src 'none'" in csp and "frame-ancestors 'none'" in csp
            assert r.headers["X-Content-Type-Options"] == "nosniff"
    run(tmp_path, check)


def test_comfyui_html_is_sandboxed_under_the_app_origin(tmp_path):
    async def view(_):
        return web.Response(text="<script>parent.postMessage('owned','*')</script>", content_type="text/html")

    async def go():
        up = web.Application()
        up.router.add_get("/view", view)
        async with TestServer(up) as up_srv:
            app = server.make_app(f"http://127.0.0.1:{up_srv.port}", tmp_path, tmp_path / "runs.jsonl", token=TOKEN)
            async with TestClient(TestServer(app)) as client:
                r = await client.get("/comfy/view?filename=x.png")
                assert r.status == 200
                assert r.headers["Content-Security-Policy"].startswith("sandbox;")
                assert "script-src" not in r.headers["Content-Security-Policy"]   # default-src 'none' covers scripts
                assert r.headers["X-Content-Type-Options"] == "nosniff"
    asyncio.run(go())
