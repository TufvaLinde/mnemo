import json
from datetime import timedelta

import httpx
from sqlalchemy import select

from conftest import SHARDING_ARTICLE, make_settings, start_session
from mnemo.models import Card, TelegramState, utcnow
from mnemo.telegram.bot import TelegramBot


class FakeTelegram:
    def __init__(self):
        self.calls: list[tuple[str, dict]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        method = request.url.path.rsplit("/", 1)[-1]
        self.calls.append((method, json.loads(request.content or b"{}")))
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 1}})

    @property
    def texts(self) -> list[str]:
        return [p.get("text", "") for m, p in self.calls if m in ("sendMessage", "editMessageText")]

    def last(self, method: str) -> dict:
        return next(p for m, p in reversed(self.calls) if m == method)


async def setup(client, tmp_path):
    uid = (await client.post("/users", json={})).json()["id"]
    sid = (await start_session(client, uid, SHARDING_ARTICLE))["id"]
    items = (await client.post(f"/sessions/{sid}/quiz", json={"scope": "page", "positions": [0, 1]})).json()["items"]
    await client.post(f"/sessions/{sid}/quiz/{items[0]['id']}/answer", json={"choice": 0})  # wrong
    await client.post(f"/sessions/{sid}/sections/1/recall")
    await client.post(f"/sessions/{sid}/sections/1/recalled")
    code = (await client.post(f"/users/{uid}/telegram-link")).json()["code"]
    agent = client._transport.app.state.agent
    fake = FakeTelegram()
    bot = TelegramBot("t", agent, make_settings(tmp_path, quiet_start=0, quiet_end=0), transport=httpx.MockTransport(fake))
    await bot.handle(42, f"/link {code}")
    return uid, agent, bot, fake


async def make_due(agent, uid, source):
    async with agent.sessionmaker() as db:
        for c in (await db.execute(select(Card).where(Card.user_id == uid, Card.source == source))).scalars():
            c.due_at = utcnow() - timedelta(minutes=1)
        await db.commit()


async def test_quiz_card_comes_back_as_multiple_choice_with_buttons(client, tmp_path):
    uid, agent, bot, fake = await setup(client, tmp_path)
    assert fake.texts[-1].startswith("Connected")
    await make_due(agent, uid, "reading_quiz")

    await bot.handle(42, "/quiz")
    sent = fake.last("sendMessage")
    assert "which keys move" in sent["text"] and "<b>B</b>" in sent["text"]
    data = sent["reply_markup"]["inline_keyboard"][0][1]["callback_data"]
    assert data.startswith("mc:")

    await bot.handle_update({"callback_query": {"id": "cb", "data": data, "message": {"chat": {"id": 42}, "message_id": 7, "text": "q"}}})
    edited = fake.last("editMessageText")
    assert "✓ Right." in edited["text"] and "Next time in" in edited["text"]

    async with agent.sessionmaker() as db:
        card = (await db.execute(select(Card).where(Card.user_id == uid, Card.source == "reading_quiz"))).scalars().first()
        assert card.reps == 2 and card.lapses == 1  # seeded "again" in the browser, then "good" on Telegram
        assert card.due_at > utcnow() + timedelta(hours=1)


async def test_open_recall_card_is_graded_and_rescheduled(client, tmp_path):
    uid, agent, bot, fake = await setup(client, tmp_path)
    async with agent.sessionmaker() as db:
        recall = (await db.execute(select(Card).where(Card.user_id == uid, Card.source == "reading_recall"))).scalars().all()
        assert len(recall) == 2 and recall[0].reps == 1 and recall[0].due_at > utcnow() + timedelta(hours=7)
        quiz = (await db.execute(select(Card).where(Card.source == "reading_quiz"))).scalars().first()
        quiz.status = "suspended"
        await db.commit()
    await make_due(agent, uid, "reading_recall")

    await bot.handle(42, "/quiz")
    assert "Reply with your answer" in fake.texts[-1]
    await bot.handle(42, "Keys and nodes sit on a ring; next node clockwise owns the key.")
    assert fake.texts[-1].startswith("<b>Got it.</b>")
    await bot.handle(42, "/quiz")
    await bot.handle(42, "no idea")
    assert fake.texts[-1].startswith("<b>Not yet.</b>")
    await bot.handle(42, "/progress")
    assert "due now" in fake.texts[-1]


async def test_tick_respects_limits_and_pauses_after_ignored_questions(client, tmp_path):
    uid, agent, bot, fake = await setup(client, tmp_path)
    assert await bot.tick() == 0  # nothing due yet: browser seeds keep cards away for hours
    await make_due(agent, uid, "reading_recall")
    await make_due(agent, uid, "reading_quiz")
    bot.settings.min_gap_minutes = 0
    assert await bot.tick() == 1
    assert await bot.tick() == 1  # ignored once: replaced by the next
    async with agent.sessionmaker() as db:
        state = await db.get(TelegramState, uid)
        assert state.unanswered == 1 and state.asked_today == 2
    await bot.tick()
    assert await bot.tick() == 0
    assert "stop sending reminders" in fake.texts[-1]
