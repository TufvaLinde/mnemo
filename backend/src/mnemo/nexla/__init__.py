from mnemo.config import Settings
from mnemo.nexla.base import (
    ExternalDocument,
    KnowledgeProvider,
    KnowledgeStatus,
    NexlaAuthError,
    NexlaError,
    NexlaUnavailable,
    Provenance,
    SourceInfo,
)


def build_knowledge_provider(settings: Settings) -> KnowledgeProvider:
    mode = settings.nexla_mode
    has_creds = bool(settings.nexla_service_key or settings.nexla_access_token)
    if mode == "rest" or (mode == "auto" and has_creds):
        from mnemo.nexla.rest import NexlaRestProvider

        return NexlaRestProvider(settings)
    if mode in ("mock", "auto"):
        from mnemo.nexla.mock import MockKnowledgeProvider

        return MockKnowledgeProvider()
    from mnemo.nexla.mock import DisabledKnowledgeProvider

    return DisabledKnowledgeProvider()


__all__ = [
    "ExternalDocument",
    "KnowledgeProvider",
    "KnowledgeStatus",
    "NexlaAuthError",
    "NexlaError",
    "NexlaUnavailable",
    "Provenance",
    "SourceInfo",
    "build_knowledge_provider",
]
