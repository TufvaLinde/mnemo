import asyncio
import json
import logging
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from mnemo.agent import cards as card_store
from mnemo.agent import memory
from mnemo.agent.policy import should_consider_intervening
from mnemo.agent.prompts import (
    ANALYSIS_SYSTEM,
    CAPTURE_SYSTEM,
    EVALUATOR_SYSTEM,
    GRADE_SYSTEM,
    LOOKUP_SYSTEM,
    PLANNER_SYSTEM,
    QUIZ_SYSTEM,
    RECALL_SYSTEM,
)
from mnemo.agent.schemas import (
    INTERVENTION_TOOL_SCHEMA,
    CaptureExtraction,
    CardGrade,
    Evaluation,
    InterventionProposal,
    LookupResult,
    QuizDraft,
    RecallSet,
    SectionAnalysis,
)
from mnemo.llm import LLMError, LLMProvider, ToolResult, ToolSpec
from mnemo.models import (
    Concept,
    ConceptRelation,
    LearningAttempt,
    Capture,
    Card,
    LearningSession,
    Question,
    Review,
    Section,
    SectionConcept,
    User,
    utcnow,
)
from mnemo.nexla import ExternalDocument, KnowledgeProvider, NexlaError

log = logging.getLogger(__name__)

MAX_PLANNER_TURNS = 7
MAX_FOLLOW_UP_DEPTH = 2
QUIZ_CONTEXT_CHARS = 30_000
QUIZ_OBSERVATION = {True: 0.8, False: 0.25}
CRITERION_WEIGHTS = {"correctness": 0.4, "completeness": 0.3, "relationships": 0.15, "application": 0.15}

PLANNER_TOOLS = [
    ToolSpec(
        name="get_learner_history",
        description="Look up what the learner has demonstrated about named concepts: mastery, misconceptions, "
        "previous questions and where they first met the concept.",
        input_schema={
            "type": "object",
            "additionalProperties": False,
            "required": ["concepts"],
            "properties": {"concepts": {"type": "array", "items": {"type": "string"}}},
        },
    ),
    ToolSpec(
        name="search_external_knowledge",
        description="Search the learner's connected external knowledge sources (via Nexla) for reference material. "
        "Returns ranked snippets with refs and source provenance. Use only when outside context would make the "
        "question better, e.g. to compare the current concept with an earlier one.",
        input_schema={
            "type": "object",
            "additionalProperties": False,
            "required": ["query"],
            "properties": {"query": {"type": "string"}},
        },
    ),
    ToolSpec(
        name="retrieve_reference_material",
        description="Retrieve the full text of one external document by the ref returned from search_external_knowledge.",
        input_schema={
            "type": "object",
            "additionalProperties": False,
            "required": ["ref"],
            "properties": {"ref": {"type": "string"}},
        },
    ),
    ToolSpec(
        name="get_source_context",
        description="Describe an external source (what system it comes from, what it contains) by its source_ref.",
        input_schema={
            "type": "object",
            "additionalProperties": False,
            "required": ["source_ref"],
            "properties": {"source_ref": {"type": "string"}},
        },
    ),
    ToolSpec(
        name="propose_intervention",
        description="Submit your final decision. Call exactly once, last.",
        input_schema=INTERVENTION_TOOL_SCHEMA,
    ),
]


@dataclass
class TraceStep:
    kind: str
    label: str
    detail: dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {"kind": self.kind, "label": self.label, "detail": self.detail}


@dataclass
class InterventionResult:
    action: str
    rationale: str
    question: Question | None
    trace: list[TraceStep]


@dataclass
class QuizChoiceResult:
    correct: bool
    answer_index: int
    explanation: str
    mastery_changes: list[memory.MasteryChange]


@dataclass
class LookupOutcome:
    concept: Concept
    result: LookupResult
    review_at: Any


