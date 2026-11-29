"""FSRS-6 scheduling for cards (py-fsrs)."""

from datetime import datetime, timedelta
from typing import Literal

from fsrs import Card as FsrsCard
from fsrs import Rating, Scheduler

from mnemo.models import Card, utcnow

RatingName = Literal["again", "hard", "good", "easy"]
RATINGS: dict[str, Rating] = {"again": Rating.Again, "hard": Rating.Hard, "good": Rating.Good, "easy": Rating.Easy}


def scheduler(desired_retention: float = 0.9) -> Scheduler:
    return Scheduler(
        desired_retention=desired_retention,
        learning_steps=(timedelta(minutes=10),),
        relearning_steps=(timedelta(minutes=10),),
        maximum_interval=365,
        enable_fuzzing=True,
    )


def new_state(due: datetime) -> dict:
    card = FsrsCard()
    card.due = due
    return card.to_dict()


def review(card: Card, rating: RatingName, now: datetime | None = None, desired_retention: float = 0.9, min_delay: timedelta | None = None) -> dict:
    """Apply one review to a card in place. Returns the FSRS review log.

    min_delay keeps a seed review from the browser (a quiz you just answered) from coming straight back on Telegram
    ten minutes later: the next review is at least that far away.
    """
    now = now or utcnow()
    state = FsrsCard.from_dict(card.fsrs) if card.fsrs else FsrsCard()
    updated, log = scheduler(desired_retention).review_card(state, RATINGS[rating], now)
    if min_delay is not None and updated.due < now + min_delay:
        updated.due = now + min_delay
    card.fsrs = updated.to_dict()
    card.due_at = updated.due
    card.reps += 1
    if rating == "again":
        card.lapses += 1
    return log.to_dict()
