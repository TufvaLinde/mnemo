from conftest import REPLICATION_ARTICLE, SHARDING_ARTICLE, default_planner, start_session


async def new_user(client, **prefs):
    r = await client.post("/users", json={"learning_goals": ["distributed systems"]})
    uid = r.json()["id"]
    if prefs:
        await client.patch(f"/users/{uid}/preferences", json=prefs)
    return uid


async def seed_replication_history(client, uid):
    session = await start_session(client, uid, REPLICATION_ARTICLE)
    assert session["sections"][0]["analysis_status"] == "done"
    return session


async def test_full_loop_with_memory_external_context_and_follow_up(client, llm):
    uid = await new_user(client)
    await seed_replication_history(client, uid)

    session = await start_session(client, uid, SHARDING_ARTICLE)
    sid = session["id"]
    assert [s["heading"] for s in session["sections"]] == ["Introduction", "Consistent hashing"]
    assert all(s["analysis_status"] == "done" for s in session["sections"])
    assert session["sections"][1]["concepts"] == ["Consistent hashing", "Virtual nodes"]

    r = await client.post(f"/sessions/{sid}/intervene", json={"trigger": "section_complete", "section_position": 1})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["action"] == "apply"
    q = body["question"]
    assert q["concepts"][0]["name"] == "Consistent hashing"

    prov = q["provenance"]
    assert prov["article"]["section"] == "Consistent hashing"
    assert prov["knowledge_provider"] == {"provider": "mock", "live": False}
    assert len(prov["external"]) == 1
    assert prov["external"][0]["live"] is False and prov["external"][0]["provider"] == "mock"
    assert all("invented" not in e["ref"] for e in prov["external"])
    assert prov["prior_concepts"][0]["first_seen_in"] == "Replication in practice"

    kinds = [t["kind"] for t in body["trace"]]
    assert "memory" in kinds and "external" in kinds and "provenance" in kinds
    planner_context = next(p for purpose, p in llm.calls if purpose == "plan_intervention")
    assert "Leader-follower replication" in planner_context

    r = await client.post(f"/sessions/{sid}/answers", json={"question_id": q["id"], "answer": "Only the keys next to the new node move, unlike replication."})
    assert r.status_code == 200, r.text
    ev = r.json()
    assert ev["verdict"] == "partially_correct"
    assert ev["missing_concepts"] == ["Virtual nodes"]
    assert 0.4 < ev["score"] < 0.7
    updates = {u["concept"]: u for u in ev["mastery_updates"]}
    assert set(updates) == {"Consistent hashing", "Virtual nodes"}
    assert updates["Virtual nodes"]["after"] == 0.2
    follow = ev["follow_up"]
    assert follow["kind"] == "follow_up" and follow["parent_question_id"] == q["id"]
    assert follow["concepts"][0]["name"] == "Virtual nodes"

    r = await client.post(f"/sessions/{sid}/answers", json={"question_id": q["id"], "answer": "again"})
    assert r.status_code == 409

    r = await client.post(f"/sessions/{sid}/answers", json={"question_id": follow["id"], "answer": "One position each gives uneven arcs; virtual nodes give many positions."})
    ev2 = r.json()
    assert ev2["follow_up"] is None
    vn = next(u for u in ev2["mastery_updates"] if u["concept"] == "Virtual nodes")
    assert vn["before"] == 0.2 and vn["after"] > 0.4

    k = (await client.get(f"/users/{uid}/knowledge")).json()
    by_name = {c["name"]: c for c in k["concepts"]}
    assert by_name["Consistent hashing"]["status"] == "learning"
    assert by_name["Consistent hashing"]["missing_points"] == ["Virtual nodes spread load"]
    assert by_name["Leader-follower replication"]["status"] == "new"
    assert any(r["relation"] == "contrasts_with" for r in k["relations"])
    assert k["summary"]["assessed"] == 2

    state = (await client.get(f"/sessions/{sid}")).json()
    assert [q["status"] for q in state["questions"]] == ["answered", "answered"]
    assert state["questions"][0]["attempts"][0]["verdict"] == "partially_correct"


