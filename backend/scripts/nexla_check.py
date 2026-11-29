"""Verify the Nexla integration with the credentials in .env.

Usage: uv run python scripts/nexla_check.py ["search query"]
"""

import asyncio
import sys

from mnemo.config import get_settings
from mnemo.nexla import NexlaError, build_knowledge_provider


async def main(query: str) -> int:
    settings = get_settings()
    provider = build_knowledge_provider(settings)
    print(f"provider: {provider.provider} (live={provider.live})")
    if provider.provider != "nexla":
        print("NEXLA_SERVICE_KEY / NEXLA_ACCESS_TOKEN not set (or NEXLA_MODE forces another provider). Nothing live to check.")
        return 2
    status = await provider.status()
    print(f"status: ok={status.ok} — {status.message}")
    for s in status.sources:
        print(f"  • {s.ref}  {s.name}  [{s.status}]  source={s.details.get('data_source_name')}")
    if not status.ok:
        return 1
    try:
        docs = await provider.search(query, limit=5)
    except NexlaError as e:
        print(f"search failed: {e}")
        return 1
    print(f"\nsearch “{query}”: {len(docs)} result(s)")
    for d in docs:
        p = d.provenance
        print(f"  {d.score:>6}  {d.title}  ← nexset {p.nexset_id} ({p.source_name}), record {p.record_index}")
        print(f"          {d.snippet[:140]}")
    await provider.aclose()
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1] if len(sys.argv) > 1 else "replication versus partitioning")))
