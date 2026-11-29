import base64

import httpx
import pytest

from mnemo.config import Settings
from mnemo.nexla import NexlaAuthError, build_knowledge_provider
from mnemo.nexla.mock import MockKnowledgeProvider
from mnemo.nexla.rest import NexlaRestProvider

BASE = "https://nexla.test/nexla-api"


def settings(**kw) -> Settings:
    return Settings(_env_file=None, nexla_api_url=BASE, nexla_service_key="svc-key", **kw)


class FakeNexla:
    def __init__(self, token_status=200, expire_first_token=False):
        self.token_status = token_status
        self.expire_first_token = expire_first_token
        self.tokens_issued = 0
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path.removeprefix("/nexla-api")
        if path == "/token":
            assert request.headers["Authorization"] == "Basic " + base64.b64encode(b"svc-key").decode()
            assert request.headers["Accept"] == "application/vnd.nexla.api.v1+json"
            if self.token_status != 200:
                return httpx.Response(self.token_status, json={"message": "bad key"})
            self.tokens_issued += 1
            return httpx.Response(200, json={"access_token": f"tok{self.tokens_issued}", "token_type": "Bearer", "expires_in": 3600})
        if self.expire_first_token and request.headers["Authorization"] == "Bearer tok1":
            return httpx.Response(401)
        assert request.headers["Authorization"].startswith("Bearer tok")
        if path == "/data_sets":
            return httpx.Response(200, json=[
                {"id": 11, "name": "Reference notes", "description": "notes", "status": "ACTIVE", "data_source": {"id": 5, "name": "S3 notes"}},
                {"id": 12, "name": "Unrelated", "status": "ACTIVE", "data_source_id": 6},
            ])
        if path == "/data_sets/11/samples":
            assert request.url.params["count"] == "50"
            return httpx.Response(200, json=[
                {"rawMessage": {"title": "Consistent hashing", "content": "Keys and nodes share a hash ring; virtual nodes spread load.", "url": "https://x/ch"}},
                {"rawMessage": {"title": "Leader-follower replication", "content": "A leader ships its log to followers."}},
            ])
        if path == "/data_sets/12/samples":
            return httpx.Response(200, json={"data": [{"name": "Invoice", "amount": 3}]})
        if path == "/data_sets/11":
            return httpx.Response(200, json={"id": 11, "name": "Reference notes", "data_source_id": 5})
        if path == "/data_sources/5":
            return httpx.Response(200, json={"id": 5, "name": "S3 notes", "source_type": "s3"})
        return httpx.Response(404)


async def test_rest_search_retrieve_and_provenance():
    fake = FakeNexla()
    p = NexlaRestProvider(settings(), transport=httpx.MockTransport(fake))
    status = await p.status()
    assert status.ok and status.live and len(status.sources) == 2

    docs = await p.search("virtual nodes hash ring")
    assert docs[0].title == "Consistent hashing"
    prov = docs[0].provenance
    assert prov.provider == "nexla" and prov.live is True
    assert prov.nexset_id == 11 and prov.data_source_name == "S3 notes" and prov.url == "https://x/ch"

    doc = await p.retrieve(docs[0].ref)
    assert doc.content.startswith("Keys and nodes")
    assert fake.tokens_issued == 1

    ctx = await p.source_context("nexla:nexset:11")
    assert ctx.details["connector"] == "s3"


async def test_rest_filters_configured_nexsets():
    p = NexlaRestProvider(settings(nexla_nexset_ids="12"), transport=httpx.MockTransport(FakeNexla()))
    sources = await p.discover_sources()
    assert [s.details["nexset_id"] for s in sources] == [12]


async def test_rest_refreshes_token_on_401():
    fake = FakeNexla(expire_first_token=True)
    p = NexlaRestProvider(settings(), transport=httpx.MockTransport(fake))
    assert len(await p.discover_sources()) == 2
    assert fake.tokens_issued == 2


async def test_rest_bad_service_key_is_reported_not_raised_from_status():
    p = NexlaRestProvider(settings(), transport=httpx.MockTransport(FakeNexla(token_status=401)))
    status = await p.status()
    assert not status.ok and "rejected" in status.message
    with pytest.raises(NexlaAuthError):
        await p.search("anything")


async def test_rest_unreachable_is_graceful():
    def down(request):
        raise httpx.ConnectError("down")

    p = NexlaRestProvider(settings(), transport=httpx.MockTransport(down))
    status = await p.status()
    assert not status.ok and "Could not reach" in status.message


async def test_mock_is_never_live():
    p = MockKnowledgeProvider()
    docs = await p.search("replication partitioning")
    assert docs and all(d.provenance.live is False and d.provenance.provider == "mock" for d in docs)
    assert (await p.status()).live is False


def test_factory_selects_provider():
    assert build_knowledge_provider(Settings(_env_file=None)).provider == "mock"
    assert build_knowledge_provider(Settings(_env_file=None, nexla_service_key="k")).provider == "nexla"
    assert build_knowledge_provider(Settings(_env_file=None, nexla_mode="disabled")).provider == "disabled"
