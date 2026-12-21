"""The run log: only run records go in, the reply does not reveal the path, and the file is
readable by its owner alone."""
import asyncio
import json
import os
import pathlib
import re
import stat
import sys

import pytest
from aiohttp.test_utils import TestClient, TestServer

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import server

ROOT = pathlib.Path(__file__).resolve().parents[1]
AUTH = {server.TOKEN_HEADER: "t", "Content-Type": "application/json"}
RECORD = {
    "prompt_id": "a1b2", "status": "done", "error": "", "mode": "t2i", "video_mode": None,
    "prompt": "a teapot, «soft light»", "seed": 42, "prompt_source": "raw", "settings": "1024×1024 · 6 steps",
    "model": "m.safetensors", "loras": ["turbo @0.38"], "run_info": "", "inputs": ["i2i:photo.png"],
    "outputs": ["h3studio/img_00001_.png"], "seconds": "12.5",
    "graph": {"1": {"class_type": "UNETLoader", "inputs": {"unet_name": "m.safetensors"}}},
}


def post_all(log, bodies):
    async def go():
        app = server.make_app("http://127.0.0.1:9", log.parent, log, token="t")
        async with TestClient(TestServer(app)) as client:
            out = []
            for body in bodies:
                r = await client.post("/api/log", data=body if isinstance(body, (str, bytes)) else json.dumps(body), headers=AUTH)
                out.append((r.status, await r.json()))
            return out
    return asyncio.run(go())


def test_a_run_record_is_logged_and_the_reply_has_no_path(tmp_path):
    log = tmp_path / "runs.jsonl"
    [(status, reply)] = post_all(log, [RECORD])
    assert status == 200 and reply == {"ok": True}
    raw = log.read_bytes()
    assert raw.endswith(b"\n") and b"\r\n" not in raw
    rec = json.loads(raw.decode("utf-8"))
    assert {k: v for k, v in rec.items() if k != "logged"} == RECORD
    assert re.fullmatch(r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d", rec["logged"])


@pytest.mark.parametrize("body, why", [
    ("not json", "not JSON"),
    ("[1, 2]", "JSON object"),
    ('"text"', "JSON object"),
    ("42", "JSON object"),
    ("null", "JSON object"),
    ({"prompt": "x", "logged": "1999-01-01 00:00:00"}, "'logged'"),
    ({"prompt": "x", "note": "anything"}, "'note'"),
    ({"seed": "42"}, "'seed'"),
    ({"seed": True}, "'seed'"),
    ({"prompt": ["x"]}, "'prompt'"),
    ({"loras": "turbo"}, "'loras'"),
    ({"inputs": ["a", 3]}, "'inputs'"),
    ({"graph": "{}"}, "'graph'"),
])
def test_anything_but_a_run_record_is_refused_and_not_written(tmp_path, body, why):
    log = tmp_path / "runs.jsonl"
    [(status, reply)] = post_all(log, [body])
    assert status == 400 and why in reply["error"]
    assert not log.exists()


def test_partial_records_and_nulls_are_kept(tmp_path):
    log = tmp_path / "runs.jsonl"
    replies = post_all(log, [{}, {"prompt": "ci smoke", "mode": "t2i"}, {"model": None, "seed": 1.0}])
    assert [s for s, _ in replies] == [200, 200, 200]
    assert len(log.read_text(encoding="utf-8").splitlines()) == 3


@pytest.mark.skipif(os.name == "nt", reason="POSIX permission bits")
def test_the_log_is_private_to_its_owner(tmp_path):
    new = tmp_path / "new" / "runs.jsonl"
    post_all(new, [RECORD])
    assert stat.S_IMODE(new.stat().st_mode) == 0o600

    old = tmp_path / "old.jsonl"
    old.write_text('{"prompt": "earlier"}\n', encoding="utf-8")
    old.chmod(0o664)                                   # what the umask gave logs before this
    post_all(old, [RECORD])
    assert stat.S_IMODE(old.stat().st_mode) == 0o600
    assert len(old.read_text(encoding="utf-8").splitlines()) == 2


def test_every_field_the_page_logs_is_one_the_server_takes():
    js = (ROOT / "static" / "app.js").read_text(encoding="utf-8")
    start = js.index("prompt_id: run.id")              # the record finish() logs for each run
    body = js[start:js.index("graph: run.graph", start) + len("graph: run.graph")]
    sent = set(re.findall(r"(?:^|,)\s*(\w+)\s*(?=[:,]|$)", body))   # `key: value` and shorthand `key,`
    assert {"prompt_id", "status", "graph"} <= sent, sent        # the reading found the record
    assert sent and sent <= set(server.RUN_FIELDS), sent - set(server.RUN_FIELDS)
