import json
import re
from typing import Any

import httpx
import pytest

from mnemo.app import create_app
from mnemo.config import Settings
from mnemo.llm.scripted import ScriptedProvider
from mnemo.nexla.mock import MockKnowledgeProvider

REPLICATION_ARTICLE = {
    "title": "Replication in practice",
    "url": "https://example.org/replication",
    "sections": [
        {
            "heading": "Leader-follower replication",
            "content": "In leader-follower replication every write goes to a leader which ships its log to followers. " * 6,
        }
    ],
}

SHARDING_ARTICLE = {
    "title": "Scaling writes with sharding",
    "url": "https://example.org/sharding",
    "sections": [
        {"heading": "Introduction", "content": "This article explains sharding."},
        {
            "heading": "Consistent hashing",
            "content": (
                "Consistent hashing places nodes and keys on a ring. A key belongs to the next node clockwise. "
                "When a node joins only neighbouring keys move. Virtual nodes give each server many ring positions "
                "so load stays even. Sharding splits data, unlike replication which copies it. "
            )
            * 3,
        },
    ],
}


def _section_heading(prompt: str) -> str:
    m = re.search(r"Section \d+: (.+)", prompt)
    return m.group(1).strip() if m else ""


def analysis_for(heading: str) -> dict[str, Any]:
    if heading == "Leader-follower replication":
        return {
            "summary": "Writes go to a leader and are copied to followers.",
            "main_topics": ["replication"],
            "difficulty": "introductory",
            "testworthy": True,
            "concepts": [
                {"name": "Leader-follower replication", "description": "Copying data from a leader to followers.", "definition": "Writes go to a leader which ships its log to followers.", "importance": 0.9, "examples": [], "applications": []}
            ],
            "relations": [],
        }
    if heading == "Consistent hashing":
        return {
            "summary": "Keys and nodes share a hash ring; virtual nodes balance load.",
            "main_topics": ["partitioning"],
            "difficulty": "intermediate",
            "testworthy": True,
            "concepts": [
                {"name": "Consistent hashing", "description": "Ring-based key placement.", "definition": "Keys map to the next node clockwise on a ring.", "importance": 0.95, "examples": [], "applications": ["sharding"]},
                {"name": "Virtual nodes", "description": "Many ring positions per server.", "definition": "Each server owns many ring positions.", "importance": 0.7, "examples": [], "applications": []},
            ],
            "relations": [
                {"from_concept": "Consistent hashing", "to_concept": "Leader-follower replication", "relation": "contrasts_with", "evidence": "Sharding splits data, unlike replication which copies it."},
                {"from_concept": "Virtual nodes", "to_concept": "Consistent hashing", "relation": "part_of", "evidence": "Virtual nodes give each server many ring positions."},
            ],
        }
    return {"summary": "Intro.", "main_topics": [], "difficulty": "introductory", "testworthy": False, "concepts": [], "relations": []}


