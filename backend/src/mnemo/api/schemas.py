from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, HttpUrl

Frequency = Literal["off", "light", "balanced", "eager"]
Difficulty = Literal["gentle", "adaptive", "challenging"]
QuestionFormat = Literal["recall", "explain", "apply", "compare"]


class UserCreate(BaseModel):
    display_name: str | None = Field(None, max_length=120)
    learning_goals: list[str] = Field(default_factory=list, max_length=10)


class PreferencesUpdate(BaseModel):
    capture_enabled: bool | None = None
    intervention_frequency: Frequency | None = None
    difficulty: Difficulty | None = None
    question_formats: list[QuestionFormat] | None = None
    learning_goals: list[str] | None = Field(None, max_length=10)


class UserOut(BaseModel):
    id: str
    display_name: str | None
    learning_goals: list[str]
    preferences: dict[str, Any]
    telegram_linked: bool
    created_at: datetime
    api_key: str | None = None


class TelegramLinkOut(BaseModel):
    code: str
    instructions: str


class SessionCreate(BaseModel):
    user_id: str
    source_url: HttpUrl
    source_title: str = Field(max_length=500)


class SectionIn(BaseModel):
    heading: str = Field(max_length=500)
    level: int = Field(2, ge=1, le=6)
    content: str = Field(max_length=60_000)
    position: int = Field(ge=0)


class SectionsSubmit(BaseModel):
    sections: list[SectionIn] = Field(min_length=1, max_length=120)


class ProgressUpdate(BaseModel):
    position: int = Field(ge=0)
    progress: float = Field(ge=0, le=1)
    completed_positions: list[int] = Field(default_factory=list)


class InterveneRequest(BaseModel):
    trigger: Literal["section_complete", "user_request"]
    section_position: int | None = Field(None, ge=0)


class AnswerSubmit(BaseModel):
    question_id: str
    answer: str = Field(min_length=1, max_length=6000)


class ConceptRef(BaseModel):
    id: str
    name: str


class AttemptOut(BaseModel):
    id: str
    answer: str
    score: float
    verdict: str | None
    created_at: datetime


class QuestionOut(BaseModel):
    id: str
    kind: str
    text: str
    status: str
    rationale: str
    parent_question_id: str | None
    section_id: str | None
    concepts: list[ConceptRef]
    provenance: dict[str, Any]
    attempts: list[AttemptOut] = Field(default_factory=list)
    created_at: datetime


class TraceStepOut(BaseModel):
    kind: str
    label: str
    detail: dict[str, Any]


class InterventionOut(BaseModel):
    action: str
    rationale: str
    question: QuestionOut | None
    trace: list[TraceStepOut]


class MasteryUpdateOut(BaseModel):
    concept_id: str
    concept: str
    before: float
    after: float
    confidence: float
    next_review_at: datetime


class EvaluationOut(BaseModel):
    attempt_id: str
    score: float
    verdict: str
    criteria: list[dict[str, Any]]
    covered_points: list[str]
    missing_points: list[str]
    missing_concepts: list[str]
    misconceptions: list[str]
    feedback: str
    follow_up: QuestionOut | None
    mastery_updates: list[MasteryUpdateOut]


class SectionOut(BaseModel):
    id: str
    heading: str
    level: int
    position: int
    status: str
    analysis_status: str
    summary: str | None
    difficulty: str | None
    testworthy: bool | None
    concepts: list[str]
    char_count: int
    recalled: bool = False


class EventOut(BaseModel):
    kind: str
    summary: str
    data: dict[str, Any]
    created_at: datetime


class SessionOut(BaseModel):
    id: str
    user_id: str
    source_url: str
    source_title: str
    status: str
    current_position: int
    progress: float
    created_at: datetime
    resumed: bool = False
    sections: list[SectionOut]
    questions: list[QuestionOut]
    events: list[EventOut]
    lookups: list["LookupRef"] = Field(default_factory=list)


class ConceptKnowledge(BaseModel):
    id: str
    name: str
    description: str
    first_seen_in: str | None
    source_url: str | None
    mastery: float | None
    confidence: float | None
    attempts: int
    misconceptions: list[str]
    missing_points: list[str]
    last_reviewed: datetime | None
    next_review_at: datetime | None
    status: Literal["new", "learning", "solid", "gap"]
    looked_up: bool = False
    explanation: str | None = None


class RelationOut(BaseModel):
    from_concept: str
    to_concept: str
    relation: str
    evidence: str


class KnowledgeOut(BaseModel):
    user_id: str
    summary: dict[str, Any]
    concepts: list[ConceptKnowledge]
    relations: list[RelationOut]
    due_reviews: list[ConceptRef]


class LookupRef(BaseModel):
    concept_id: str
    term: str
    selected: str
    explanation: str


class RecallOut(BaseModel):
    section_id: str
    position: int
    heading: str
    questions: list[str]
    recalled: bool


class RangeRequest(BaseModel):
    positions: list[int] = Field(min_length=1, max_length=120)


class QuizRequest(RangeRequest):
    scope: Literal["chapter", "page"]
    count: int = Field(5, ge=2, le=8)


class QuizItemOut(BaseModel):
    id: str
    question: str
    options: list[str]
    concept: str | None
    section: str | None


class QuizOut(BaseModel):
    scope: str
    items: list[QuizItemOut]


class QuizChoice(BaseModel):
    choice: int = Field(ge=0, le=9)


class QuizResultOut(BaseModel):
    correct: bool
    answer_index: int
    explanation: str
    mastery_updates: list[MasteryUpdateOut]


class LookupRequest(BaseModel):
    term: str = Field(min_length=1, max_length=120)
    context: str = Field("", max_length=4000)


class LookupOut(BaseModel):
    concept_id: str
    term: str
    short_definition: str
    explanation: str
    review_at: datetime | None


class CaptureIn(BaseModel):
    source: str = Field("claude-code", max_length=40)
    session_key: str = Field(min_length=1, max_length=200)
    event_id: str = Field(min_length=1, max_length=200)
    project: str = Field("", max_length=200)
    transcript: str = Field(min_length=1, max_length=120_000)
    user_id: str | None = None


class CaptureOut(BaseModel):
    id: str
    status: str
    duplicate: bool = False


class CardRef(BaseModel):
    id: str
    question: str
    source: str
    due_at: datetime
    reps: int


class CaptureRef(BaseModel):
    id: str
    title: str
    status: str
    project: str
    created_at: datetime


class CardsOut(BaseModel):
    total: int
    due: int
    by_source: dict[str, int]
    upcoming: list[CardRef]
    captures: list[CaptureRef]


SessionOut.model_rebuild()
