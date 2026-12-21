"""Resource limits: uploads stream through capped, the server's own endpoints take small bodies,
WebSocket frames are bounded, and a ComfyUI that stops answering does not hold a request."""
import asyncio
import pathlib
import sys

import aiohttp
import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import server

TOKEN = "t"
AUTH = {server.TOKEN_HEADER: TOKEN}


def with_upstream(tmp_path, routes, check):
    async def go():
        up = web.Application(client_max_size=64 * 1024 ** 2)
        for method, path, handler in routes:
            up.router.add_route(method, path, handler)
        async with TestServer(up) as up_srv:
            app = server.make_app(f"http://127.0.0.1:{up_srv.port}", tmp_path, tmp_path / "runs.jsonl", token=TOKEN)
            async with TestClient(TestServer(app)) as client:
                await check(client)
    asyncio.run(go())


def test_an_upload_streams_through_whole(tmp_path):
    got = {}

    async def upload(request):
        got["body"] = await request.read()
        return web.json_response({"name": "x.png"})

    body = bytes(range(256)) * 12000                       # about 3 MB
    async def check(client):
        r = await client.post("/comfy/upload/image", data=body, headers={**AUTH, "Content-Type": "application/octet-stream"})
        assert r.status == 200
    with_upstream(tmp_path, [("POST", "/upload/image", upload)], check)
    assert got["body"] == body


def test_an_upload_over_the_cap_is_refused(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "MAX_UPLOAD", 1000)
    reached = []

    async def upload(request):
        reached.append(len(await request.read()))
        return web.json_response({})

    async def check(client):
        r = await client.post("/comfy/upload/image", data=b"x" * 5000, headers=AUTH)       # with a length: refused at once
        assert r.status == 413

        async def chunks():                                                                   # no length: refused as it streams
            for _ in range(10):
                yield b"y" * 500
        r = await client.post("/comfy/upload/image", data=chunks(), headers=AUTH)
        assert r.status == 413
    with_upstream(tmp_path, [("POST", "/upload/image", upload)], check)
    assert all(n <= 1000 for n in reached)                                                    # never the whole oversize body


def test_own_endpoints_take_small_bodies_only(tmp_path):
    async def check(client):
        r = await client.post("/api/log", data=b"{" + b" " * (server.MAX_OWN_BODY + 10) + b"}",
                              headers={**AUTH, "Content-Type": "application/json"})
        assert r.status == 413
        assert not (tmp_path / "runs.jsonl").exists()
    with_upstream(tmp_path, [], check)


def test_a_silent_comfyui_times_out(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "PROXY_READ_S", 0.3)

    async def stuck(_):
        await asyncio.sleep(3)
        return web.json_response({})

    async def check(client):
        r = await client.get("/comfy/system_stats", headers=AUTH)
        assert r.status == 504
    with_upstream(tmp_path, [("GET", "/system_stats", stuck)], check)


def test_websocket_frames_are_bounded(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "WS_FROM_PAGE", 1000)
    seen = []

    async def ws(request):
        sock = web.WebSocketResponse()
        await sock.prepare(request)
        async for msg in sock:
            seen.append(len(msg.data))
        return sock

    async def check(client):
        sock = await client.ws_connect(f"/comfy/ws?clientId=a&token={TOKEN}")
        await sock.send_str("small")
        await sock.send_str("z" * 5000)
        msg = await sock.receive(timeout=5)
        assert msg.type in (aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.CLOSED, aiohttp.WSMsgType.CLOSING)
        assert sock.close_code == aiohttp.WSCloseCode.MESSAGE_TOO_BIG
    with_upstream(tmp_path, [("GET", "/ws", ws)], check)
    assert 5000 not in seen


def test_an_answer_that_stalls_midway_ends_cleanly(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "PROXY_READ_S", 0.3)

    async def half(request):
        resp = web.StreamResponse(headers={"Content-Type": "image/png"})
        await resp.prepare(request)
        await resp.write(b"first part")
        await asyncio.sleep(3)
        await resp.write(b"never sent")
        return resp

    async def check(client):
        async def fetch():
            r = await client.get("/comfy/view?filename=a.png&type=output", headers=AUTH)
            assert r.status == 200
            try:
                return await r.read()
            except aiohttp.ClientPayloadError:  # the end of a cut-off answer may show as an error
                return b"first part"
        body = await asyncio.wait_for(fetch(), 10)  # a proxy that waits on a stalled answer fails here, not hangs
        assert body.startswith(b"first part") and b"never sent" not in body
    with_upstream(tmp_path, [("GET", "/view", half)], check)
