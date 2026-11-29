from typing import Literal

from pydantic import BaseModel

RelationKind = Literal["is_a", "part_of", "contrasts_with", "depends_on", "enables", "example_of", "related_to"]
InterventionAction = Literal["continue", "recall", "explain", "apply", "revisit"]


class ExtractedConcept(BaseModel):
    name: str
    description: str
    definition: str
    importance: float
    examples: list[str]
    applications: list[str]


class ExtractedRelation(BaseModel):
    from_concept: str
    to_concept: str
    relation: RelationKind
    evidence: str


class SectionAnalysis(BaseModel):
    summary: str
    main_topics: list[str]
    difficulty: Literal["introductory", "intermediate", "advanced"]
    testworthy: bool
    concepts: list[ExtractedConcept]
    relations: list[ExtractedRelation]


class RubricPoint(BaseModel):
    point: str
    concept: str
    essential: bool


class Rubric(BaseModel):
    key_points: list[RubricPoint]
    misconceptions_to_watch: list[str]
    application_criteria: str


class InterventionProposal(BaseModel):
    action: InterventionAction
    rationale: str
    question: str
    target_concepts: list[str]
    rubric: Rubric
    used_external_refs: list[str]
    prior_concepts_used: list[str]


class CriterionScore(BaseModel):
    criterion: Literal["correctness", "completeness", "relationships", "application"]
    score: int
    evidence: str


class ConceptJudgement(BaseModel):
    concept: str
    demonstrated: Literal["strong", "partial", "weak", "not_assessed"]
    misconception: str


class Evaluation(BaseModel):
    verdict: Literal["correct", "partially_correct", "incorrect"]
    criteria: list[CriterionScore]
    covered_points: list[str]
    missing_points: list[str]
    missing_concepts: list[str]
    misconceptions: list[str]
    feedback: str
    follow_up_needed: bool
    follow_up_question: str
    follow_up_targets: list[str]
    concept_judgements: list[ConceptJudgement]


INTERVENTION_TOOL_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "action",
        "rationale",
        "question",
        "target_concepts",
        "rubric",
        "used_external_refs",
        "prior_concepts_used",
    ],
    "properties": {
        "action": {"type": "string", "enum": ["continue", "recall", "explain", "apply", "revisit"]},
        "rationale": {"type": "string", "description": "One or two sentences on why this is the right move now."},
        "question": {"type": "string", "description": "The question to ask, or empty string when action is continue."},
        "target_concepts": {"type": "array", "items": {"type": "string"}},
        "rubric": {
            "type": "object",
            "additionalProperties": False,
            "required": ["key_points", "misconceptions_to_watch", "application_criteria"],
            "properties": {
                "key_points": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["point", "concept", "essential"],
                        "properties": {
                            "point": {"type": "string"},
                            "concept": {"type": "string"},
                            "essential": {"type": "boolean"},
                        },
                    },
                },
                "misconceptions_to_watch": {"type": "array", "items": {"type": "string"}},
                "application_criteria": {"type": "string"},
            },
        },
        "used_external_refs": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Refs of external documents that actually informed the question. Empty if none.",
        },
        "prior_concepts_used": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Names of previously learned concepts the question builds on. Empty if none.",
        },
    },
}


class RecallItem(BaseModel):
    question: str
    answer: str


class RecallSet(BaseModel):
    items: list[RecallItem]


class QuizItemDraft(BaseModel):
    question: str
    options: list[str]
    answer_index: int
    explanation: str
    concept: str


class QuizDraft(BaseModel):
    items: list[QuizItemDraft]


class LookupResult(BaseModel):
    term: str
    short_definition: str
    explanation: str


class CardGrade(BaseModel):
    rating: Literal["again", "hard", "good", "easy"]
    feedback: str


class CapturedCard(BaseModel):
    question: str
    answer: str
    concept: str


class CapturedInsight(BaseModel):
    concept: str
    explanation: str
    importance: Literal["low", "medium", "high"]


class CaptureExtraction(BaseModel):
    worth_remembering: bool
    title: str
    summary: str
    topics: list[str]
    insights: list[CapturedInsight]
    cards: list[CapturedCard]