def _sections_text(sections: list[Section], budget: int) -> str:
    per = max(800, budget // max(1, len(sections)))
    parts = []
    for s in sections:
        body = s.content if len(s.content) <= per else s.content[:per] + " …"
        parts.append(f"### {s.position + 1}. {s.heading}\n{body}")
    return "\n\n".join(parts)


def session_lookups(concepts: list[Concept], session_id: str) -> list[dict[str, Any]]:
    out = []
    for c in concepts:
        for entry in c.source_reference.get("lookups", []):
            if entry.get("session_id") == session_id:
                out.append({"concept_id": c.id, "term": c.name, "selected": entry.get("selected", c.name), "explanation": entry.get("explanation", "")})
    return out


@dataclass
class EvaluationResult:
    attempt: LearningAttempt
    evaluation: Evaluation
    score: float
    follow_up: Question | None
    mastery_changes: list[memory.MasteryChange]


def weighted_score(evaluation: Evaluation) -> float:
    total, weight = 0.0, 0.0
    for c in evaluation.criteria:
        w = CRITERION_WEIGHTS.get(c.criterion, 0.0)
        total += w * min(4, max(0, c.score)) / 4
        weight += w
    return round(total / weight, 3) if weight else 0.0


def _doc_summary(doc: ExternalDocument) -> dict[str, Any]:
    return {
        "ref": doc.ref,
        "title": doc.title,
        "snippet": doc.snippet,
        "source": doc.provenance.source_name,
        "source_ref": doc.provenance.source_ref,
        "provider": doc.provenance.provider,
        "live": doc.provenance.live,
        "score": doc.score,
    }


def _provenance_entry(doc: ExternalDocument) -> dict[str, Any]:
    p = doc.provenance.model_dump(mode="json")
    return {"ref": doc.ref, "title": doc.title, "excerpt": doc.content[:1500], **p}


class PlanRun:
    def __init__(self, agent: "Agent", db: AsyncSession, user: User):
        self.agent = agent
        self.db = db
        self.user = user
        self.seen_docs: dict[str, ExternalDocument] = {}
        self.retrieved: set[str] = set()
        self.trace: list[TraceStep] = []

    async def run_tool(self, name: str, args: dict[str, Any]) -> tuple[str, bool]:
        knowledge = self.agent.knowledge
        try:
            if name == "get_learner_history":
                concepts = await memory.find_concepts(self.db, self.user.id, args.get("concepts", []))
                history = await memory.concept_history(self.db, self.user.id, concepts)
                self.trace.append(TraceStep("memory", f"Checked learner history for {', '.join(args.get('concepts', []))}", {"found": [h["concept"] for h in history]}))
                return json.dumps(history or {"note": "No history for these concepts."}), False
            if name == "search_external_knowledge":
                docs = await knowledge.search(args["query"], limit=4)
                for d in docs:
                    self.seen_docs[d.ref] = d
                self.trace.append(
                    TraceStep(
                        "external",
                        f"Searched {self._label()} for “{args['query']}”",
                        {"provider": knowledge.provider, "live": knowledge.live, "results": [_doc_summary(d) for d in docs]},
                    )
                )
                return json.dumps({"provider": knowledge.provider, "live": knowledge.live, "results": [_doc_summary(d) for d in docs]}), False
            if name == "retrieve_reference_material":
                doc = await knowledge.retrieve(args["ref"])
                self.seen_docs[doc.ref] = doc
                self.retrieved.add(doc.ref)
                self.trace.append(TraceStep("external", f"Retrieved “{doc.title}” from {doc.provenance.source_name}", {"ref": doc.ref, "provider": doc.provenance.provider, "live": doc.provenance.live}))
                return json.dumps({**_doc_summary(doc), "content": doc.content}), False
            if name == "get_source_context":
                info = await knowledge.source_context(args["source_ref"])
                self.trace.append(TraceStep("external", f"Inspected source “{info.name}”", {"source_ref": info.ref}))
                return info.model_dump_json(), False
        except NexlaError as e:
            self.trace.append(TraceStep("external_error", f"External knowledge unavailable: {e}", {"tool": name}))
            return f"External knowledge unavailable: {e}. Continue without it.", True
        return f"Unknown tool {name}", True

    def _label(self) -> str:
        k = self.agent.knowledge
        return "Nexla sources" if k.provider == "nexla" else "mock knowledge sources (not live Nexla)" if k.provider == "mock" else "external sources"


class Agent:
    def __init__(self, llm: LLMProvider, knowledge: KnowledgeProvider, sessionmaker: async_sessionmaker[AsyncSession]):
        self.llm = llm
        self.knowledge = knowledge
        self.sessionmaker = sessionmaker
        self._write_lock = asyncio.Lock()
        self._section_locks: dict[str, asyncio.Lock] = {}
        self._analysis_sem = asyncio.Semaphore(4)

    async def analyze_session(self, session_id: str) -> None:
        async with self.sessionmaker() as db:
            ids = (
                await db.execute(select(Section.id).where(Section.session_id == session_id, Section.analysis_status.in_(["pending", "failed"])).order_by(Section.position))
            ).scalars().all()

        async def one(section_id: str) -> None:
            async with self._analysis_sem, self.sessionmaker() as db:
                try:
                    await self.analyze_section(db, section_id)
                except Exception:
                    log.exception("analysis failed for section %s", section_id)

        await asyncio.gather(*(one(i) for i in ids))

    async def analyze_section(self, db: AsyncSession, section_id: str) -> Section:
        lock = self._section_locks.setdefault(section_id, asyncio.Lock())
        async with lock:
            section = await db.get(Section, section_id)
            assert section is not None
            await db.refresh(section)
            if section.analysis_status == "done":
                return section
            session = await db.get(LearningSession, section.session_id)
            assert session is not None
            known = (await db.execute(select(Concept.name).where(Concept.user_id == session.user_id).limit(80))).scalars().all()
            prompt = (
                f"Source: {session.source_title} ({session.source_url})\n"
                f"Section {section.position + 1}: {section.heading}\n\n"
                f"<section>\n{section.content}\n</section>\n\n"
                f"Learner's known concepts: {', '.join(known) if known else '(none yet)'}"
            )
            try:
                analysis = await self.llm.structured(system=ANALYSIS_SYSTEM, prompt=prompt, schema=SectionAnalysis, purpose="analyze_section")
            except LLMError as e:
                section.analysis_status = "failed"
                section.analysis = {"error": str(e)}
                await db.commit()
                raise
            async with self._write_lock:
                await self._persist_analysis(db, session, section, analysis)
                await db.commit()
            return section

    async def _persist_analysis(self, db: AsyncSession, session: LearningSession, section: Section, analysis: SectionAnalysis) -> None:
        by_name: dict[str, Concept] = {}
        for ec in analysis.concepts[:6]:
            concept = await memory.get_or_create_concept(
                db,
                session.user_id,
                ec.name,
                ec.description,
                {"session_id": session.id, "source_title": session.source_title, "source_url": session.source_url, "section_id": section.id, "section": section.heading},
            )
            by_name[memory.slugify(ec.name)] = concept
            link = await db.get(SectionConcept, (section.id, concept.id))
            if link is None:
                db.add(
                    SectionConcept(
                        section_id=section.id,
                        concept_id=concept.id,
                        importance=min(1.0, max(0.0, ec.importance)),
                        definition=ec.definition,
                        examples=ec.examples[:4],
                        applications=ec.applications[:4],
                    )
                )
        await db.flush()
        new_relations = []
        for rel in analysis.relations[:10]:
            ends = []
            for name in (rel.from_concept, rel.to_concept):
                c = by_name.get(memory.slugify(name))
                if c is None:
                    matches = await memory.find_concepts(db, session.user_id, [name])
                    c = matches[0] if matches else None
                ends.append(c)
            a, b = ends
            if a is None or b is None or a.id == b.id:
                continue
            exists = (
                await db.execute(
                    select(ConceptRelation).where(
                        ConceptRelation.from_concept_id == a.id, ConceptRelation.to_concept_id == b.id, ConceptRelation.relation == rel.relation
                    )
                )
            ).scalar_one_or_none()
            if exists is None:
                db.add(ConceptRelation(user_id=session.user_id, from_concept_id=a.id, to_concept_id=b.id, relation=rel.relation, evidence=rel.evidence))
                new_relations.append(f"{a.name} —{rel.relation}→ {b.name}")
        section.analysis = analysis.model_dump()
        section.analysis_status = "done"
        await memory.log_event(
            db,
            session.user_id,
            "analysis",
            f"Analysed “{section.heading}”: {len(analysis.concepts)} concepts",
            {"section_id": section.id, "concepts": [c.name for c in analysis.concepts], "relations": new_relations},
            session_id=session.id,
        )

    async def intervene(self, db: AsyncSession, session: LearningSession, trigger: str, section_position: int | None) -> InterventionResult:
        user = await db.get(User, session.user_id)
        assert user is not None
        await db.refresh(session, ["sections"])
        sections = session.sections
        position = section_position if section_position is not None else session.current_position
        section = next((s for s in sections if s.position == position), None)
        if section is None and sections:
            section = sections[-1]
        session_questions = (await db.execute(select(Question).where(Question.session_id == session.id))).scalars().all()

        trace: list[TraceStep] = []
        if section is not None and section.analysis_status != "done":
            try:
                section = await self.analyze_section(db, section.id)
                trace.append(TraceStep("analysis", f"Analysed “{section.heading}” on demand"))
            except LLMError as e:
                trace.append(TraceStep("analysis_error", f"Could not analyse section: {e}"))

        decision = should_consider_intervening(trigger, user, session, section, list(session_questions))
        trace.append(TraceStep("policy", decision.reason, {"trigger": trigger, "proceed": decision.proceed}))
        if not decision.proceed:
            await memory.log_event(db, user.id, "intervention", f"Continue reading: {decision.reason}", {"trace": [t.as_dict() for t in trace]}, session_id=session.id)
            await db.commit()
            return InterventionResult("continue", decision.reason, None, trace)

        assert section is not None
        links = await memory.section_concepts(db, section.id)
        concept_ids = [c.id for c, _ in links]
        prior = await memory.related_prior_concepts(db, user.id, concept_ids, exclude_session=session.id)
        seen_before = [c for c, _ in links if c.source_reference.get("session_id") not in (None, session.id)]
        history = await memory.concept_history(db, user.id, list({c.id: c for c in [*prior, *seen_before, *(c for c, _ in links)]}.values()))
        profile = await memory.learner_profile(db, user)
        prev_questions = await memory.previous_question_texts(db, user.id, concept_ids + [c.id for c in prior], session.id)
        if prior or seen_before:
            trace.append(TraceStep("memory", "Found connections to earlier learning", {"concepts": [c.name for c in [*prior, *seen_before]]}))

        context = self._planner_context(trigger, session, section, sections, links, history, profile, prev_questions, prior)
        run = PlanRun(self, db, user)
        run.trace = trace
        proposal = await self._plan(run, context, prev_questions)

        question = None
        if proposal.action != "continue" and proposal.question.strip():
            question = await self._store_question(db, user, session, section, proposal, run)
        trace.append(TraceStep("decision", proposal.rationale, {"action": proposal.action}))
        await memory.log_event(
            db, user.id, "intervention", f"{proposal.action}: {proposal.question[:120] or proposal.rationale}",
            {"trace": [t.as_dict() for t in trace]}, session_id=session.id, question_id=question.id if question else None,
        )
        await db.commit()
        return InterventionResult(proposal.action, proposal.rationale, question, trace)

    async def review(self, db: AsyncSession, user: User, concept: Concept, channel: str = "telegram") -> InterventionResult:
        grounding = await memory.concept_grounding(db, concept.id)
        history = await memory.concept_history(db, user.id, [concept])
        profile = await memory.learner_profile(db, user)
        prev_questions = await memory.previous_question_texts(db, user.id, [concept.id], None)
        sources = "\n\n".join(
            f"From “{g['source_title']}”, section “{g['section']}”:\n<section>\n{g['content']}\n</section>" for g in grounding[:2]
        ) or f"Concept description: {concept.description}"
        context = (
            "## Moment\ntrigger: spaced review away from the article (the learner is not reading right now).\n"
            "Choose revisit, recall, explain or apply; do not choose continue.\n\n"
            f"## Learner\n{json.dumps(profile, default=str)}\n\n"
            f"## Concept due for review: {concept.name}\n{json.dumps(history, default=str)}\n\n"
            f"## Original material\n{sources}\n\n"
            "## Questions already asked (never repeat these)\n" + ("\n".join(f"- {q}" for q in prev_questions) or "(none)")
        )
        run = PlanRun(self, db, user)
        run.trace.append(TraceStep("policy", f"Review of “{concept.name}” is due", {"trigger": "review"}))
        proposal = await self._plan(run, context, prev_questions)
        if proposal.action == "continue" or not proposal.question.strip():
            proposal = proposal.model_copy(update={"action": "revisit"})
        if not proposal.question.strip():
            raise LLMError("review produced no question")
        if not proposal.target_concepts:
            proposal.target_concepts = [concept.name]
        section = await db.get(Section, grounding[0]["section_id"]) if grounding else None
        question = await self._store_question(db, user, None, section, proposal, run, channel=channel, grounding=grounding[:1])
        await memory.log_event(db, user.id, "review", f"Review question on {concept.name}", {"trace": [t.as_dict() for t in run.trace]}, question_id=question.id)
        await db.commit()
        return InterventionResult(proposal.action, proposal.rationale, question, run.trace)

    def _planner_context(
        self, trigger: str, session: LearningSession, section: Section, sections: list[Section], links, history, profile, prev_questions, prior
    ) -> str:
        concept_lines = "\n".join(
            f"- {c.name} (importance {sc.importance:.1f}): {sc.definition}" for c, sc in links
        ) or "(none extracted)"
        outline = "\n".join(f"{'→' if s.id == section.id else ' '} {s.position + 1}. {s.heading}" for s in sections)
        analysis = section.analysis or {}
        return (
            f"## Moment\ntrigger: {trigger}\n\n"
            f"## Learner\n{json.dumps(profile, default=str)}\n\n"
            f"## Current reading\nArticle: {session.source_title} ({session.source_url})\nOutline:\n{outline}\n\n"
            f"Section just completed: {section.heading}\n<section>\n{section.content}\n</section>\n"
            f"Summary: {analysis.get('summary', '')}\nDifficulty: {analysis.get('difficulty', 'unknown')}\n\n"
            f"Concepts in this section:\n{concept_lines}\n\n"
            "## Learner history for these and connected concepts\n"
            f"{json.dumps(history, default=str) if history else '(no prior history)'}\n\n"
            "## Connected concepts from earlier reading\n"
            + ("\n".join(f"- {c.name}: {c.description} (first met in “{c.source_reference.get('source_title')}”)" for c in prior) or "(none)")
            + "\n\n## Questions already asked (never repeat these)\n"
            + ("\n".join(f"- {q}" for q in prev_questions) or "(none)")
        )

    async def _plan(self, run: PlanRun, context: str, prev_questions: list[str]) -> InterventionProposal:
        messages: list[dict[str, Any]] = [{"role": "user", "content": context}]
        nudged = rejected_duplicate = False
        for _ in range(MAX_PLANNER_TURNS):
            turn = await self.llm.tool_turn(system=PLANNER_SYSTEM, messages=messages, tools=PLANNER_TOOLS, purpose="plan_intervention")
            messages.append(turn.assistant_message)
            if not turn.tool_calls:
                if nudged:
                    break
                nudged = True
                messages.append({"role": "user", "content": "Please finish by calling propose_intervention."})
                continue
            results: list[ToolResult] = []
            final: InterventionProposal | None = None
            for call in turn.tool_calls:
                if call.name == "propose_intervention":
                    proposal = InterventionProposal.model_validate(call.input)
                    if proposal.action != "continue" and memory.is_duplicate_question(proposal.question, prev_questions) and not rejected_duplicate:
                        rejected_duplicate = True
                        run.trace.append(TraceStep("dedupe", "Rejected a question too similar to one already asked"))
                        results.append(ToolResult(call.id, "Rejected: this duplicates a question the learner was already asked. Propose a different question.", True))
                        continue
                    final = proposal
                    results.append(ToolResult(call.id, "Recorded."))
                else:
                    content, is_error = await run.run_tool(call.name, call.input)
                    results.append(ToolResult(call.id, content, is_error))
            if final is not None:
                return final
            messages.append(self.llm.tool_results_message(results))
        raise LLMError("The planner did not reach a decision")

    async def _store_question(
        self, db: AsyncSession, user: User, session: LearningSession | None, section: Section | None,
        proposal: InterventionProposal, run: PlanRun, channel: str = "extension", grounding: list[dict[str, Any]] | None = None,
    ) -> Question:
        concepts = await memory.find_concepts(db, user.id, proposal.target_concepts)
        if not concepts and section is not None:
            concepts = [c for c, _ in (await memory.section_concepts(db, section.id))[:1]]
        verified, dropped = [], []
        for ref in proposal.used_external_refs:
            doc = run.seen_docs.get(ref)
            (verified if doc is not None and ref in run.retrieved else dropped).append(doc or ref)
        if dropped:
            run.trace.append(TraceStep("provenance", "Dropped external refs that were not actually retrieved", {"refs": [d if isinstance(d, str) else d.ref for d in dropped]}))
        prior = [
            c for c in await memory.find_concepts(db, user.id, proposal.prior_concepts_used)
            if session is None or c.source_reference.get("session_id") != session.id
        ]
        article = None
        if session is not None and section is not None:
            article = {"url": session.source_url, "title": session.source_title, "section": section.heading, "section_id": section.id}
        elif grounding:
            g = grounding[0]
            article = {"url": g["source_url"], "title": g["source_title"], "section": g["section"], "section_id": g["section_id"]}
        provenance = {
            "article": article,
            "external": [_provenance_entry(d) for d in verified],
            "prior_concepts": [{"name": c.name, "first_seen_in": c.source_reference.get("source_title")} for c in prior],
            "knowledge_provider": {"provider": self.knowledge.provider, "live": self.knowledge.live},
        }
        question = Question(
            user_id=user.id,
            session_id=session.id if session else None,
            section_id=section.id if section else None,
            channel=channel,
            kind=proposal.action,
            text=proposal.question.strip(),
            concept_ids=[c.id for c in concepts],
            rubric=proposal.rubric.model_dump(),
            provenance=provenance,
            rationale=proposal.rationale,
        )
        db.add(question)
        await db.flush()
        return question

    async def evaluate(self, db: AsyncSession, question: Question, answer: str) -> EvaluationResult:
        user = await db.get(User, question.user_id)
        assert user is not None
        thread = []
        parent_id = question.parent_question_id
        depth = 0
        while parent_id:
            depth += 1
            parent = await db.get(Question, parent_id)
            if parent is None:
                break
            prev = (await db.execute(select(LearningAttempt).where(LearningAttempt.question_id == parent.id).order_by(LearningAttempt.created_at.desc()))).scalars().first()
            thread.insert(0, {"question": parent.text, "answer": prev.answer if prev else None})
            parent_id = parent.parent_question_id

        concepts = (await db.execute(select(Concept).where(Concept.id.in_(question.concept_ids or [])))).scalars().all()
        section = await db.get(Section, question.section_id) if question.section_id else None
        external = question.provenance.get("external", [])
        prompt = (
            f"## Question ({question.kind})\n{question.text}\n\n"
            f"## Target concepts\n{', '.join(c.name for c in concepts) or '(unspecified)'}\n\n"
            f"## Rubric\n{json.dumps(question.rubric)}\n\n"
            + (f"## Source section: {section.heading}\n<section>\n{section.content}\n</section>\n\n" if section else "")
            + "".join(f"## External reference: {e['title']} ({e['source_name']})\n{e.get('excerpt', '')}\n\n" for e in external)
            + ("## Earlier in this exchange\n" + json.dumps(thread) + "\n\n" if thread else "")
            + f"## Learner's answer\n<answer>\n{answer}\n</answer>"
        )
        evaluation = await self.llm.structured(system=EVALUATOR_SYSTEM, prompt=prompt, schema=Evaluation, purpose="evaluate_answer")
        score = weighted_score(evaluation)

        attempt = LearningAttempt(user_id=user.id, question_id=question.id, answer=answer, evaluation=evaluation.model_dump(), score=score)
        db.add(attempt)
        question.status = "answered"

        changes: list[memory.MasteryChange] = []
        judgements = {memory.slugify(j.concept): j for j in evaluation.concept_judgements}
        for concept in concepts:
            j = judgements.get(concept.slug) or next((v for k, v in judgements.items() if k in concept.slug or concept.slug in k), None)
            observation = score
            misconception = ""
            if j and j.demonstrated != "not_assessed":
                observation = round((score + memory.DEMONSTRATED_VALUE[j.demonstrated]) / 2, 3)
                misconception = j.misconception
            changes.append(await memory.apply_observation(db, user.id, concept, observation, misconception, evaluation.missing_points))

        target_ids = {c.id for c in concepts}
        for gap in await memory.find_concepts(db, user.id, evaluation.missing_concepts):
            if gap.id not in target_ids:
                changes.append(await memory.apply_observation(db, user.id, gap, 0.2, "", [p for p in evaluation.missing_points][:3]))
                target_ids.add(gap.id)

        follow_up = None
        if evaluation.follow_up_needed and evaluation.follow_up_question.strip() and depth < MAX_FOLLOW_UP_DEPTH:
            asked = [question.text] + [t["question"] for t in thread]
            if not memory.is_duplicate_question(evaluation.follow_up_question, asked):
                targets = await memory.find_concepts(db, user.id, evaluation.follow_up_targets or evaluation.missing_concepts)
                follow_up = Question(
                    user_id=user.id,
                    session_id=question.session_id,
                    section_id=question.section_id,
                    parent_question_id=question.id,
                    channel=question.channel,
                    kind="follow_up",
                    text=evaluation.follow_up_question.strip(),
                    concept_ids=[c.id for c in targets] or question.concept_ids,
                    rubric={
                        "key_points": [{"point": p, "concept": (targets[0].name if targets else ""), "essential": True} for p in evaluation.missing_points[:4]],
                        "misconceptions_to_watch": evaluation.misconceptions,
                        "application_criteria": question.rubric.get("application_criteria", ""),
                    },
                    provenance=question.provenance,
                    rationale="Targets what was missing: " + "; ".join(evaluation.missing_concepts or evaluation.missing_points[:2]),
                )
                db.add(follow_up)

        if question.kind in ("apply", "explain") and question.channel == "extension":
            await card_store.from_applied(db, question, score, answer, evaluation.feedback)
        await db.flush()
        await memory.log_event(
            db, user.id, "evaluation", f"Scored {score:.0%} on “{question.text[:80]}”",
            {
                "verdict": evaluation.verdict,
                "missing_concepts": evaluation.missing_concepts,
                "mastery": [{"concept": c.concept, "before": c.before, "after": c.after} for c in changes],
                "follow_up": follow_up.text if follow_up else None,
            },
            session_id=question.session_id, question_id=question.id,
        )
        await db.commit()
        return EvaluationResult(attempt, evaluation, score, follow_up, changes)

    # --- Recall prompts: silent, per-section self-checks -------------------------------------------------

    async def _section_at(self, db: AsyncSession, session: LearningSession, position: int) -> Section:
        await db.refresh(session, ["sections"])
        section = next((s for s in session.sections if s.position == position), None)
        if section is None:
            raise LookupError(f"No section at position {position}")
        return section

    async def recall_prompts(self, db: AsyncSession, session: LearningSession, position: int) -> tuple[Section, list[str]]:
        section = await self._section_at(db, session, position)
        cached = (section.analysis or {}).get("recall_items")
        if cached:
            return section, [i["question"] for i in cached]
        prompt = (
            f"Article: {session.source_title}\nSection: {section.heading}\n\n"
            f"<section>\n{section.content}\n</section>"
        )
        result = await self.llm.structured(system=RECALL_SYSTEM, prompt=prompt, schema=RecallSet, purpose="recall")
        items = [{"question": i.question.strip(), "answer": i.answer.strip()} for i in result.items if i.question.strip()][:4]
        if not items:
            raise LLMError("no recall prompts were produced")
        async with self._write_lock:
            await db.refresh(section)
            section.analysis = {**(section.analysis or {}), "recall_items": items}
            await db.commit()
        return section, [i["question"] for i in items]

    async def mark_recalled(self, db: AsyncSession, session: LearningSession, position: int) -> Section:
        section = await self._section_at(db, session, position)
        async with self._write_lock:
            await db.refresh(section)
            section.analysis = {**(section.analysis or {}), "recalled_at": utcnow().isoformat()}
            if section.status == "unread":
                section.status = "read"
                section.completed_at = utcnow()
            await memory.log_event(db, session.user_id, "recall", f"Recalled “{section.heading}”", {"section_id": section.id}, session_id=session.id)
            concept_ids = [c.id for c, _ in await memory.section_concepts(db, section.id)]
            await card_store.from_recall(db, session, section, concept_ids)
            await db.commit()
        return section

    # --- Multiple-choice quiz at the end of a chapter or page --------------------------------------------

    async def _range(self, db: AsyncSession, session: LearningSession, positions: list[int]) -> list[Section]:
        await db.refresh(session, ["sections"])
        wanted = set(positions)
        sections = [s for s in session.sections if s.position in wanted]
        if not sections:
            raise LookupError("None of those sections exist in this session")
        return sections

    async def quiz(self, db: AsyncSession, session: LearningSession, scope: str, positions: list[int], count: int) -> list[Question]:
        user = await db.get(User, session.user_id)
        assert user is not None
        sections = await self._range(db, session, positions)
        concept_lines = []
        for sec in sections:
            for c, sc in await memory.section_concepts(db, sec.id):
                concept_lines.append(f"- {c.name} (in “{sec.heading}”): {sc.definition or c.description}")
        all_concepts = (await db.execute(select(Concept).where(Concept.user_id == user.id))).scalars().all()
        looked_up = session_lookups(list(all_concepts), session.id)
        asked = (
            await db.execute(select(Question.text).where(Question.session_id == session.id, Question.kind == "quiz"))
        ).scalars().all()
        difficulty = (user.preferences or {}).get("difficulty", "adaptive")
        prompt = (
            f"Article: {session.source_title}\nScope: {'the whole page' if scope == 'page' else 'one chapter'}\n"
            f"Number of questions: {count}\nDifficulty preference: {difficulty}\n\n"
            f"## Sections\n{_sections_text(sections, QUIZ_CONTEXT_CHARS)}\n\n"
            f"## Concepts\n{chr(10).join(concept_lines) or '(none extracted)'}\n\n"
            "## Terms the reader looked up while reading\n"
            + ("\n".join(f"- {l['term']}: {l['explanation'][:200]}" for l in looked_up) or "(none)")
            + "\n\n## Questions already asked (never repeat these)\n"
            + ("\n".join(f"- {q}" for q in asked) or "(none)")
        )
        draft = await self.llm.structured(system=QUIZ_SYSTEM, prompt=prompt, schema=QuizDraft, purpose="quiz")

        by_slug = {c.slug: c for c in all_concepts}
        heading_of = {sec.id: sec.heading for sec in sections}
        questions: list[Question] = []
        seen: list[str] = list(asked)
        for item in draft.items:
            options = [o.strip() for o in item.options if o.strip()]
            if len(options) < 2 or not 0 <= item.answer_index < len(options) or not item.question.strip():
                continue
            if memory.is_duplicate_question(item.question, seen):
                continue
            seen.append(item.question)
            concept = by_slug.get(memory.slugify(item.concept)) if item.concept else None
            if concept is None and item.concept:
                found = await memory.find_concepts(db, user.id, [item.concept])
                concept = found[0] if found else None
            section = sections[-1]
            if concept is not None:
                for sec in sections:
                    if await db.get(SectionConcept, (sec.id, concept.id)):
                        section = sec
                        break
            q = Question(
                user_id=user.id,
                session_id=session.id,
                section_id=section.id,
                kind="quiz",
                text=item.question.strip(),
                concept_ids=[concept.id] if concept else [],
                rubric={"options": options, "answer_index": item.answer_index, "explanation": item.explanation, "scope": scope, "positions": sorted(positions)},
                provenance={
                    "article": {"url": session.source_url, "title": session.source_title, "section": heading_of[section.id], "section_id": section.id},
                    "external": [],
                    "prior_concepts": [],
                    "knowledge_provider": {"provider": self.knowledge.provider, "live": self.knowledge.live},
                },
                rationale=f"Multiple-choice check at the end of the {scope}.",
            )
            db.add(q)
            questions.append(q)
            if len(questions) >= count:
                break
        if not questions:
            raise LLMError("the quiz came back empty")
        await db.flush()
        await memory.log_event(db, user.id, "quiz", f"{len(questions)}-question {scope} quiz", {"positions": sorted(positions)}, session_id=session.id)
        await db.commit()
        return questions

    async def answer_quiz(self, db: AsyncSession, question: Question, choice: int) -> QuizChoiceResult:
        options = question.rubric.get("options", [])
        answer_index = int(question.rubric.get("answer_index", -1))
        if not 0 <= choice < len(options):
            raise ValueError("choice out of range")
        correct = choice == answer_index
        explanation = question.rubric.get("explanation", "")
        db.add(
            LearningAttempt(
                user_id=question.user_id, question_id=question.id, answer=options[choice],
                evaluation={"verdict": "correct" if correct else "incorrect", "choice": choice}, score=1.0 if correct else 0.0,
            )
        )
        question.status = "answered"
        concepts = (await db.execute(select(Concept).where(Concept.id.in_(question.concept_ids or [])))).scalars().all()
        changes = [
            await memory.apply_observation(db, question.user_id, c, QUIZ_OBSERVATION[correct], "", [] if correct else [explanation])
            for c in concepts
        ]
        await card_store.from_quiz_answer(db, question, choice, correct)
        await db.commit()
        return QuizChoiceResult(correct, answer_index, explanation, changes)

    # --- One longer applied question after the quiz ------------------------------------------------------

    async def applied_question(self, db: AsyncSession, session: LearningSession, positions: list[int]) -> InterventionResult:
        user = await db.get(User, session.user_id)
        assert user is not None
        sections = await self._range(db, session, positions)
        links = [link for sec in sections for link in await memory.section_concepts(db, sec.id)]
        unique = list({c.id: c for c, _ in links}.values())
        concept_ids = [c.id for c in unique]
        prior = await memory.related_prior_concepts(db, user.id, concept_ids, exclude_session=session.id)
        history = await memory.concept_history(db, user.id, list({c.id: c for c in [*prior, *unique]}.values()))
        profile = await memory.learner_profile(db, user)
        prev_questions = await memory.previous_question_texts(db, user.id, concept_ids + [c.id for c in prior], session.id)

        trace = [TraceStep("policy", "The reader finished a chapter quiz and asked for an applied question.", {"trigger": "user_request"})]
        if prior:
            trace.append(TraceStep("memory", "Found connections to earlier learning", {"concepts": [c.name for c in prior]}))
        concept_lines = "\n".join(f"- {c.name} (importance {sc.importance:.1f}): {sc.definition}" for c, sc in links) or "(none extracted)"
        context = (
            "## Moment\ntrigger: the reader finished this part of the article and a multiple-choice quiz on it.\n"
            "Choose apply or explain; do not choose continue. Ask one longer question that makes them apply or connect ideas "
            "across these sections (a concrete scenario works well), answerable in a few sentences.\n\n"
            f"## Learner\n{json.dumps(profile, default=str)}\n\n"
            f"## Current reading\nArticle: {session.source_title} ({session.source_url})\n\n"
            f"{_sections_text(sections, QUIZ_CONTEXT_CHARS)}\n\n"
            f"Concepts in these sections:\n{concept_lines}\n\n"
            "## Learner history for these and connected concepts\n"
            f"{json.dumps(history, default=str) if history else '(no prior history)'}\n\n"
            "## Connected concepts from earlier reading\n"
            + ("\n".join(f"- {c.name}: {c.description} (first met in “{c.source_reference.get('source_title')}”)" for c in prior) or "(none)")
            + "\n\n## Questions already asked (never repeat these)\n"
            + ("\n".join(f"- {q}" for q in prev_questions) or "(none)")
        )
        run = PlanRun(self, db, user)
        run.trace = trace
        proposal = await self._plan(run, context, prev_questions)
        if proposal.action == "continue":
            proposal = proposal.model_copy(update={"action": "apply"})
        if not proposal.question.strip():
            raise LLMError("no applied question was produced")
        question = await self._store_question(db, user, session, sections[-1], proposal, run)
        trace.append(TraceStep("decision", proposal.rationale, {"action": proposal.action}))
        await memory.log_event(
            db, user.id, "intervention", f"{proposal.action}: {proposal.question[:120]}",
            {"trace": [t.as_dict() for t in trace]}, session_id=session.id, question_id=question.id,
        )
        await db.commit()
        return InterventionResult(proposal.action, proposal.rationale, question, trace)

    # --- Words the reader stumbled on --------------------------------------------------------------------

    async def lookup(self, db: AsyncSession, user: User, session: LearningSession | None, selected: str, context: str) -> LookupOutcome:
        known = (await db.execute(select(Concept.name).where(Concept.user_id == user.id).limit(80))).scalars().all()
        prompt = (
            (f"Article: {session.source_title} ({session.source_url})\n\n" if session else "")
            + f"Selected text: {selected}\n\n<context>\n{context}\n</context>\n\n"
            f"Learner's known concepts (reuse a name if it is the same idea): {', '.join(known) if known else '(none yet)'}"
        )
        result = await self.llm.structured(system=LOOKUP_SYSTEM, prompt=prompt, schema=LookupResult, purpose="lookup")
        term = result.term.strip() or selected.strip()
        async with self._write_lock:
            origin = {"session_id": session.id, "source_title": session.source_title, "source_url": session.source_url} if session else {}
            concept = await memory.get_or_create_concept(db, user.id, term, result.short_definition, {**origin, "section": None})
            ref = dict(concept.source_reference or {})
            entries = list(ref.get("lookups", []))
            entries.append({
                **origin, "selected": selected.strip(), "context": context[:500],
                "explanation": result.explanation, "at": utcnow().isoformat(),
            })
            ref["lookups"] = entries[-5:]
            concept.source_reference = ref
            review = (
                await db.execute(select(Review).where(Review.user_id == user.id, Review.concept_id == concept.id, Review.status == "scheduled"))
            ).scalar_one_or_none()
            if review is None:
                review = Review(user_id=user.id, concept_id=concept.id, due_at=utcnow() + timedelta(days=1), interval_days=1.0)
                db.add(review)
            await memory.log_event(
                db, user.id, "lookup", f"Looked up “{selected.strip()[:60]}” → {concept.name}",
                {"concept_id": concept.id}, session_id=session.id if session else None,
            )
            await card_store.from_lookup(db, user.id, concept.id, concept.name, result.explanation, origin)
            await db.commit()
        return LookupOutcome(concept, result, review.due_at)

    # --- Reviews on Telegram -----------------------------------------------------------------------------

    async def grade_card(self, card: Card, answer: str) -> CardGrade:
        ctx = card.context or {}
        prompt = (
            f"## Question\n{card.question}\n\n## Reference answer\n{card.reference}\n\n"
            + (f"## Where it came from\n{ctx.get('source_title', '')} {('/ ' + ctx['section']) if ctx.get('section') else ''}\n\n" if ctx else "")
            + f"## Learner's answer\n<answer>\n{answer}\n</answer>"
        )
        return await self.llm.structured(system=GRADE_SYSTEM, prompt=prompt, schema=CardGrade, purpose="grade_card")

    # --- Conversations from Claude Code and other agents ------------------------------------------------

    async def process_capture(self, capture_id: str) -> None:
        async with self.sessionmaker() as db:
            capture = await db.get(Capture, capture_id)
            if capture is None or capture.status != "pending":
                return
            text = capture.extraction.pop("transcript", "")
            known = (await db.execute(select(Concept.name).where(Concept.user_id == capture.user_id).limit(120))).scalars().all()
            earlier = (
                await db.execute(
                    select(Capture.summary).where(Capture.user_id == capture.user_id, Capture.session_key == capture.session_key, Capture.status == "done")
                    .order_by(Capture.created_at.desc()).limit(3)
                )
            ).scalars().all()
            prompt = (
                f"Source: {capture.source}" + (f", project {capture.project}" if capture.project else "") + "\n"
                + ("Earlier in this session: " + " | ".join(reversed(earlier)) + "\n" if earlier else "")
                + f"Learner's known concepts: {', '.join(known) if known else '(none yet)'}\n\n"
                f"<conversation>\n{text}\n</conversation>"
            )
            try:
                ex = await self.llm.structured(system=CAPTURE_SYSTEM, prompt=prompt, schema=CaptureExtraction, purpose="capture")
            except LLMError as e:
                capture.status = "failed"
                capture.extraction = {"error": str(e)}
                await db.commit()
                log.warning("capture %s failed: %s", capture_id, e)
                return
            capture.title = ex.title
            capture.summary = ex.summary
            capture.extraction = ex.model_dump()
            if not ex.worth_remembering:
                capture.status = "skipped"
                await db.commit()
                return
            async with self._write_lock:
                ref = {"capture_id": capture.id, "source_title": f"{capture.source}: {ex.title}", "source_url": None, "section": None, "kind": "conversation", "project": capture.project}
                by_name: dict[str, Concept] = {}
                for ins in ex.insights[:5]:
                    by_name[memory.slugify(ins.concept)] = await memory.get_or_create_concept(db, capture.user_id, ins.concept, ins.explanation, ref)
                priority = 3 if any(i.importance == "high" for i in ex.insights) else 2
                for i, c in enumerate(ex.cards[:4]):
                    concept = by_name.get(memory.slugify(c.concept))
                    await card_store.upsert(
                        db, capture.user_id, f"capture:{capture.id}:{i}",
                        kind="open", source="conversation", question=c.question, reference=c.answer,
                        context={"source_title": ex.title, "project": capture.project, "capture_id": capture.id, "agent": capture.source},
                        concept_ids=[concept.id] if concept else [], priority=priority,
                    )
                capture.status = "done"
                await memory.log_event(db, capture.user_id, "capture", f"{capture.source}: {ex.title}", {"capture_id": capture.id, "cards": len(ex.cards[:4])})
                await db.commit()