def _tool_results(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for m in messages:
        if m["role"] == "user" and isinstance(m["content"], list):
            out.extend(b for b in m["content"] if b.get("type") == "tool_result")
    return out


def default_planner(question_text: str = "How does consistent hashing differ from leader-follower replication when a node is added?"):
    def handler(system, messages, tools):
        results = _tool_results(messages)
        if not results:
            return {"calls": [
                {"name": "get_learner_history", "input": {"concepts": ["Leader-follower replication"]}},
                {"name": "search_external_knowledge", "input": {"query": "replication versus partitioning consistent hashing"}},
            ]}
        search = next((json.loads(r["content"]) for r in results if '"results"' in r["content"]), None)
        retrieved = [json.loads(r["content"]) for r in results if '"content"' in r["content"] and '"results"' not in r["content"]]
        if not retrieved and search and search["results"]:
            return {"calls": [{"name": "retrieve_reference_material", "input": {"ref": search["results"][0]["ref"]}}]}
        ref = retrieved[0]["ref"] if retrieved else None
        return {"calls": [{"name": "propose_intervention", "input": {
            "action": "apply",
            "rationale": "Builds on replication learned earlier.",
            "question": question_text,
            "target_concepts": ["Consistent hashing"],
            "rubric": {
                "key_points": [
                    {"point": "Only keys in the neighbouring arc move", "concept": "Consistent hashing", "essential": True},
                    {"point": "Virtual nodes spread load", "concept": "Virtual nodes", "essential": True},
                ],
                "misconceptions_to_watch": ["Thinking sharding copies data"],
                "application_criteria": "Explains what moves when a node joins",
            },
            "used_external_refs": ([ref] if ref else []) + ["mock:invented-source:99"],
            "prior_concepts_used": ["Leader-follower replication"],
        }}]}

    return handler


def partial_evaluation(system, prompt, schema):
    if "Follow-up" in prompt or "Earlier in this exchange" in prompt:
        return {
            "verdict": "correct", "criteria": [{"criterion": c, "score": 4, "evidence": "clear"} for c in ("correctness", "completeness", "relationships", "application")],
            "covered_points": ["Virtual nodes spread load"], "missing_points": [], "missing_concepts": [], "misconceptions": [],
            "feedback": "Exactly.", "follow_up_needed": False, "follow_up_question": "", "follow_up_targets": [],
            "concept_judgements": [{"concept": "Virtual nodes", "demonstrated": "strong", "misconception": ""}],
        }
    return {
        "verdict": "partially_correct",
        "criteria": [
            {"criterion": "correctness", "score": 3, "evidence": "Correct that only some keys move."},
            {"criterion": "completeness", "score": 1, "evidence": "No mention of virtual nodes."},
            {"criterion": "relationships", "score": 2, "evidence": "Contrasts with replication briefly."},
            {"criterion": "application", "score": 2, "evidence": "Partially applies to node addition."},
        ],
        "covered_points": ["Only keys in the neighbouring arc move"],
        "missing_points": ["Virtual nodes spread load"],
        "missing_concepts": ["Virtual nodes"],
        "misconceptions": [],
        "feedback": "Good on key movement; you did not mention how load stays balanced.",
        "follow_up_needed": True,
        "follow_up_question": "Why would a ring with one position per server still end up unbalanced, and what fixes it?",
        "follow_up_targets": ["Virtual nodes"],
        "concept_judgements": [{"concept": "Consistent hashing", "demonstrated": "partial", "misconception": ""}],
    }


def scripted_quiz(system, prompt, schema):
    return {"items": [
        {"question": "When a node joins a consistent-hashing ring, which keys move?",
         "options": ["All keys", "Only keys in the neighbouring arc", "No keys", "Keys on the leader"],
         "answer_index": 1, "explanation": "Only the arc the new node takes over changes owner.", "concept": "Consistent hashing"},
        {"question": "What do virtual nodes improve?",
         "options": ["Durability", "Write latency", "Load balance", "Consistency"],
         "answer_index": 2, "explanation": "Many ring positions per server even out the arcs.", "concept": "Virtual nodes"},
        {"question": "Broken item", "options": ["only one"], "answer_index": 3, "explanation": "", "concept": ""},
    ]}


def scripted_capture(system, prompt, schema):
    if "fix typo" in prompt:
        return {"worth_remembering": False, "title": "Typo fix", "summary": "", "topics": [], "insights": [], "cards": []}
    return {
        "worth_remembering": True, "title": "FSRS scheduling", "summary": "Added FSRS-6 to mnemo.",
        "topics": ["FSRS"],
        "insights": [{"concept": "FSRS", "explanation": "Schedules reviews from stability and difficulty.", "importance": "high"}],
        "cards": [{"question": "What two memory variables does FSRS track per card?", "answer": "Stability and difficulty.", "concept": "FSRS"}],
    }


@pytest.fixture
def llm() -> ScriptedProvider:
    p = ScriptedProvider()
    p.on_structured("analyze_section", lambda system, prompt, schema: analysis_for(_section_heading(prompt)))
    p.on_tools("plan_intervention", default_planner())
    p.on_structured("evaluate_answer", partial_evaluation)
    p.on_structured("recall", lambda system, prompt, schema: {"items": [
        {"question": "What is consistent hashing?", "answer": "Nodes and keys share a hash ring; a key belongs to the next node clockwise."},
        {"question": "What happens to keys when a node joins?", "answer": "Only keys in its neighbouring arc move."},
        {"question": "Why do virtual nodes help?", "answer": "Many ring positions per server even out the load."},
    ]})
    p.on_structured("grade_card", lambda system, prompt, schema: {"rating": "good" if "ring" in prompt.split("Learner's answer")[-1] else "again", "feedback": "Right idea."})
    p.on_structured("capture", scripted_capture)
    p.on_structured("quiz", scripted_quiz)
    p.on_structured("lookup", lambda system, prompt, schema: {
        "term": "Virtual nodes", "short_definition": "Many ring positions per physical server.",
        "explanation": "Each server takes many spots on the hash ring, so load spreads evenly.",
    })
    return p


def make_settings(tmp_path, **overrides):
    return Settings(database_url=f"sqlite+aiosqlite:///{tmp_path / 'test.db'}", llm_provider="scripted", nexla_mode="mock", _env_file=None, **overrides)


@pytest.fixture
async def client(tmp_path, llm):
    app = create_app(make_settings(tmp_path), llm=llm, knowledge=MockKnowledgeProvider())
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            yield c


async def start_session(client: httpx.AsyncClient, user_id: str, article: dict[str, Any]) -> dict[str, Any]:
    r = await client.post("/sessions", json={"user_id": user_id, "source_url": article["url"], "source_title": article["title"]})
    assert r.status_code == 201, r.text
    sid = r.json()["id"]
    sections = [{"heading": s["heading"], "level": 2, "content": s["content"], "position": i} for i, s in enumerate(article["sections"])]
    r = await client.post(f"/sessions/{sid}/sections", json={"sections": sections})
    assert r.status_code == 200, r.text
    r = await client.get(f"/sessions/{sid}")
    return r.json()
