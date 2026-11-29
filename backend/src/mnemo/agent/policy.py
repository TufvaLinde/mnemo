from dataclasses import dataclass
from datetime import timedelta

from mnemo.agent.memory import as_utc
from mnemo.models import LearningSession, Question, Section, User, utcnow

SECTIONS_BETWEEN_NUDGES = {"off": None, "light": 3, "balanced": 1, "eager": 0}
MIN_SECTION_CHARS = 350


@dataclass
class PolicyDecision:
    proceed: bool
    reason: str


def should_consider_intervening(
    trigger: str, user: User, session: LearningSession, section: Section | None, session_questions: list[Question]
) -> PolicyDecision:
    if trigger in ("user_request", "review"):
        return PolicyDecision(True, "The learner asked for a question.")
    if section is None:
        return PolicyDecision(False, "No section to reflect on yet.")

    open_q = [q for q in session_questions if q.status == "open" and q.kind != "quiz"]
    if open_q:
        return PolicyDecision(False, "There is already an unanswered question; not stacking another.")

    frequency = (user.preferences or {}).get("intervention_frequency", "balanced")
    gap = SECTIONS_BETWEEN_NUDGES.get(frequency, 1)
    if gap is None:
        return PolicyDecision(False, "Nudges are off; mnemo only asks when you request a question.")

    if len(section.content) < MIN_SECTION_CHARS:
        return PolicyDecision(False, "This section is too short to be worth interrupting for.")
    if section.analysis and not section.analysis.get("testworthy", True):
        return PolicyDecision(False, "This section has no substantive idea worth testing.")

    asked = [q for q in session_questions if q.parent_question_id is None and q.kind != "quiz"]
    if asked:
        last = max(asked, key=lambda q: as_utc(q.created_at))
        if utcnow() - as_utc(last.created_at) < timedelta(seconds=90):
            return PolicyDecision(False, "A question was asked moments ago; giving you room to read.")
        positions = {s.id: s.position for s in session.sections}
        last_pos = positions.get(last.section_id or "", -1)
        if section.position - last_pos <= gap and last_pos >= 0:
            return PolicyDecision(False, f"Pacing: '{frequency}' frequency waits {gap + 1} sections between nudges.")
    return PolicyDecision(True, "Section completed and pacing allows a check-in.")
