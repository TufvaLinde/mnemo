from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(BACKEND_ROOT.parent / ".env", BACKEND_ROOT / ".env"),
        extra="ignore",
        env_ignore_empty=True,
    )

    database_url: str = f"sqlite+aiosqlite:///{BACKEND_ROOT / 'mnemo.db'}"

    llm_provider: Literal["anthropic", "scripted"] = "anthropic"
    anthropic_api_key: str | None = Field(None, validation_alias=AliasChoices("MNEMO_ANTHROPIC_API_KEY", "ANTHROPIC_API_KEY"))
    llm_model: str = "claude-opus-5-5"
    # Per-task model overrides, e.g. "analyze_section=claude-haiku-5-5,recall=claude-haiku-5-5".
    # Purposes: analyze_section, recall, quiz, lookup, plan_intervention, evaluate_answer, grade_card, capture.
    llm_models: str = ""
    llm_effort: Literal["low", "medium", "high", "xhigh", "max"] = "medium"
    llm_refusal_fallbacks: bool = True

    nexla_mode: Literal["auto", "rest", "mock", "disabled"] = "auto"
    nexla_service_key: str | None = None
    nexla_access_token: str | None = None
    nexla_api_url: str = "https://dataops.nexla.io/nexla-api"
    nexla_nexset_ids: str = ""
    nexla_sample_count: int = 50
    nexla_timeout_s: float = 15.0

    telegram_bot_token: str | None = None
    telegram_nudge_hours: int = 20
    # Webhook mode (cloud): Telegram calls PUBLIC_URL/telegram/webhook with this secret in a header.
    telegram_webhook_secret: str | None = None
    public_url: str | None = None

    # Auth. "none" for local development; "keys" in production: every call carries the user's own secret key as
    # "Authorization: Bearer <key>" and can only touch that user's data.
    auth_mode: Literal["none", "keys"] = "none"
    # Shared secret for the scheduler that calls /tick.
    tick_secret: str | None = None

    # Review rhythm on Telegram.
    timezone: str = "Europe/Stockholm"
    quiet_start: int = 22
    quiet_end: int = 8
    daily_limit: int = 6
    min_gap_minutes: int = 120
    desired_retention: float = 0.9

    cors_origin_regex: str = r"^(moz-extension|chrome-extension)://.*$|^http://(localhost|127\.0\.0\.1)(:\d+)?$"

    @property
    def model_overrides(self) -> dict[str, str]:
        pairs = (p.split("=", 1) for p in self.llm_models.replace(" ", "").split(",") if "=" in p)
        return {k: v for k, v in pairs}

    @property
    def nexset_ids(self) -> list[int]:
        return [int(x) for x in self.nexla_nexset_ids.replace(" ", "").split(",") if x]


@lru_cache
def get_settings() -> Settings:
    return Settings()
