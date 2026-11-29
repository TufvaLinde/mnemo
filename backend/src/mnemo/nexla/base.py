import json
import math
import re
from collections import Counter
from datetime import datetime
from typing import Any, Literal, Protocol

from pydantic import BaseModel, Field

from mnemo.models import utcnow


class NexlaError(RuntimeError):
    pass


class NexlaUnavailable(NexlaError):
    pass


class NexlaAuthError(NexlaError):
    pass


class Provenance(BaseModel):
    provider: Literal["nexla", "mock"]
    live: bool
    source_ref: str
    source_name: str
    nexset_id: int | None = None
    data_source_id: int | None = None
    data_source_name: str | None = None
    record_index: int | None = None
    url: str | None = None
    retrieved_at: datetime = Field(default_factory=utcnow)


class ExternalDocument(BaseModel):
    ref: str
    title: str
    snippet: str
    content: str
    score: float = 0.0
    provenance: Provenance


class SourceInfo(BaseModel):
    ref: str
    name: str
    description: str = ""
    kind: str = "nexset"
    status: str | None = None
    record_count: int | None = None
    details: dict[str, Any] = Field(default_factory=dict)
    provider: Literal["nexla", "mock"]
    live: bool


class KnowledgeStatus(BaseModel):
    provider: Literal["nexla", "mock", "disabled"]
    live: bool
    configured: bool
    ok: bool
    message: str
    sources: list[SourceInfo] = Field(default_factory=list)


class KnowledgeProvider(Protocol):
    provider: Literal["nexla", "mock", "disabled"]
    live: bool

    async def status(self) -> KnowledgeStatus: ...

    async def discover_sources(self) -> list[SourceInfo]: ...

    async def search(self, query: str, limit: int = 5) -> list[ExternalDocument]: ...

    async def retrieve(self, ref: str) -> ExternalDocument: ...

    async def source_context(self, source_ref: str) -> SourceInfo: ...


STOPWORDS = set(
    "a an and are as at be by for from has have how in is it its of on or that the this to was what when where which "
    "while who why will with you your can does do not into than then there these they those we our".split()
)

TITLE_KEYS = ("title", "name", "heading", "topic", "subject", "concept")
BODY_KEYS = ("content", "body", "text", "summary", "description", "definition", "notes", "excerpt")
URL_KEYS = ("url", "link", "source_url", "href", "uri")


def tokenize(text: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9]+", text.lower()) if t not in STOPWORDS and len(t) > 1]


def record_to_text(record: dict[str, Any]) -> tuple[str, str, str | None]:
    title = next((str(record[k]) for k in TITLE_KEYS if record.get(k)), "")
    body = next((str(record[k]) for k in BODY_KEYS if record.get(k)), "")
    url = next((str(record[k]) for k in URL_KEYS if record.get(k)), None)
    if not body:
        body = "\n".join(
            f"{k}: {v if isinstance(v, str) else json.dumps(v, default=str)}"
            for k, v in record.items()
            if k not in TITLE_KEYS and k not in URL_KEYS
        )
    return title, body, url


def snippet(text: str, query_tokens: set[str], width: int = 320) -> str:
    sentences = re.split(r"(?<=[.!?])\s+", text)
    best = max(sentences, key=lambda s: len(query_tokens & set(tokenize(s))), default=text)
    start = text.find(best)
    piece = text[max(0, start - 40) : start + width]
    return piece.strip() + ("…" if len(text) > start + width else "")


def rank(query: str, docs: list[ExternalDocument], limit: int) -> list[ExternalDocument]:
    q = tokenize(query)
    if not q or not docs:
        return []
    tokenized = [tokenize(d.title + " " + d.title + " " + d.content) for d in docs]
    avg_len = sum(len(t) for t in tokenized) / len(tokenized) or 1
    df = Counter(tok for toks in tokenized for tok in set(toks))
    n = len(docs)
    scored = []
    for doc, toks in zip(docs, tokenized):
        tf = Counter(toks)
        score = 0.0
        for term in set(q):
            if term not in tf:
                continue
            idf = math.log(1 + (n - df[term] + 0.5) / (df[term] + 0.5))
            score += idf * tf[term] * 2.2 / (tf[term] + 1.2 * (0.25 + 0.75 * len(toks) / avg_len))
        if score > 0:
            scored.append(doc.model_copy(update={"score": round(score, 3), "snippet": snippet(doc.content, set(q))}))
    scored.sort(key=lambda d: d.score, reverse=True)
    return scored[:limit]
