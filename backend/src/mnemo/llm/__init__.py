from mnemo.config import Settings
from mnemo.llm.base import LLMError, LLMProvider, LLMRefusal, LLMUnavailable, ToolCall, ToolResult, ToolSpec, ToolTurn


def build_provider(settings: Settings) -> LLMProvider:
    if settings.llm_provider == "anthropic":
        from mnemo.llm.anthropic_provider import AnthropicProvider

        return AnthropicProvider(settings)
    from mnemo.llm.scripted import ScriptedProvider

    return ScriptedProvider()


__all__ = [
    "LLMError",
    "LLMProvider",
    "LLMRefusal",
    "LLMUnavailable",
    "ToolCall",
    "ToolResult",
    "ToolSpec",
    "ToolTurn",
    "build_provider",
]
