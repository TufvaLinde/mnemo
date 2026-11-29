from dataclasses import dataclass, field
from typing import Any, Protocol, TypeVar

from pydantic import BaseModel

T = TypeVar("T", bound=BaseModel)


class LLMError(RuntimeError):
    pass


class LLMUnavailable(LLMError):
    pass


class LLMRefusal(LLMError):
    pass


@dataclass
class ToolSpec:
    name: str
    description: str
    input_schema: dict[str, Any]


@dataclass
class ToolCall:
    id: str
    name: str
    input: dict[str, Any]


@dataclass
class ToolTurn:
    text: str
    tool_calls: list[ToolCall]
    assistant_message: dict[str, Any]
    stop_reason: str | None = None


@dataclass
class ToolResult:
    call_id: str
    content: str
    is_error: bool = False


@dataclass
class Usage:
    calls: int = 0
    by_purpose: dict[str, int] = field(default_factory=dict)

    def record(self, purpose: str) -> None:
        self.calls += 1
        self.by_purpose[purpose] = self.by_purpose.get(purpose, 0) + 1


class LLMProvider(Protocol):
    name: str
    model: str

    async def structured(self, *, system: str, prompt: str, schema: type[T], purpose: str) -> T: ...

    async def tool_turn(
        self, *, system: str, messages: list[dict[str, Any]], tools: list[ToolSpec], purpose: str
    ) -> ToolTurn: ...

    def tool_results_message(self, results: list[ToolResult]) -> dict[str, Any]: ...
