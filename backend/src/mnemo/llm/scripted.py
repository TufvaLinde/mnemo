from collections.abc import Callable
from typing import Any

from pydantic import BaseModel

from mnemo.llm.base import LLMError, T, ToolCall, ToolResult, ToolSpec, ToolTurn, Usage

StructuredHandler = Callable[[str, str, type[BaseModel]], BaseModel | dict[str, Any]]
ToolHandler = Callable[[str, list[dict[str, Any]], list[ToolSpec]], ToolTurn | dict[str, Any]]


class ScriptedProvider:
    """Deterministic provider for tests: responses come from handlers keyed by purpose."""

    name = "scripted"
    model = "scripted"

    def __init__(self) -> None:
        self.structured_handlers: dict[str, StructuredHandler] = {}
        self.tool_handlers: dict[str, ToolHandler] = {}
        self.calls: list[tuple[str, str]] = []
        self.usage = Usage()

    def on_structured(self, purpose: str, handler: StructuredHandler) -> None:
        self.structured_handlers[purpose] = handler

    def on_tools(self, purpose: str, handler: ToolHandler) -> None:
        self.tool_handlers[purpose] = handler

    async def structured(self, *, system: str, prompt: str, schema: type[T], purpose: str) -> T:
        self.calls.append((purpose, prompt))
        self.usage.record(purpose)
        handler = self.structured_handlers.get(purpose)
        if handler is None:
            raise LLMError(f"no scripted response for {purpose}")
        out = handler(system, prompt, schema)
        return out if isinstance(out, schema) else schema.model_validate(out)

    async def tool_turn(
        self, *, system: str, messages: list[dict[str, Any]], tools: list[ToolSpec], purpose: str
    ) -> ToolTurn:
        self.calls.append((purpose, str(messages[-1]["content"])[:2000]))
        self.usage.record(purpose)
        handler = self.tool_handlers.get(purpose)
        if handler is None:
            raise LLMError(f"no scripted tool response for {purpose}")
        out = handler(system, messages, tools)
        if isinstance(out, ToolTurn):
            return out
        calls = [ToolCall(id=f"call_{i}_{len(messages)}", name=c["name"], input=c["input"]) for i, c in enumerate(out.get("calls", []))]
        return ToolTurn(
            text=out.get("text", ""),
            tool_calls=calls,
            assistant_message={"role": "assistant", "content": [{"type": "tool_use", "id": c.id, "name": c.name, "input": c.input} for c in calls]},
            stop_reason="tool_use" if calls else "end_turn",
        )

    def tool_results_message(self, results: list[ToolResult]) -> dict[str, Any]:
        return {
            "role": "user",
            "content": [{"type": "tool_result", "tool_use_id": r.call_id, "content": r.content, "is_error": r.is_error} for r in results],
        }
