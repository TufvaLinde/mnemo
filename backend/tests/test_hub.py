import asyncio

from sqlalchemy import select

from conftest import SHARDING_ARTICLE, make_settings, start_session
from mnemo.app import create_app
from mnemo.models import Card
from mnemo.nexla.mock import MockKnowledgeProvider


async def test_lookup_and_applied_questions_become_cards(client):
    uid = (await client.post("/users", json={})).json()["id"]
    sid = (await start_session(client, uid, SHARDING_ARTICLE))["id"]
    await client.post(f"/sessions/{sid}/lookups", json={"term": "virtual nodes", "context": "Virtual nodes give each server many positions."})
    q = (await client.post(f"/sessions/{sid}/applied", json={"positions": [0, 1]})).json()["question"]
    await client.post(f"/sessions/{sid}/questions/{q['id']}/dismiss")
    cards = (await client.get("/cards", params={"user_id": uid})).json()
    assert cards["by_source"] == {"lookup": 1, "reading_applied": 1}
    assert cards["due"] == 0
    assert any("Virtual nodes" in c["question"] for c in cards["upcoming"])


async def test_capture_extracts_cards_and_dedupes(client):
    uid = (await client.post("/users", json={})).json()["id"]
    body = {"session_key": "s1", "event_id": "e1", "project": "mnemo", "transcript": "User: how does FSRS work?\nAssistant: ...", "user_id": uid}
    r = await client.post("/capture", json=body)
    assert r.status_code == 202 and r.json()["status"] == "pending"
    for _ in range(20):
        cards = (await client.get("/cards", params={"user_id": uid})).json()
        if cards["captures"] and cards["captures"][0]["status"] != "pending":
            break
        await asyncio.sleep(0.05)
    assert cards["captures"][0]["status"] == "done" and cards["by_source"] == {"conversation": 1}
    assert (await client.post("/capture", json=body)).json()["duplicate"] is True

    skip = await client.post("/capture", json={**body, "event_id": "e2", "transcript": "User: fix typo"})
    await asyncio.sleep(0.1)
    statuses = {c["id"]: c["status"] for c in (await client.get("/cards", params={"user_id": uid})).json()["captures"]}
    assert statuses[skip.json()["id"]] == "skipped"

    k = {c["name"]: c for c in (await client.get(f"/users/{uid}/knowledge")).json()["concepts"]}
    assert "FSRS" in k


async def test_keys_mode_isolates_users(tmp_path, llm):
    import httpx

    app = create_app(make_settings(tmp_path, auth_mode="keys"), llm=llm, knowledge=MockKnowledgeProvider())
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            a = (await c.post("/users", json={})).json()
            b = (await c.post("/users", json={})).json()
            assert a["api_key"].startswith("mn_")
            ha, hb = {"Authorization": f"Bearer {a['api_key']}"}, {"Authorization": f"Bearer {b['api_key']}"}

            assert (await c.get("/me")).status_code == 401
            assert (await c.get("/me", headers=ha)).json()["id"] == a["id"]
            assert "api_key" not in (await c.get("/me", headers=ha)).json() or (await c.get("/me", headers=ha)).json()["api_key"] is None

            s = (await c.post("/sessions", headers=ha, json={"user_id": a["id"], "source_url": "https://e.org/x", "source_title": "X"})).json()
            assert (await c.get(f"/sessions/{s['id']}", headers=ha)).status_code == 200
            assert (await c.get(f"/sessions/{s['id']}", headers=hb)).status_code == 404
            assert (await c.post("/sessions", headers=hb, json={"user_id": a["id"], "source_url": "https://e.org/y", "source_title": "Y"})).status_code == 404
            assert (await c.get(f"/users/{a['id']}/knowledge", headers=hb)).status_code == 404

            await c.post("/capture", headers=hb, json={"session_key": "s", "event_id": "e", "transcript": "User: how does FSRS work?"})
            await asyncio.sleep(0.1)
            assert (await c.get("/cards", headers=ha)).json()["total"] == 0
            assert (await c.get("/cards", headers=hb)).json()["total"] == 1

            assert (await c.post("/tick")).status_code == 403
            assert (await c.post("/telegram/webhook", json={})).status_code == 403