async def test_policy_respects_pacing_and_open_questions(client):
    uid = await new_user(client, intervention_frequency="off")
    sid = (await start_session(client, uid, SHARDING_ARTICLE))["id"]
    r = (await client.post(f"/sessions/{sid}/intervene", json={"trigger": "section_complete", "section_position": 1})).json()
    assert r["action"] == "continue" and r["question"] is None
    assert "only asks when you request" in r["rationale"]

    r = (await client.post(f"/sessions/{sid}/intervene", json={"trigger": "user_request", "section_position": 1})).json()
    assert r["question"] is not None

    await client.patch(f"/users/{uid}/preferences", json={"intervention_frequency": "eager"})
    r = (await client.post(f"/sessions/{sid}/intervene", json={"trigger": "section_complete", "section_position": 1})).json()
    assert r["action"] == "continue" and "unanswered" in r["rationale"]


async def test_thin_sections_do_not_interrupt(client):
    uid = await new_user(client)
    sid = (await start_session(client, uid, SHARDING_ARTICLE))["id"]
    r = (await client.post(f"/sessions/{sid}/intervene", json={"trigger": "section_complete", "section_position": 0})).json()
    assert r["action"] == "continue"


async def test_duplicate_question_is_rejected_once(client, llm):
    uid = await new_user(client)
    sid = (await start_session(client, uid, SHARDING_ARTICLE))["id"]
    first = (await client.post(f"/sessions/{sid}/intervene", json={"trigger": "user_request", "section_position": 1})).json()
    await client.post(f"/sessions/{sid}/questions/{first['question']['id']}/dismiss")

    calls = {"n": 0}
    base = default_planner()
    alt = default_planner("Explain what happens to load distribution when a server with one ring position fails.")

    def planner(system, messages, tools):
        rejected = any(
            isinstance(m["content"], list) and any("Rejected" in str(b.get("content", "")) for b in m["content"])
            for m in messages if m["role"] == "user"
        )
        calls["n"] += 1
        return (alt if rejected else base)(system, messages, tools)

    llm.on_tools("plan_intervention", planner)
    second = (await client.post(f"/sessions/{sid}/intervene", json={"trigger": "user_request", "section_position": 1})).json()
    assert second["question"]["text"].startswith("Explain what happens")
    assert any(t["kind"] == "dedupe" for t in second["trace"])


async def test_session_resumes_for_same_url(client):
    uid = await new_user(client)
    first = await start_session(client, uid, SHARDING_ARTICLE)
    r = await client.post("/sessions", json={"user_id": uid, "source_url": SHARDING_ARTICLE["url"], "source_title": "x"})
    assert r.json()["id"] == first["id"] and r.json()["resumed"] is True


async def test_llm_unavailable_maps_to_503(client, llm):
    from mnemo.llm import LLMUnavailable

    def boom(*_):
        raise LLMUnavailable("no key")

    llm.on_tools("plan_intervention", boom)
    uid = await new_user(client)
    sid = (await start_session(client, uid, SHARDING_ARTICLE))["id"]
    r = await client.post(f"/sessions/{sid}/intervene", json={"trigger": "user_request", "section_position": 1})
    assert r.status_code == 503


async def test_same_article_concepts_are_not_reported_as_earlier_learning(client, llm):
    from conftest import default_planner

    base = default_planner()

    def planner(system, messages, tools):
        out = base(system, messages, tools)
        for call in out["calls"]:
            if call["name"] == "propose_intervention":
                call["input"]["prior_concepts_used"] = ["Virtual nodes", "Leader-follower replication"]
        return out

    llm.on_tools("plan_intervention", planner)
    uid = await new_user(client)
    sid = (await start_session(client, uid, SHARDING_ARTICLE))["id"]
    body = (await client.post(f"/sessions/{sid}/intervene", json={"trigger": "user_request", "section_position": 1})).json()
    assert body["question"]["provenance"]["prior_concepts"] == []
    assert not any(t["kind"] == "memory" and t["label"].startswith("Found connections") for t in body["trace"])
