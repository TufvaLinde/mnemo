"""Cards: the exact questions you saw while reading (and what you took from agent conversations), kept on an FSRS
schedule and brought back on Telegram."""

from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from mnemo.agent import srs
from mnemo.models import Card, CardReview, LearningSession, Question, Section, utcnow

# A card seeded in the browser should not come back on Telegram the same afternoon.
SEED_MIN_DELAY = timedelta(hours=8)
FIRST_REVIEW_UNSEEN = timedelta(days=1)


def _rating_from_score(score: float) -> srs.RatingName:
    return "again" if score < 0.45 else "hard" if score < 0.75 else "good"


async def get_by_origin(db: AsyncSession, user_id: str, origin_key: str) -> Card | None:
    return (await db.execute(select(Card).where(Card.user_id == user_id, Card.origin_key == origin_key))).scalar_one_or_none()


async def upsert(db: AsyncSession, user_id: str, origin_key: str, *, first_due: datetime | None = None, **fields: Any) -> tuple[Card, bool]:
    """Create a card once per origin. Returns (card, created)."""
    existing = await get_by_origin(db, user_id, origin_key)
    if existing is not None:
        return existing, False
    due = first_due or utcnow() + FIRST_REVIEW_UNSEEN
    card = Card(user_id=user_id, origin_key=origin_key, fsrs=srs.new_state(due), due_at=due, reps=0, lapses=0, **fields)
    db.add(card)
    await db.flush()
    return card, True


def seed(card: Card, rating: srs.RatingName, channel: str, answer: str = "", feedback: str = "", retention: float = 0.9) -> CardReview:
    """Record how the learner did when they first met the question, so FSRS starts from real evidence."""
    log = srs.review(card, rating, desired_retention=retention, min_delay=SEED_MIN_DELAY)
    return CardReview(card_id=card.id, rating=rating, channel=channel, answer=answer, feedback=feedback, log=log)


def _context(session: LearningSession | None, section: Section | None) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if session is not None:
        out.update(source_title=session.source_title, source_url=session.source_url, session_id=session.id)
    if section is not None:
        out.update(section=section.heading, section_id=section.id)
    return out


async def from_quiz_answer(db: AsyncSession, question: Question, choice: int, correct: bool, retention: float = 0.9) -> Card:
    session = await db.get(LearningSession, question.session_id) if question.session_id else None
    section = await db.get(Section, question.section_id) if question.section_id else None
    card, created = await upsert(
        db, question.user_id, f"quiz:{question.id}",
        kind="mcq", source="reading_quiz", question=question.text,
        options=question.rubric.get("options"), answer_index=question.rubric.get("answer_index"),
        reference=question.rubric.get("explanation", ""), context=_context(session, section),
        concept_ids=question.concept_ids or [], priority=2 if correct else 3,
    )
    if created:
        options = question.rubric.get("options", [])
        db.add(seed(card, "good" if correct else "again", "browser", answer=options[choice] if 0 <= choice < len(options) else "", retention=retention))
    return card


async def from_recall(db: AsyncSession, session: LearningSession, section: Section, concept_ids: list[str]) -> list[Card]:
    """Pressing Done on a recall card means you recalled it: seeded as a successful review."""
    items = (section.analysis or {}).get("recall_items") or []
    out = []
    for i, item in enumerate(items[:2]):
        if not item.get("answer"):
            continue
        card, created = await upsert(
            db, session.user_id, f"recall:{section.id}:{i}",
            kind="open", source="reading_recall", question=item["question"], reference=item["answer"],
            context=_context(session, section), concept_ids=concept_ids, priority=1,
        )
        if created:
            db.add(seed(card, "good", "browser"))
        out.append(card)
    return out


async def from_applied(db: AsyncSession, question: Question, score: float | None, answer: str = "", feedback: str = "") -> Card:
    """The longer question after a quiz. Answered in the browser: seeded with the rubric score. Only thought through
    (no written answer): due tomorrow, unseen."""
    session = await db.get(LearningSession, question.session_id) if question.session_id else None
    section = await db.get(Section, question.section_id) if question.section_id else None
    points = [p.get("point", "") for p in question.rubric.get("key_points", []) if p.get("point")]
    card, created = await upsert(
        db, question.user_id, f"applied:{question.id}",
        kind="open", source="reading_applied", question=question.text,
        reference="Key points: " + "; ".join(points) if points else question.rationale,
        context=_context(session, section), concept_ids=question.concept_ids or [], priority=3,
    )
    if created and score is not None:
        db.add(seed(card, _rating_from_score(score), "browser", answer=answer, feedback=feedback))
    return card


async def from_lookup(db: AsyncSession, user_id: str, concept_id: str, term: str, explanation: str, context: dict[str, Any]) -> Card:
    where = f" (as used in “{context['source_title']}”)" if context.get("source_title") else ""
    card, _ = await upsert(
        db, user_id, f"lookup:{concept_id}",
        kind="open", source="lookup", question=f"What does “{term}” mean{where}?",
        reference=explanation, context=context, concept_ids=[concept_id], priority=2,
    )
    return card


async def next_card(db: AsyncSession, user_id: str, *, due_only: bool, exclude: str | None = None) -> Card | None:
    """Due cards first (important and often-missed ones before the rest); on request, the next upcoming one."""
    now = utcnow()
    query = select(Card).where(Card.user_id == user_id, Card.status == "active")
    if exclude:
        query = query.where(Card.id != exclude)
    due = (
        await db.execute(query.where(Card.due_at <= now).order_by(Card.priority.desc(), Card.lapses.desc(), Card.due_at).limit(1))
    ).scalar_one_or_none()
    if due is not None or due_only:
        return due
    return (await db.execute(query.order_by(Card.due_at).limit(1))).scalar_one_or_none()


async def due_count(db: AsyncSession, user_id: str) -> int:
    rows = (await db.execute(select(Card.id).where(Card.user_id == user_id, Card.status == "active", Card.due_at <= utcnow()))).scalars().all()
    return len(rows)


def apply_review(db: AsyncSession, card: Card, rating: srs.RatingName, channel: str, answer: str = "", feedback: str = "", retention: float = 0.9) -> CardReview:
    log = srs.review(card, rating, desired_retention=retention)
    review = CardReview(card_id=card.id, rating=rating, channel=channel, answer=answer, feedback=feedback, log=log)
    db.add(review)
    return review
