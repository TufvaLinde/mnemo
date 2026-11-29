from mnemo.agent.memory import is_duplicate_question, next_interval_days, slugify, updated_mastery
from mnemo.agent.orchestrator import weighted_score
from mnemo.agent.schemas import Evaluation


def test_first_observation_sets_estimate():
    assert updated_mastery(0.0, 0, 0.6) == (0.6, 0.45)


def test_mastery_moves_toward_observation_and_confidence_grows():
    est, conf = updated_mastery(0.2, 1, 0.9)
    assert 0.2 < est < 0.9
    assert conf > 0.45
    est2, _ = updated_mastery(0.8, 6, 0.1)
    assert 0.1 < est2 < 0.8


def test_review_intervals():
    assert next_interval_days(10, 0.2) == 1.0
    assert next_interval_days(1, 0.6) == 2.0
    assert next_interval_days(4, 0.9) == 10.0


def test_duplicate_detection():
    prev = ["How does consistent hashing limit key movement when a node joins?"]
    assert is_duplicate_question("How does consistent hashing limit key movement when a node joins", prev)
    assert not is_duplicate_question("Why do virtual nodes improve load balance?", prev)


def test_slugify():
    assert slugify("Leader–Follower Replication!") == "leader-follower-replication"


def test_weighted_score():
    ev = Evaluation.model_validate({
        "verdict": "partially_correct",
        "criteria": [
            {"criterion": "correctness", "score": 4, "evidence": ""},
            {"criterion": "completeness", "score": 0, "evidence": ""},
            {"criterion": "relationships", "score": 4, "evidence": ""},
            {"criterion": "application", "score": 9, "evidence": ""},
        ],
        "covered_points": [], "missing_points": [], "missing_concepts": [], "misconceptions": [],
        "feedback": "", "follow_up_needed": False, "follow_up_question": "", "follow_up_targets": [], "concept_judgements": [],
    })
    assert weighted_score(ev) == 0.7
