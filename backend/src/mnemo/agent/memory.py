import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from difflib import SequenceMatcher
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from mnemo.models import (
    AgentEvent,
    Concept,
    ConceptRelation,
    LearningAttempt,
    LearningSession,
    Mastery,
    Question,
    Review,
    Section,
    SectionConcept,
    User,
    utcnow,
)

DEMONSTRATED_VALUE = {"strong": 0.9, "partial": 0.55, "weak": 0.15}


def slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:120] or "concept"


def as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def is_duplicate_question(text: str, previous: list[str], threshold: float = 0.8) -> bool:
    norm = " ".join(re.findall(r"[a-z0-9]+", text.lower()))
    for prev in previous:
        other = " ".join(re.findall(r"[a-z0-9]+", prev.lower()))
        if norm == other or SequenceMatcher(None, norm, other).ratio() >= threshold:
            return True
    return False


@dataclass
class MasteryChange:
    concept_id: str
    concept: str
    before: float
    after: float
    confidence: float
    observation: float
    next_review_at: datetime


def updated_mastery(previous: float, attempts: int, observation: float) -> tuple[float, float]:
    if attempts == 0:
        estimate = observation
    else:
        alpha = max(0.25, 0.6 / (attempts + 1) ** 0.5)
        estimate = previous + alpha * (observation - previous)
    confidence = 1 - 0.55 ** (attempts + 1)
    return round(min(1.0, max(0.0, estimate)), 3), round(confidence, 3)


def next_interval_days(previous_interval: float, observation: float) -> float:
    if observation < 0.45:
        return 1.0
    if observation < 0.75:
        return max(2.0, previous_interval * 1.4)
    return max(4.0, previous_interval * 2.5)


async def get_or_create_concept(
    db: AsyncSession, user_id: str, name: str, description: str = "", source_reference: dict[str, Any] | None = None
) -> Concept:
    slug = slugify(name)
    concept = (await db.execute(select(Concept).where(Concept.user_id == user_id, Concept.slug == slug))).scalar_one_or_none()
    if concept is None:
        concept = Concept(user_id=user_id, slug=slug, name=name.strip(), description=description, source_reference=source_reference or {})
        db.add(concept)
        await db.flush()
    elif description and not concept.description:
        concept.description = description
    return concept


async def find_concepts(db: AsyncSession, user_id: str, names: list[str]) -> list[Concept]:
    slugs = {slugify(n) for n in names if n.strip()}
    if not slugs:
        return []
    rows = (await db.execute(select(Concept).where(Concept.user_id == user_id))).scalars().all()
    exact = [c for c in rows if c.slug in slugs]
    found = {c.slug for c in exact}
    for slug in slugs - found:
        match = next((c for c in rows if slug in c.slug or c.slug in slug), None)
        if match and match not in exact:
            exact.append(match)
    return exact


async def apply_observation(
    db: AsyncSession, user_id: str, concept: Concept, observation: float, misconception: str, missing: list[str]
) -> MasteryChange:
    mastery = await db.get(Mastery, (user_id, concept.id))
    if mastery is None:
        mastery = Mastery(user_id=user_id, concept_id=concept.id, mastery_estimate=0.0, confidence=0.0, attempts=0, misconceptions=[], missing_points=[])
        db.add(mastery)
    before = mastery.mastery_estimate
    estimate, confidence = updated_mastery(before, mastery.attempts, observation)
    mastery.mastery_estimate = estimate
    mastery.confidence = confidence
    mastery.attempts += 1
    mastery.last_reviewed = utcnow()
    if misconception:
        mastery.misconceptions = (list(mastery.misconceptions or []) + [misconception])[-5:]
    mastery.missing_points = missing[:6]

    review = (
        await db.execute(
            select(Review).where(Review.user_id == user_id, Review.concept_id == concept.id, Review.status == "scheduled")
        )
    ).scalar_one_or_none()
    previous_interval = review.interval_days if review else 1.0
    interval = next_interval_days(previous_interval, observation)
    due = utcnow() + timedelta(days=interval)
    if review is None:
        db.add(Review(user_id=user_id, concept_id=concept.id, due_at=due, interval_days=interval))
    else:
        review.due_at = due
        review.interval_days = interval
    return MasteryChange(concept.id, concept.name, before, estimate, confidence, observation, due)


async def log_event(
    db: AsyncSession, user_id: str, kind: str, summary: str, data: dict[str, Any] | None = None,
    session_id: str | None = None, question_id: str | None = None,
) -> None:
    db.add(AgentEvent(user_id=user_id, session_id=session_id, question_id=question_id, kind=kind, summary=summary, data=data or {}))


