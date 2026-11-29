import asyncio
import base64
import logging
import time
from typing import Any, Literal

import httpx

from mnemo.config import Settings
from mnemo.nexla.base import (
    ExternalDocument,
    KnowledgeStatus,
    NexlaAuthError,
    NexlaError,
    NexlaUnavailable,
    Provenance,
    SourceInfo,
    rank,
    record_to_text,
)

log = logging.getLogger(__name__)

ACCEPT = "application/vnd.nexla.api.v1+json"
CACHE_TTL_S = 300
MAX_SEARCH_SOURCES = 10


def _as_int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


class NexlaRestProvider:
    """Nexla REST API (docs.nexla.com/reference/nexla-api).

    Auth: service key exchanged at POST /token (Basic) for a Bearer session token, or a
    pre-issued session token. Discovery: GET /data_sets. Retrieval: GET /data_sets/{id}/samples.
    Nexla exposes no full-text search over Nexset records, so search ranks retrieved samples locally.
    """

    provider: Literal["nexla"] = "nexla"
    live = True

    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None):
        self.base = settings.nexla_api_url.rstrip("/")
        self.service_key = settings.nexla_service_key
        self.static_token = settings.nexla_access_token
        self.nexset_ids = settings.nexset_ids
        self.sample_count = settings.nexla_sample_count
        self.client = httpx.AsyncClient(timeout=settings.nexla_timeout_s, transport=transport)
        self._token: str | None = None
        self._token_expiry = 0.0
        self._token_lock = asyncio.Lock()
        self._cache: dict[str, tuple[float, Any]] = {}

    async def _access_token(self, force: bool = False) -> str:
        if self.static_token and not self.service_key:
            return self.static_token
        async with self._token_lock:
            if not force and self._token and time.monotonic() < self._token_expiry - 60:
                return self._token
            if not self.service_key:
                raise NexlaAuthError("No Nexla credentials: set NEXLA_SERVICE_KEY or NEXLA_ACCESS_TOKEN")
            basic = base64.b64encode(self.service_key.encode()).decode()
            try:
                resp = await self.client.post(
                    f"{self.base}/token",
                    headers={"Authorization": f"Basic {basic}", "Accept": ACCEPT, "Content-Length": "0"},
                )
            except httpx.HTTPError as e:
                raise NexlaUnavailable(f"Could not reach Nexla at {self.base}: {type(e).__name__}") from e
            if resp.status_code in (401, 403):
                raise NexlaAuthError(f"Nexla rejected the service key (HTTP {resp.status_code})")
            if resp.status_code >= 400:
                raise NexlaUnavailable(f"Nexla token exchange failed (HTTP {resp.status_code})")
            body = resp.json()
            token = body.get("access_token") if isinstance(body, dict) else None
            if not token:
                raise NexlaError("Nexla token response did not contain access_token")
            self._token = token
            self._token_expiry = time.monotonic() + float(body.get("expires_in") or 3600)
            return token

    async def _get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        for attempt in (0, 1):
            token = await self._access_token(force=attempt == 1)
            try:
                resp = await self.client.get(
                    f"{self.base}{path}",
                    params=params,
                    headers={"Authorization": f"Bearer {token}", "Accept": ACCEPT},
                )
            except httpx.HTTPError as e:
                raise NexlaUnavailable(f"Nexla request {path} failed: {type(e).__name__}") from e
            if resp.status_code == 401 and attempt == 0 and self.service_key:
                continue
            if resp.status_code in (401, 403):
                raise NexlaAuthError(f"Nexla denied {path} (HTTP {resp.status_code})")
            if resp.status_code == 404:
                raise NexlaError(f"Nexla resource not found: {path}")
            if resp.status_code == 429:
                raise NexlaUnavailable("Nexla rate limit reached")
            if resp.status_code >= 400:
                raise NexlaUnavailable(f"Nexla {path} returned HTTP {resp.status_code}")
            return resp.json()
        raise NexlaAuthError("Nexla authentication failed after token refresh")

    async def _cached(self, key: str, loader) -> Any:
        hit = self._cache.get(key)
        if hit and time.monotonic() - hit[0] < CACHE_TTL_S:
            return hit[1]
        value = await loader()
        self._cache[key] = (time.monotonic(), value)
        return value

    @staticmethod
    def _items(payload: Any) -> list[Any]:
        if isinstance(payload, list):
            return payload
        if isinstance(payload, dict):
            for key in ("data", "items", "samples", "records", "output", "results"):
                if isinstance(payload.get(key), list):
                    return payload[key]
        return []

    def _source_info(self, ds: dict[str, Any]) -> SourceInfo:
        source = ds.get("data_source") if isinstance(ds.get("data_source"), dict) else {}
        return SourceInfo(
            ref=f"nexla:nexset:{ds.get('id')}",
            name=str(ds.get("name") or f"Nexset {ds.get('id')}"),
            description=str(ds.get("description") or ""),
            status=ds.get("status"),
            details={
                "nexset_id": _as_int(ds.get("id")),
                "data_source_id": _as_int(ds.get("data_source_id") or source.get("id")),
                "data_source_name": source.get("name"),
                "updated_at": ds.get("updated_at"),
            },
            provider="nexla",
            live=True,
        )

    async def discover_sources(self) -> list[SourceInfo]:
        async def load() -> list[SourceInfo]:
            payload = await self._get("/data_sets", {"per_page": 100, "page": 1})
            infos = [self._source_info(ds) for ds in self._items(payload) if isinstance(ds, dict) and ds.get("id")]
            if self.nexset_ids:
                infos = [i for i in infos if i.details.get("nexset_id") in self.nexset_ids]
            return infos

        return await self._cached("sources", load)

    @staticmethod
    def _unwrap_record(item: Any) -> dict[str, Any] | None:
        if not isinstance(item, dict):
            return None
        for key in ("rawMessage", "raw_message", "record", "data"):
            if isinstance(item.get(key), dict):
                return item[key]
        return item

    async def _documents(self, info: SourceInfo) -> list[ExternalDocument]:
        nexset_id = info.details["nexset_id"]

        async def load() -> list[ExternalDocument]:
            payload = await self._get(f"/data_sets/{nexset_id}/samples", {"count": self.sample_count})
            docs = []
            for idx, item in enumerate(self._items(payload)):
                record = self._unwrap_record(item)
                if not record:
                    continue
                title, body, url = record_to_text(record)
                docs.append(
                    ExternalDocument(
                        ref=f"nexla:nexset:{nexset_id}:{idx}",
                        title=title or f"{info.name} record {idx + 1}",
                        snippet=body[:320],
                        content=body,
                        provenance=Provenance(
                            provider="nexla",
                            live=True,
                            source_ref=info.ref,
                            source_name=info.name,
                            nexset_id=nexset_id,
                            data_source_id=info.details.get("data_source_id"),
                            data_source_name=info.details.get("data_source_name"),
                            record_index=idx,
                            url=url,
                        ),
                    )
                )
            return docs

        return await self._cached(f"samples:{nexset_id}", load)

    async def search(self, query: str, limit: int = 5) -> list[ExternalDocument]:
        sources = (await self.discover_sources())[:MAX_SEARCH_SOURCES]
        results = await asyncio.gather(*(self._documents(s) for s in sources), return_exceptions=True)
        docs: list[ExternalDocument] = []
        for source, result in zip(sources, results):
            if isinstance(result, NexlaAuthError):
                raise result
            if isinstance(result, Exception):
                log.warning("skipping nexset %s: %s", source.ref, result)
                continue
            docs.extend(result)
        return rank(query, docs, limit)

    async def retrieve(self, ref: str) -> ExternalDocument:
        parts = ref.split(":")
        if len(parts) != 4 or parts[:2] != ["nexla", "nexset"]:
            raise NexlaError(f"Not a Nexla record reference: {ref}")
        nexset_id, idx = int(parts[2]), int(parts[3])
        info = next((s for s in await self.discover_sources() if s.details.get("nexset_id") == nexset_id), None)
        if info is None:
            info = await self.source_context(f"nexla:nexset:{nexset_id}")
        docs = await self._documents(info)
        doc = next((d for d in docs if d.provenance.record_index == idx), None)
        if doc is None:
            raise NexlaError(f"Record {idx} not found in Nexset {nexset_id}")
        return doc

    async def source_context(self, source_ref: str) -> SourceInfo:
        parts = source_ref.split(":")
        if len(parts) < 3 or parts[:2] != ["nexla", "nexset"]:
            raise NexlaError(f"Not a Nexla source reference: {source_ref}")
        nexset_id = int(parts[2])
        ds = await self._cached(f"nexset:{nexset_id}", lambda: self._get(f"/data_sets/{nexset_id}"))
        info = self._source_info(ds if isinstance(ds, dict) else {"id": nexset_id})
        source_id = info.details.get("data_source_id")
        if source_id:
            try:
                src = await self._cached(f"source:{source_id}", lambda: self._get(f"/data_sources/{source_id}"))
                if isinstance(src, dict):
                    info.details["data_source_name"] = src.get("name")
                    info.details["connector"] = src.get("source_type") or src.get("connector_type")
            except NexlaError as e:
                log.info("data source %s unavailable: %s", source_id, e)
        return info

    async def status(self) -> KnowledgeStatus:
        try:
            sources = await self.discover_sources()
        except NexlaAuthError as e:
            return KnowledgeStatus(provider="nexla", live=True, configured=True, ok=False, message=str(e))
        except NexlaError as e:
            return KnowledgeStatus(provider="nexla", live=True, configured=True, ok=False, message=str(e))
        msg = f"Connected to Nexla: {len(sources)} Nexset(s) available"
        if not sources:
            msg = "Connected to Nexla, but no Nexsets are accessible (check NEXLA_NEXSET_IDS and permissions)"
        return KnowledgeStatus(provider="nexla", live=True, configured=True, ok=True, message=msg, sources=sources)

    async def aclose(self) -> None:
        await self.client.aclose()
