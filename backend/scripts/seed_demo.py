"""Build real prior learning history for the demo by running the replication article through the live agent.

This calls the running backend (and therefore the configured LLM). Nothing is fabricated: the agent analyses the
article, asks its own question, and evaluates the answer below.

Usage: uv run python scripts/seed_demo.py --user-id <id from the sidebar's Settings> [--backend http://localhost:8000]
"""

import argparse
import html
import re
import sys
import time

import httpx

ANSWER = (
    "All writes go to the leader, which streams its replication log to the followers so they apply the same changes in "
    "order. Reads can be served by any replica, which scales reads but not writes. With asynchronous replication a "
    "follower can lag, so a user might not see their own write."
)


def sections_from(page: str) -> list[dict]:
    body = page.split('<p class="dek">', 1)[1]
    parts = re.split(r"<h2>(.*?)</h2>", body)
    out = []
    for i in range(1, len(parts), 2):
        text = " ".join(html.unescape(re.sub(r"<[^>]+>", "", p)).strip() for p in re.findall(r"<p>(.*?)</p>", parts[i + 1], re.S))
        out.append({"heading": html.unescape(parts[i]), "level": 2, "content": text, "position": len(out)})
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--user-id", required=True)
    ap.add_argument("--backend", default="http://localhost:8000")
    args = ap.parse_args()
    api = httpx.Client(base_url=args.backend, timeout=300)

    url = f"{args.backend}/demo/replication"
    sections = sections_from(api.get("/demo/replication").text)
    session = api.post("/sessions", json={"user_id": args.user_id, "source_url": url, "source_title": "Replication: keeping copies honest"}).raise_for_status().json()
    if not session["sections"]:
        session = api.post(f"/sessions/{session['id']}/sections", json={"sections": sections}).raise_for_status().json()
    for _ in range(120):
        session = api.get(f"/sessions/{session['id']}").json()
        if all(s["analysis_status"] != "pending" for s in session["sections"]):
            break
        time.sleep(2)
    for s in session["sections"]:
        print(f"  § {s['heading']}: {s['analysis_status']} — {', '.join(s['concepts'])}")

    target = next(s for s in session["sections"] if s["heading"].startswith("Leader-follower"))
    r = api.post(f"/sessions/{session['id']}/intervene", json={"trigger": "user_request", "section_position": target["position"]})
    if r.status_code != 200:
        print(f"intervene failed: {r.status_code} {r.text}")
        return 1
    q = r.json()["question"]
    print(f"\nQuestion ({q['kind']}): {q['text']}\nAnswer: {ANSWER}\n")
    ev = api.post(f"/sessions/{session['id']}/answers", json={"question_id": q["id"], "answer": ANSWER}).raise_for_status().json()
    print(f"Score {ev['score']:.0%} — {ev['verdict']}\n{ev['feedback']}")
    for m in ev["mastery_updates"]:
        print(f"  {m['concept']}: {m['before']:.2f} → {m['after']:.2f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
