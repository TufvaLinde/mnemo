from conftest import REPLICATION_ARTICLE, SHARDING_ARTICLE, start_session


async def new_user(client):
    return (await client.post("/users", json={})).json()["id"]


async def test_recall_prompts_are_cached_and_recall_is_recorded(client, llm):
    uid = await new_user(client)
    sid = (await start_session(client, uid, SHARDING_ARTICLE))["id"]

    r = await client.post(f"/sessions/{sid}/sections/1/recall")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["heading"] == "Consistent hashing"
    assert len(body["questions"]) == 3 and body["recalled"] is False

    calls = sum(1 for purpose, _ in llm.calls if purpose == "recall")
    await client.post(f"/sessions/{sid}/sections/1/recall")
    assert sum(1 for purpose, _ in llm.calls if purpose == "recall") == calls

    r = await client.post(f"/sessions/{sid}/sections/1/recalled")
    assert r.status_code == 200
    sec = r.json()["sections"][1]
    assert sec["recalled"] is True and sec["status"] == "read"
    assert sec["concepts"] == ["Consistent hashing", "Virtual nodes"]

    assert (await client.post(f"/sessions/{sid}/sections/9/recall")).status_code == 404


async def test_quiz_grades_server_side_and_updates_mastery(client):
    uid = await new_user(client)
    sid = (await start_session(client, uid, SHARDING_ARTICLE))["id"]

    r = await client.post(f"/sessions/{sid}/quiz", json={"scope": "page", "positions": [0, 1], "count": 5})
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    assert len(items) == 2
    assert "answer_index" not in items[0]
    assert items[0]["concept"] == "Consistent hashing" and items[0]["section"] == "Consistent hashing"

    right = (await client.post(f"/sessions/{sid}/quiz/{items[0]['id']}/answer", json={"choice": 1})).json()
    assert right["correct"] is True and right["mastery_updates"][0]["after"] == 0.8
    wrong = (await client.post(f"/sessions/{sid}/quiz/{items[1]['id']}/answer", json={"choice": 0})).json()
    assert wrong["correct"] is False and wrong["answer_index"] == 2
    assert (await client.post(f"/sessions/{sid}/quiz/{items[1]['id']}/answer", json={"choice": 2})).status_code == 409
    assert (await client.post(f"/sessions/{sid}/answers", json={"question_id": items[0]["id"], "answer": "x"})).status_code == 400

    k = {c["name"]: c for c in (await client.get(f"/users/{uid}/knowledge")).json()["concepts"]}
    assert k["Virtual nodes"]["status"] == "gap"

    # open quiz questions never block the section-complete pacing policy
    await client.post(f"/sessions/{sid}/quiz", json={"scope": "chapter", "positions": [1], "count": 2})


async def test_applied_question_uses_planner_and_is_answerable(client, llm):
    uid = await new_user(client)
    await start_session(client, uid, REPLICATION_ARTICLE)
    sid = (await start_session(client, uid, SHARDING_ARTICLE))["id"]

    r = await client.post(f"/sessions/{sid}/applied", json={"positions": [0, 1]})
    assert r.status_code == 200, r.text
    q = r.json()["question"]
    assert q["kind"] == "apply"
    assert q["provenance"]["prior_concepts"][0]["first_seen_in"] == "Replication in practice"
    context = [p for purpose, p in llm.calls if purpose == "plan_intervention"][0]
    assert "multiple-choice quiz" in context

    ev = await client.post(f"/sessions/{sid}/answers", json={"question_id": q["id"], "answer": "Only neighbouring keys move."})
    assert ev.status_code == 200


async def test_lookup_saves_concept_and_schedules_review(client, llm):
    uid = await new_user(client)
    sid = (await start_session(client, uid, SHARDING_ARTICLE))["id"]

    r = await client.post(f"/sessions/{sid}/lookups", json={"term": "virtual nodes", "context": "Virtual nodes give each server many ring positions."})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["term"] == "Virtual nodes" and body["review_at"]

    session = (await client.get(f"/sessions/{sid}")).json()
    assert session["lookups"][0]["selected"] == "virtual nodes"

    concepts = {c["name"]: c for c in (await client.get(f"/users/{uid}/knowledge")).json()["concepts"]}
    vn = concepts["Virtual nodes"]
    assert vn["looked_up"] is True and "ring" in vn["explanation"]
    assert vn["next_review_at"] is not None

    await client.post(f"/sessions/{sid}/quiz", json={"scope": "page", "positions": [0, 1]})
    quiz_prompt = [p for purpose, p in llm.calls if purpose == "quiz"][-1]
    assert "- Virtual nodes: Each server takes many spots" in quiz_prompt
