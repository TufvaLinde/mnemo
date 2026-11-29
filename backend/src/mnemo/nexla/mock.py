import json
from pathlib import Path
from typing import Literal

from mnemo.config import BACKEND_ROOT
from mnemo.nexla.base import (
    ExternalDocument,
    KnowledgeStatus,
    NexlaError,
    Provenance,
    SourceInfo,
    rank,
    record_to_text,
)

DEFAULT_CORPUS = BACKEND_ROOT / "fixtures" / "reference_corpus.json"


class MockKnowledgeProvider:
    """Local fixture corpus with the same interface as the Nexla provider. Never reports live=True."""

    provider: Literal["mock"] = "mock"
    live = False

    def __init__(self, corpus_path: Path = DEFAULT_CORPUS):
        data = json.loads(corpus_path.read_text())
        self.sources: list[SourceInfo] = []
        self.docs: list[ExternalDocument] = []
        for src in data["sources"]:
            ref = f"mock:{src['id']}"
            self.sources.append(
                SourceInfo(
                    ref=ref,
                    name=src["name"],
                    description=src.get("description", ""),
                    kind="fixture",
                    record_count=len(src["records"]),
                    provider="mock",
                    live=False,
                )
            )
            for idx, record in enumerate(src["records"]):
                title, body, url = record_to_text(record)
                self.docs.append(
                    ExternalDocument(
                        ref=f"{ref}:{idx}",
                        title=title,
                        snippet=body[:320],
                        content=body,
                        provenance=Provenance(
                            provider="mock",
                            live=False,
                            source_ref=ref,
                            source_name=src["name"],
                            record_index=idx,
                            url=url,
                        ),
                    )
                )

    async def status(self) -> KnowledgeStatus:
        return KnowledgeStatus(
            provider="mock",
            live=False,
            configured=False,
            ok=True,
            message="Mock knowledge provider (local fixtures). Not live Nexla data.",
            sources=self.sources,
        )

    async def discover_sources(self) -> list[SourceInfo]:
        return self.sources

    async def search(self, query: str, limit: int = 5) -> list[ExternalDocument]:
        return rank(query, self.docs, limit)

    async def retrieve(self, ref: str) -> ExternalDocument:
        doc = next((d for d in self.docs if d.ref == ref), None)
        if doc is None:
            raise NexlaError(f"Unknown reference: {ref}")
        return doc

    async def source_context(self, source_ref: str) -> SourceInfo:
        info = next((s for s in self.sources if s.ref == source_ref), None)
        if info is None:
            raise NexlaError(f"Unknown source: {source_ref}")
        return info


class DisabledKnowledgeProvider:
    provider: Literal["disabled"] = "disabled"
    live = False

    async def status(self) -> KnowledgeStatus:
        return KnowledgeStatus(
            provider="disabled", live=False, configured=False, ok=False, message="External knowledge is disabled"
        )

    async def discover_sources(self) -> list[SourceInfo]:
        return []

    async def search(self, query: str, limit: int = 5) -> list[ExternalDocument]:
        raise NexlaError("External knowledge is disabled")

    async def retrieve(self, ref: str) -> ExternalDocument:
        raise NexlaError("External knowledge is disabled")

    async def source_context(self, source_ref: str) -> SourceInfo:
        raise NexlaError("External knowledge is disabled")