async def concept_history(db: AsyncSession, user_id: str, concepts: list[Concept]) -> list[dict[str, Any]]:
    questions = (
        await db.execute(select(Question).where(Question.user_id == user_id).order_by(Question.created_at.desc()).limit(300))
    ).scalars().all()
    scores = {
        a.question_id: a.score
        for a in (await db.execute(select(LearningAttempt).where(LearningAttempt.user_id == user_id))).scalars()
    }
    out = []
    for c in concepts:
        m = await db.get(Mastery, (user_id, c.id))
        recent = [{"question": q.text, "score": scores.get(q.id)} for q in questions if c.id in (q.concept_ids or [])][:4]
        out.append(
            {
                "concept": c.name,
                "description": c.description,
                "first_seen_in": c.source_reference.get("source_title"),
                "mastery": round(m.mastery_estimate, 2) if m else None,
                "confidence": round(m.confidence, 2) if m else None,
                "attempts": m.attempts if m else 0,
                "misconceptions": m.misconceptions if m else [],
                "last_missing_points": m.missing_points if m else [],
                "last_reviewed": as_utc(m.last_reviewed).isoformat() if m and m.last_reviewed else None,
                "recent_questions": recent,
            }
        )
    return out


async def related_prior_concepts(db: AsyncSession, user_id: str, concept_ids: list[str], exclude_session: str | None) -> list[Concept]:
    if not concept_ids:
        return []
    rels = (
        await db.execute(
            select(ConceptRelation).where(
                ConceptRelation.user_id == user_id,
                or_(ConceptRelation.from_concept_id.in_(concept_ids), ConceptRelation.to_concept_id.in_(concept_ids)),
            )
        )
    ).scalars().all()
    other_ids = {r.to_concept_id if r.from_concept_id in concept_ids else r.from_concept_id for r in rels} - set(concept_ids)
    if not other_ids:
        return []
    concepts = (await db.execute(select(Concept).where(Concept.id.in_(other_ids)))).scalars().all()
    return [c for c in concepts if c.source_reference.get("session_id") != exclude_session]


async def learner_profile(db: AsyncSession, user: User) -> dict[str, Any]:
    now = utcnow()
    rows = (
        await db.execute(
            select(Concept, Mastery)
            .outerjoin(Mastery, (Mastery.concept_id == Concept.id) & (Mastery.user_id == user.id))
            .where(Concept.user_id == user.id)
        )
    ).all()
    reviews = (
        await db.execute(select(Review, Concept).join(Concept, Concept.id == Review.concept_id).where(Review.user_id == user.id, Review.status == "scheduled"))
    ).all()
    due = sorted(
        [{"concept": c.name, "concept_id": c.id, "due_at": as_utc(r.due_at)} for r, c in reviews if as_utc(r.due_at) <= now + timedelta(hours=12)],
        key=lambda x: x["due_at"],
    )
    weak = [
        {"concept": c.name, "mastery": round(m.mastery_estimate, 2), "misconceptions": m.misconceptions, "missing_points": m.missing_points}
        for c, m in rows
        if m and m.attempts and m.mastery_estimate < 0.6
    ]
    return {
        "learning_goals": user.learning_goals,
        "preferences": user.preferences,
        "known_concepts": len(rows),
        "assessed_concepts": sum(1 for _, m in rows if m and m.attempts),
        "weak_concepts": sorted(weak, key=lambda w: w["mastery"])[:5],
        "due_reviews": [{"concept": d["concept"], "due_at": d["due_at"].isoformat()} for d in due[:5]],
    }


async def previous_question_texts(db: AsyncSession, user_id: str, concept_ids: list[str], session_id: str | None) -> list[str]:
    rows = (await db.execute(select(Question).where(Question.user_id == user_id).order_by(Question.created_at.desc()).limit(200))).scalars().all()
    return [q.text for q in rows if (session_id and q.session_id == session_id) or set(q.concept_ids or []) & set(concept_ids)][:20]


async def section_concepts(db: AsyncSession, section_id: str) -> list[tuple[Concept, SectionConcept]]:
    return list(
        (
            await db.execute(
                select(Concept, SectionConcept)
                .join(SectionConcept, SectionConcept.concept_id == Concept.id)
                .where(SectionConcept.section_id == section_id)
                .order_by(SectionConcept.importance.desc())
            )
        ).all()
    )


async def concept_grounding(db: AsyncSession, concept_id: str) -> list[dict[str, Any]]:
    rows = (
        await db.execute(
            select(SectionConcept, Section, LearningSession)
            .join(Section, Section.id == SectionConcept.section_id)
            .join(LearningSession, LearningSession.id == Section.session_id)
            .where(SectionConcept.concept_id == concept_id)
        )
    ).all()
    return [
        {
            "source_title": s.source_title,
            "source_url": s.source_url,
            "section_id": sec.id,
            "section": sec.heading,
            "definition": sc.definition,
            "content": sec.content,
        }
        for sc, sec, s in rows
    ]
