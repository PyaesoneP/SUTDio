"""Stop ComfyUI ends processes only when ComfyUI is what answers on its port, on this computer."""
import asyncio
import pathlib
import sys

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import server

TOKEN = "t"
AUTH = {server.TOKEN_HEADER: TOKEN}
COMFY_STATS = {"system": {"os": "linux", "comfyui_version": "0.46.0"}, "devices": []}


@pytest.fixture
def killed(monkeypatch):
    out = []
    monkeypatch.setattr(server, "comfy_pids", lambda port: [4711])
    monkeypatch.setattr(server, "terminate_pid", lambda pid: out.append(pid) or "stopped")
    return out


def stop_with_upstream(tmp_path, handler):
    """POST /api/stop-comfy with a fake program on ComfyUI's port; handler None means nothing listens."""
    async def go():
        up = web.Application()
        if handler:
            up.router.add_get("/system_stats", handler)
        async with TestServer(up) as up_srv:
            port = up_srv.port
            if not handler:
                await up_srv.close()
            app = server.make_app(f"http://127.0.0.1:{port}", tmp_path, tmp_path / "runs.jsonl", token=TOKEN)
            async with TestClient(TestServer(app)) as client:
                r = await client.post("/api/stop-comfy", headers=AUTH)
                return r.status, await r.json()
    return asyncio.run(go())


def test_stops_comfyui(tmp_path, killed):
    async def stats(_):
        return web.json_response(COMFY_STATS)
    status, body = stop_with_upstream(tmp_path, stats)
    assert (status, body) == (200, {"ok": True, "stopped": [4711]})
    assert killed == [4711]


@pytest.mark.parametrize("reply", [
    lambda: web.Response(text="<html>some other web app</html>", content_type="text/html"),
    lambda: web.json_response({"system": {"os": "linux"}}),         # JSON, but not ComfyUI's
    lambda: web.json_response([1, 2, 3]),
    lambda: web.Response(status=404),
])
def test_leaves_another_program_on_the_port_alone(tmp_path, killed, reply):
    async def stats(_):
        return reply()
    status, body = stop_with_upstream(tmp_path, stats)
    assert status == 409 and not body["ok"]
    assert killed == []


def test_leaves_the_port_alone_when_nothing_answers(tmp_path, killed):
    status, _ = stop_with_upstream(tmp_path, None)
    assert status == 409
    assert killed == []


def test_refuses_a_comfyui_on_another_computer(tmp_path, killed):
    async def go():
        app = server.make_app("http://192.168.1.20:8188", tmp_path, tmp_path / "runs.jsonl", token=TOKEN)
        async with TestClient(TestServer(app)) as client:
            r = await client.post("/api/stop-comfy", headers=AUTH)
            return r.status
    assert asyncio.run(go()) == 409
    assert killed == []


def test_a_silent_port_is_left_alone_with_a_way_out(tmp_path, killed, monkeypatch):
    monkeypatch.setattr(server, "STOP_PROBE_S", 0.2)

    async def frozen(_):
        await asyncio.sleep(2)
        return web.json_response(COMFY_STATS)
    status, body = stop_with_upstream(tmp_path, frozen)
    assert status == 409 and killed == []
    assert "did not answer within 0.2 seconds" in body["error"] and "frozen" in body["error"]


def test_each_refusal_says_why(tmp_path, killed):
    async def other(_):
        return web.Response(text="<html>another app</html>", content_type="text/html")
    assert "Something other than ComfyUI" in stop_with_upstream(tmp_path, other)[1]["error"]
    assert "Nothing is answering" in stop_with_upstream(tmp_path, None)[1]["error"]
