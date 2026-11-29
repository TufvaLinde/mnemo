import logging
from typing import Any

import anthropic

from mnemo.config import Settings
from mnemo.llm.base import (
    LLMError,
    LLMRefusal,
    LLMUnavailable,
    T,
    ToolCall,
    ToolResult,
    ToolSpec,
    ToolTurn,
    Usage,
)

log = logging.getLogger(__name__)

FALLBACK_BETA = "server-side-fallback-2026-07-01"


class AnthropicProvider:
    name = "anthropic"

    def __init__(self, settings: Settings):
        self.model = settings.llm_model
        self.models = settings.model_overrides
        self.effort = settings.llm_effort
        self.fallbacks = settings.llm_refusal_fallbacks
        self.usage = Usage()
        self.client = anthropic.AsyncAnthropic(api_key=settings.anthropic_api_key) if settings.anthropic_api_key else anthropic.AsyncAnthropic()

    def _common(self, purpose: str) -> dict[str, Any]:
        model = self.models.get(purpose, self.model)
        kwargs: dict[str, Any] = {
            "model": model,
            "max_tokens": 16000,
            "output_config": {"effort": self.effort},
        }
        # Server-side refusal fallbacks exist for the Opus and Sonnet lines, not Haiku.
        if self.fallbacks and not model.startswith("claude-haiku"):
            kwargs["betas"] = [FALLBACK_BETA]
            kwargs["fallbacks"] = "default"
        return kwargs

    @staticmethod
    def _check(response: Any) -> None:
        if response.stop_reason == "refusal":
            details = getattr(response, "stop_details", None)
            category = getattr(details, "category", None) if details else None
            raise LLMRefusal(f"model declined the request (category={category})")
        if response.stop_reason == "max_tokens":
            raise LLMError("model output hit max_tokens")

    async def _call(self, fn, purpose: str, **kwargs: Any) -> Any:
        self.usage.record(purpose)
        try:
            response = await fn(**self._common(purpose), **kwargs)
        except anthropic.AuthenticationError as e:
            raise LLMUnavailable("Anthropic authentication failed: check ANTHROPIC_API_KEY") from e
        except anthropic.PermissionDeniedError as e:
            raise LLMUnavailable(f"Anthropic permission denied: {e.message}") from e
        except anthropic.RateLimitError as e:
            raise LLMError("Anthropic rate limit reached, try again shortly") from e
        except anthropic.BadRequestError as e:
            raise LLMError(f"Anthropic rejected the request: {e.message}") from e
        except anthropic.APIStatusError as e:
            raise LLMError(f"Anthropic API error {e.status_code}") from e
        except anthropic.APIConnectionError as e:
            raise LLMUnavailable("Could not reach the Anthropic API") from e
        except TypeError as e:
            if "api_key" in str(e) or "auth" in str(e).lower():
                raise LLMUnavailable("No Anthropic credentials configured (set ANTHROPIC_API_KEY)") from e
            raise
        self._check(response)
        return response

    async def structured(self, *, system: str, prompt: str, schema: type[T], purpose: str) -> T:
        response = await self._call(
            self.client.beta.messages.parse,
            purpose,
            system=system,
            messages=[{"role": "user", "content": prompt}],
            output_format=schema,
        )
        parsed = response.parsed_output
        if parsed is None:
            raise LLMError(f"{purpose}: model returned no structured output")
        return parsed

    async def tool_turn(
        self, *, system: str, messages: list[dict[str, Any]], tools: list[ToolSpec], purpose: str
    ) -> ToolTurn:
        response = await self._call(
            self.client.beta.messages.create,
            purpose,
            system=system,
            messages=messages,
            tools=[
                {"name": t.name, "description": t.description, "input_schema": t.input_schema, "strict": True}
                for t in tools
            ],
        )
        text = "".join(b.text for b in response.content if b.type == "text")
        calls = [ToolCall(id=b.id, name=b.name, input=dict(b.input)) for b in response.content if b.type == "tool_use"]
        return ToolTurn(
            text=text,
            tool_calls=calls,
            assistant_message={"role": "assistant", "content": response.content},
            stop_reason=response.stop_reason,
        )

    def tool_results_message(self, results: list[ToolResult]) -> dict[str, Any]:
        return {
            "role": "user",
            "content": [
                {"type": "tool_result", "tool_use_id": r.call_id, "content": r.content, "is_error": r.is_error}
                for r in results
            ],
        }
