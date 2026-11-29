import hashlib
import secrets
from datetime import timedelta

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from mnemo.agent import cards as card_store
from mnemo.agent.memory import as_utc
from mnemo.agent.orchestrator import Agent, session_lookups
from mnemo.api import schemas as s
from mnemo.db import get_db
from mnemo.llm import LLMError, LLMUnavailable
from mnemo.models import (
    AgentEvent,
    Capture,
    Card,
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
from mnemo.nexla import KnowledgeStatus

router = APIRouter()


def get_agent(request: Request) -> Agent:
    return request.app.state.agent


def llm_http_error(e: LLMError) -> HTTPException:
    if isinstance(e, LLMUnavailable):
        return HTTPException(503, f"Language model unavailable: {e}")
    return HTTPException(502, f"Language model error: {e}")


def hash_key(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


async def current_user(request: Request, authorization: str | None = Header(None), db: AsyncSession = Depends(get_db)) -> User | None:
    """In "keys" mode, the caller is whoever owns the bearer key. In "none" mode (local development) there is no check."""
    if request.app.state.settings.auth_mode == "none":
        return None
    scheme, _, key = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not key:
        raise HTTPException(401, "Missing API key. Add it in the mnemo extension's Settings.")
    user = (await db.execute(select(User).where(User.api_key_hash == hash_key(key.strip())))).scalar_one_or_none()
    if user is None:
        raise HTTPException(401, "Unknown API key.")
    return user


def _owns(viewer: User | None, user_id: str) -> None:
    if viewer is not None and viewer.id != user_id:
        raise HTTPException(404, "Not found")


async def _user(db: AsyncSession, user_id: str, viewer: User | None = None) -> User:
    _owns(viewer, user_id)
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "User not found")
    return user


async def _session(db: AsyncSession, session_id: str, viewer: User | None = None) -> LearningSession:
    session = await db.get(LearningSession, session_id)
    if session is None:
        raise HTTPException(404, "Session not found")
    _owns(viewer, session.user_id)
    return session


def user_out(user: User) -> s.UserOut:
    return s.UserOut(
        id=user.id,
        display_name=user.display_name,
        learning_goals=user.learning_goals or [],
        preferences=user.preferences or {},
        telegram_linked=user.telegram_chat_id is not None,
        created_at=user.created_at,
    )


async def question_out(db: AsyncSession, q: Question, with_attempts: bool = False) -> s.QuestionOut:
    concepts = (await db.execute(select(Concept).where(Concept.id.in_(q.concept_ids or [])))).scalars().all()
    attempts = []
    if with_attempts:
        rows = (await db.execute(select(LearningAttempt).where(LearningAttempt.question_id == q.id).order_by(LearningAttempt.created_at))).scalars()
        attempts = [s.AttemptOut(id=a.id, answer=a.answer, score=a.score, verdict=a.evaluation.get("verdict"), created_at=a.created_at) for a in rows]
    return s.QuestionOut(
        id=q.id,
        kind=q.kind,
        text=q.text,
        status=q.status,
        rationale=q.rationale,
        parent_question_id=q.parent_question_id,
        section_id=q.section_id,
        concepts=[s.ConceptRef(id=c.id, name=c.name) for c in concepts],
        provenance={**q.provenance, "external": [{k: v for k, v in e.items() if k != "excerpt"} | {"excerpt": e.get("excerpt", "")[:400]} for e in q.provenance.get("external", [])]},
        attempts=attempts,
        created_at=q.created_at,
    )


async def session_out(db: AsyncSession, session: LearningSession, resumed: bool = False) -> s.SessionOut:
    await db.refresh(session, ["sections"])
    section_out = []
    for sec in session.sections:
        names = (
            await db.execute(
                select(Concept.name).join(SectionConcept, SectionConcept.concept_id == Concept.id).where(SectionConcept.section_id == sec.id).order_by(SectionConcept.importance.desc())
            )
        ).scalars().all()
        a = sec.analysis or {}
        section_out.append(
            s.SectionOut(
                id=sec.id, heading=sec.heading, level=sec.level, position=sec.position, status=sec.status,
                analysis_status=sec.analysis_status, summary=a.get("summary"), difficulty=a.get("difficulty"),
                testworthy=a.get("testworthy"), concepts=list(names), char_count=len(sec.content),
                recalled=bool(a.get("recalled_at")),
            )
        )
    questions = (await db.execute(select(Question).where(Question.session_id == session.id).order_by(Question.created_at))).scalars().all()
    events = (await db.execute(select(AgentEvent).where(AgentEvent.session_id == session.id).order_by(AgentEvent.created_at.desc()).limit(20))).scalars().all()
    user_concepts = (await db.execute(select(Concept).where(Concept.user_id == session.user_id))).scalars().all()
    return s.SessionOut(
        id=session.id, user_id=session.user_id, source_url=session.source_url, source_title=session.source_title,
        status=session.status, current_position=session.current_position, progress=session.progress,
        created_at=session.created_at, resumed=resumed, sections=section_out,
        questions=[await question_out(db, q, with_attempts=True) for q in questions],
        events=[s.EventOut(kind=e.kind, summary=e.summary, data=e.data, created_at=e.created_at) for e in events],
        lookups=[s.LookupRef(**entry) for entry in session_lookups(list(user_concepts), session.id)],
    )


@router.get("/health")
async def health(request: Request) -> dict:
    agent = get_agent(request)
    return {
        "ok": True,
        "llm": {"provider": agent.llm.name, "model": agent.llm.model},
        "knowledge": {"provider": agent.knowledge.provider, "live": agent.knowledge.live},
    }


@router.post("/users", response_model=s.UserOut, status_code=201)
async def create_user(body: s.UserCreate, db: AsyncSession = Depends(get_db)):
    key = "mn_" + secrets.token_urlsafe(32)
    user = User(display_name=body.display_name, learning_goals=body.learning_goals, api_key_hash=hash_key(key))
    db.add(user)
    await db.commit()
    return user_out(user).model_copy(update={"api_key": key})


@router.get("/me", response_model=s.UserOut)
async def me(db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    if viewer is None:
        raise HTTPException(400, "Auth is off on this server; use /users/{id}.")
    return user_out(viewer)


@router.get("/users/{user_id}", response_model=s.UserOut)
async def read_user(user_id: str, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    return user_out(await _user(db, user_id, viewer))


@router.patch("/users/{user_id}/preferences", response_model=s.UserOut)
async def update_preferences(user_id: str, body: s.PreferencesUpdate, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    user = await _user(db, user_id, viewer)
    prefs = dict(user.preferences or {})
    for key in ("intervention_frequency", "difficulty", "question_formats", "capture_enabled"):
        value = getattr(body, key)
        if value is not None:
            prefs[key] = value
    user.preferences = prefs
    if body.learning_goals is not None:
        user.learning_goals = [g.strip() for g in body.learning_goals if g.strip()]
    await db.commit()
    return user_out(user)


@router.post("/users/{user_id}/telegram-link", response_model=s.TelegramLinkOut)
async def telegram_link(user_id: str, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    user = await _user(db, user_id, viewer)
    user.telegram_link_code = secrets.token_hex(4)
    await db.commit()
    return s.TelegramLinkOut(code=user.telegram_link_code, instructions=f"Send /link {user.telegram_link_code} to the mnemo bot on Telegram.")


@router.post("/sessions", response_model=s.SessionOut, status_code=201)
async def create_session(body: s.SessionCreate, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    await _user(db, body.user_id, viewer)
    url = str(body.source_url)
    existing = (
        await db.execute(
            select(LearningSession).where(LearningSession.user_id == body.user_id, LearningSession.source_url == url, LearningSession.status == "active")
        )
    ).scalars().first()
    if existing:
        return await session_out(db, existing, resumed=True)
    session = LearningSession(user_id=body.user_id, source_url=url, source_title=body.source_title.strip() or url)
    db.add(session)
    await db.commit()
    return await session_out(db, session)


@router.get("/sessions/{session_id}", response_model=s.SessionOut)
async def read_session(session_id: str, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    return await session_out(db, await _session(db, session_id, viewer))


@router.post("/sessions/{session_id}/sections", response_model=s.SessionOut)
async def submit_sections(
    session_id: str, body: s.SectionsSubmit, background: BackgroundTasks, request: Request, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)
):
    session = await _session(db, session_id, viewer)
    await db.refresh(session, ["sections"])
    if not session.sections:
        positions = set()
        for sec in sorted(body.sections, key=lambda x: x.position):
            if sec.position in positions or not sec.content.strip():
                continue
            positions.add(sec.position)
            db.add(Section(session_id=session.id, heading=sec.heading.strip() or f"Section {sec.position + 1}", level=sec.level, content=sec.content.strip(), position=sec.position))
        await db.commit()
    background.add_task(get_agent(request).analyze_session, session.id)
    return await session_out(db, session)


@router.post("/sessions/{session_id}/progress", response_model=s.SessionOut)
async def update_progress(session_id: str, body: s.ProgressUpdate, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    session = await _session(db, session_id, viewer)
    await db.refresh(session, ["sections"])
    session.current_position = body.position
    session.progress = max(session.progress, body.progress)
    done = set(body.completed_positions)
    for sec in session.sections:
        if sec.position in done and sec.status == "unread":
            sec.status = "read"
            sec.completed_at = utcnow()
    await db.commit()
    return await session_out(db, session)


@router.post("/sessions/{session_id}/intervene", response_model=s.InterventionOut)
async def intervene(session_id: str, body: s.InterveneRequest, request: Request, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    session = await _session(db, session_id, viewer)
    try:
        result = await get_agent(request).intervene(db, session, body.trigger, body.section_position)
    except LLMError as e:
        raise llm_http_error(e) from e
    return s.InterventionOut(
        action=result.action,
        rationale=result.rationale,
        question=await question_out(db, result.question) if result.question else None,
        trace=[s.TraceStepOut(**t.as_dict()) for t in result.trace],
    )


@router.post("/sessions/{session_id}/questions/{question_id}/dismiss", response_model=s.QuestionOut)
async def dismiss_question(session_id: str, question_id: str, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    await _session(db, session_id, viewer)
    q = await db.get(Question, question_id)
    if q is None or q.session_id != session_id:
        raise HTTPException(404, "Question not found")
    if q.status == "open":
        q.status = "dismissed"
        if q.kind in ("apply", "explain") and q.channel == "extension":
            # "I thought it through": no written answer, so it comes back unseen tomorrow.
            await card_store.from_applied(db, q, None)
        await db.commit()
    return await question_out(db, q)


@router.post("/sessions/{session_id}/answers", response_model=s.EvaluationOut)
async def submit_answer(session_id: str, body: s.AnswerSubmit, request: Request, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    await _session(db, session_id, viewer)
    q = await db.get(Question, body.question_id)
    if q is None or q.session_id != session_id:
        raise HTTPException(404, "Question not found in this session")
    if q.kind == "quiz":
        raise HTTPException(400, "Quiz questions are answered with /quiz/{question_id}/answer")
    if q.status != "open":
        raise HTTPException(409, "This question has already been answered")
    try:
        result = await get_agent(request).evaluate(db, q, body.answer.strip())
    except LLMError as e:
        raise llm_http_error(e) from e
    ev = result.evaluation
    return s.EvaluationOut(
        attempt_id=result.attempt.id,
        score=result.score,
        verdict=ev.verdict,
        criteria=[c.model_dump() for c in ev.criteria],
        covered_points=ev.covered_points,
        missing_points=ev.missing_points,
        missing_concepts=ev.missing_concepts,
        misconceptions=ev.misconceptions,
        feedback=ev.feedback,
        follow_up=await question_out(db, result.follow_up) if result.follow_up else None,
        mastery_updates=[
            s.MasteryUpdateOut(concept_id=c.concept_id, concept=c.concept, before=c.before, after=c.after, confidence=c.confidence, next_review_at=c.next_review_at)
            for c in result.mastery_changes
        ],
    )


@router.post("/sessions/{session_id}/sections/{position}/recall", response_model=s.RecallOut)
async def recall(session_id: str, position: int, request: Request, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    session = await _session(db, session_id, viewer)
    try:
        section, questions = await get_agent(request).recall_prompts(db, session, position)
    except LookupError as e:
        raise HTTPException(404, str(e)) from e
    except LLMError as e:
        raise llm_http_error(e) from e
    return s.RecallOut(
        section_id=section.id, position=section.position, heading=section.heading, questions=questions,
        recalled=bool((section.analysis or {}).get("recalled_at")),
    )


@router.post("/sessions/{session_id}/sections/{position}/recalled", response_model=s.SessionOut)
async def recalled(session_id: str, position: int, request: Request, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    session = await _session(db, session_id, viewer)
    try:
        await get_agent(request).mark_recalled(db, session, position)
    except LookupError as e:
        raise HTTPException(404, str(e)) from e
    return await session_out(db, session)


@router.post("/sessions/{session_id}/quiz", response_model=s.QuizOut)
async def quiz(session_id: str, body: s.QuizRequest, request: Request, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    session = await _session(db, session_id, viewer)
    try:
        questions = await get_agent(request).quiz(db, session, body.scope, body.positions, body.count)
    except LookupError as e:
        raise HTTPException(404, str(e)) from e
    except LLMError as e:
        raise llm_http_error(e) from e
    names = {
        c.id: c.name
        for c in (await db.execute(select(Concept).where(Concept.id.in_([i for q in questions for i in q.concept_ids])))).scalars()
    }
    return s.QuizOut(
        scope=body.scope,
        items=[
            s.QuizItemOut(
                id=q.id, question=q.text, options=q.rubric["options"],
                concept=names.get(q.concept_ids[0]) if q.concept_ids else None,
                section=(q.provenance.get("article") or {}).get("section"),
            )
            for q in questions
        ],
    )


@router.post("/sessions/{session_id}/quiz/{question_id}/answer", response_model=s.QuizResultOut)
async def answer_quiz(session_id: str, question_id: str, body: s.QuizChoice, request: Request, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    await _session(db, session_id, viewer)
    q = await db.get(Question, question_id)
    if q is None or q.session_id != session_id or q.kind != "quiz":
        raise HTTPException(404, "Quiz question not found in this session")
    if q.status != "open":
        raise HTTPException(409, "This question has already been answered")
    try:
        result = await get_agent(request).answer_quiz(db, q, body.choice)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    return s.QuizResultOut(
        correct=result.correct, answer_index=result.answer_index, explanation=result.explanation,
        mastery_updates=[
            s.MasteryUpdateOut(concept_id=c.concept_id, concept=c.concept, before=c.before, after=c.after, confidence=c.confidence, next_review_at=c.next_review_at)
            for c in result.mastery_changes
        ],
    )


@router.post("/sessions/{session_id}/applied", response_model=s.InterventionOut)
async def applied(session_id: str, body: s.RangeRequest, request: Request, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    session = await _session(db, session_id, viewer)
    try:
        result = await get_agent(request).applied_question(db, session, body.positions)
    except LookupError as e:
        raise HTTPException(404, str(e)) from e
    except LLMError as e:
        raise llm_http_error(e) from e
    return s.InterventionOut(
        action=result.action,
        rationale=result.rationale,
        question=await question_out(db, result.question) if result.question else None,
        trace=[s.TraceStepOut(**t.as_dict()) for t in result.trace],
    )


@router.post("/sessions/{session_id}/lookups", response_model=s.LookupOut)
async def lookup(session_id: str, body: s.LookupRequest, request: Request, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    session = await _session(db, session_id, viewer)
    user = await _user(db, session.user_id, viewer)
    try:
        out = await get_agent(request).lookup(db, user, session, body.term, body.context)
    except LLMError as e:
        raise llm_http_error(e) from e
    return s.LookupOut(
        concept_id=out.concept.id, term=out.concept.name, short_definition=out.result.short_definition,
        explanation=out.result.explanation, review_at=out.review_at,
    )


def _status(m: Mastery | None) -> str:
    if m is None or not m.attempts:
        return "new"
    if m.mastery_estimate < 0.45:
        return "gap"
    if m.mastery_estimate < 0.75:
        return "learning"
    return "solid"


@router.get("/users/{user_id}/knowledge", response_model=s.KnowledgeOut)
async def knowledge(user_id: str, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    await _user(db, user_id, viewer)
    rows = (
        await db.execute(
            select(Concept, Mastery)
            .outerjoin(Mastery, (Mastery.concept_id == Concept.id) & (Mastery.user_id == user_id))
            .where(Concept.user_id == user_id)
            .order_by(Concept.created_at.desc())
        )
    ).all()
    reviews = {
        r.concept_id: r
        for r in (await db.execute(select(Review).where(Review.user_id == user_id, Review.status == "scheduled"))).scalars()
    }
    now = utcnow()
    concepts = [
        s.ConceptKnowledge(
            id=c.id, name=c.name, description=c.description,
            first_seen_in=c.source_reference.get("source_title"), source_url=c.source_reference.get("source_url"),
            mastery=m.mastery_estimate if m else None, confidence=m.confidence if m else None, attempts=m.attempts if m else 0,
            misconceptions=m.misconceptions if m else [], missing_points=m.missing_points if m else [],
            last_reviewed=m.last_reviewed if m else None,
            next_review_at=reviews[c.id].due_at if c.id in reviews else None,
            status=_status(m),
            looked_up=bool(c.source_reference.get("lookups")),
            explanation=(c.source_reference.get("lookups") or [{}])[-1].get("explanation"),
        )
        for c, m in rows
    ]
    names = {c.id: c.name for c, _ in rows}
    relations = [
        s.RelationOut(from_concept=names.get(r.from_concept_id, "?"), to_concept=names.get(r.to_concept_id, "?"), relation=r.relation, evidence=r.evidence)
        for r in (await db.execute(select(ConceptRelation).where(ConceptRelation.user_id == user_id))).scalars()
    ]
    assessed = [c for c in concepts if c.attempts]
    due = [
        s.ConceptRef(id=c.id, name=c.name)
        for c in sorted(concepts, key=lambda c: c.next_review_at or now)
        if c.next_review_at and as_utc(c.next_review_at) <= now + timedelta(hours=12)
    ]
    return s.KnowledgeOut(
        user_id=user_id,
        summary={
            "concepts": len(concepts),
            "assessed": len(assessed),
            "solid": sum(1 for c in concepts if c.status == "solid"),
            "gaps": sum(1 for c in concepts if c.status == "gap"),
            "average_mastery": round(sum(c.mastery or 0 for c in assessed) / len(assessed), 2) if assessed else None,
        },
        concepts=concepts,
        relations=relations,
        due_reviews=due,
    )


@router.get("/knowledge/status", response_model=KnowledgeStatus)
async def knowledge_status(request: Request):
    return await get_agent(request).knowledge.status()


# --- Conversations captured from Claude Code (and later other agents) ---------------------------------------


@router.post("/capture", response_model=s.CaptureOut, status_code=202)
async def capture(body: s.CaptureIn, background: BackgroundTasks, request: Request, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    user = viewer or await _user(db, body.user_id or "")
    existing = (
        await db.execute(
            select(Capture).where(Capture.user_id == user.id, Capture.source == body.source, Capture.session_key == body.session_key, Capture.event_id == body.event_id)
        )
    ).scalar_one_or_none()
    if existing is not None:
        return s.CaptureOut(id=existing.id, status=existing.status, duplicate=True)
    if not (user.preferences or {}).get("capture_enabled", True):
        return s.CaptureOut(id="", status="paused")
    cap = Capture(
        user_id=user.id, source=body.source, session_key=body.session_key, event_id=body.event_id, project=body.project,
        chars=len(body.transcript), extraction={"transcript": body.transcript},
    )
    db.add(cap)
    await db.commit()
    background.add_task(get_agent(request).process_capture, cap.id)
    return s.CaptureOut(id=cap.id, status="pending")


@router.get("/cards", response_model=s.CardsOut)
async def list_cards(user_id: str | None = None, db: AsyncSession = Depends(get_db), viewer: User | None = Depends(current_user)):
    user = viewer or await _user(db, user_id or "")
    rows = (await db.execute(select(Card).where(Card.user_id == user.id, Card.status == "active").order_by(Card.due_at))).scalars().all()
    now = utcnow()
    captures = (await db.execute(select(Capture).where(Capture.user_id == user.id).order_by(Capture.created_at.desc()).limit(20))).scalars().all()
    return s.CardsOut(
        total=len(rows),
        due=sum(1 for c in rows if as_utc(c.due_at) <= now),
        by_source={src: sum(1 for c in rows if c.source == src) for src in {c.source for c in rows}},
        upcoming=[s.CardRef(id=c.id, question=c.question, source=c.source, due_at=c.due_at, reps=c.reps) for c in rows[:20]],
        captures=[s.CaptureRef(id=c.id, title=c.title, status=c.status, project=c.project, created_at=c.created_at) for c in captures],
    )


# --- Telegram ---------------------------------------------------------------------------------------------


@router.post("/telegram/webhook", include_in_schema=False)
async def telegram_webhook(request: Request, background: BackgroundTasks, x_telegram_bot_api_secret_token: str | None = Header(None)):
    settings = request.app.state.settings
    bot = getattr(request.app.state, "bot", None)
    if bot is None or not settings.telegram_webhook_secret or not secrets.compare_digest(x_telegram_bot_api_secret_token or "", settings.telegram_webhook_secret):
        raise HTTPException(403, "Forbidden")
    background.add_task(bot.handle_update, await request.json())
    return {"ok": True}


@router.post("/tick", include_in_schema=False)
async def tick(request: Request, authorization: str | None = Header(None)):
    settings = request.app.state.settings
    if not settings.tick_secret or not secrets.compare_digest(authorization or "", f"Bearer {settings.tick_secret}"):
        raise HTTPException(403, "Forbidden")
    bot = getattr(request.app.state, "bot", None)
    return {"sent": await bot.tick() if bot else 0}
