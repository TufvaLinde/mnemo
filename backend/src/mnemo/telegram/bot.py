"""Telegram: the exact questions you met while reading (and from your agent sessions), on an FSRS schedule.

Works in two modes: webhook (cloud; Telegram POSTs updates to /telegram/webhook and a scheduler calls /tick) and
long polling (local development; `python -m mnemo.telegram`).
"""

import asyncio
import html
import logging
from datetime import timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from mnemo.agent import cards as card_store
from mnemo.agent.orchestrator import Agent
from mnemo.config import Settings
from mnemo.llm import LLMError
from mnemo.models import Card, CardReview, Concept, Mastery, TelegramState, User, utcnow

log = logging.getLogger(__name__)
LETTERS = "ABCDEFGH"
DONT_KNOW = {"idk", "i don't know", "i dont know", "no idea", "don't know", "dont know", "?", "pass"}

HELP = (
    "<b>mnemo</b> brings back what you read and worked on, right before you'd forget it.\n\n"
    "/quiz: one question now (due ones first)\n"
    "/skip: skip the current question\n"
    "/progress: what's due and how you're doing\n"
    "/stop and /resume: pause or restart the reminders\n\n"
    "Answer open questions by replying in your own words. Tap a letter for multiple choice."
)


def _when(delta: timedelta) -> str:
    minutes = delta.total_seconds() / 60
    if minutes < 90:
        return f"in {max(1, round(minutes))} min"
    if minutes < 60 * 36:
        return f"in {round(minutes / 60)} h"
    return f"in {round(minutes / 1440)} days"


class TelegramBot:
    def __init__(self, token: str, agent: Agent, settings: Settings, transport: httpx.AsyncBaseTransport | None = None):
        self.api = f"https://api.telegram.org/bot{token}"
        self.agent = agent
        self.settings = settings
        self.tz = ZoneInfo(settings.timezone)
        self.client = httpx.AsyncClient(timeout=40, transport=transport)

    # --- Telegram API ------------------------------------------------------------------------------------

    async def call(self, method: str, **payload: Any) -> Any:
        resp = await self.client.post(f"{self.api}/{method}", json=payload)
        data = resp.json()
        if not data.get("ok"):
            raise RuntimeError(f"Telegram {method} failed: {data.get('description')}")
        return data["result"]

    async def send(self, chat_id: int, text: str, keyboard: list[list[dict]] | None = None) -> Any:
        payload: dict[str, Any] = {"chat_id": chat_id, "text": text, "parse_mode": "HTML", "disable_web_page_preview": True}
        if keyboard:
            payload["reply_markup"] = {"inline_keyboard": keyboard}
        return await self.call("sendMessage", **payload)

    async def set_webhook(self) -> Any:
        if not (self.settings.public_url and self.settings.telegram_webhook_secret):
            raise RuntimeError("Set PUBLIC_URL and TELEGRAM_WEBHOOK_SECRET first.")
        url = self.settings.public_url.rstrip("/") + "/telegram/webhook"
        return await self.call(
            "setWebhook", url=url, secret_token=self.settings.telegram_webhook_secret,
            allowed_updates=["message", "callback_query"], drop_pending_updates=False,
        )

    # --- Updates -----------------------------------------------------------------------------------------

    async def handle_update(self, update: dict[str, Any]) -> None:
        try:
            if cb := update.get("callback_query"):
                await self.on_callback(cb)
            elif (msg := update.get("message")) and msg.get("text") and msg.get("chat", {}).get("type") == "private":
                await self.handle(msg["chat"]["id"], msg["text"].strip())
        except Exception:
            log.exception("failed to handle telegram update")
            chat = (update.get("message") or (update.get("callback_query") or {}).get("message") or {}).get("chat", {}).get("id")
            if chat:
                await self.send(chat, "Something went wrong on my side. Try again in a moment.")

    async def _user(self, db: AsyncSession, chat_id: int) -> User | None:
        return (await db.execute(select(User).where(User.telegram_chat_id == chat_id))).scalars().first()

    async def _state(self, db: AsyncSession, user: User) -> TelegramState:
        state = await db.get(TelegramState, user.id)
        if state is None:
            state = TelegramState(user_id=user.id, proactive=0, day="", asked_today=0, unanswered=0, paused=0)
            db.add(state)
            await db.flush()
        return state

    async def handle(self, chat_id: int, text: str) -> None:
        async with self.agent.sessionmaker() as db:
            command, _, arg = text.partition(" ")
            command = command.split("@")[0].lower() if command.startswith("/") else ""
            if command == "/link" or (command == "/start" and arg.strip()):
                await self._link(db, chat_id, arg.strip())
                return
            user = await self._user(db, chat_id)
            if user is None:
                await self.send(chat_id, "Hi! Connect this chat first: mnemo panel → Settings → Connect Telegram, then send <code>/link CODE</code>.")
                return
            state = await self._state(db, user)
            state.unanswered = 0
            if command in ("/start", "/help"):
                await self.send(chat_id, HELP)
            elif command in ("/quiz", "/review", "/next"):
                await self.ask_next(db, user, state, proactive=False)
            elif command == "/skip":
                skipped = state.open_card_id
                state.open_card_id = None
                await self.ask_next(db, user, state, proactive=False, exclude=skipped, prefix="Skipped. ")
            elif command == "/progress":
                await self._progress(db, chat_id, user)
            elif command in ("/stop", "/quiet"):
                state.paused = 1
                await self.send(chat_id, "Reminders paused. /quiz still works whenever you want one. /resume to turn them back on.")
            elif command in ("/resume", "/nudges"):
                state.paused = 0
                await self.send(chat_id, "Reminders are back on. I'll respect quiet hours and keep it to a few a day.")
            elif command:
                await self.send(chat_id, HELP)
            else:
                await self._answer_open(db, chat_id, user, state, text)
            await db.commit()

    async def _link(self, db: AsyncSession, chat_id: int, code: str) -> None:
        user = (await db.execute(select(User).where(User.telegram_link_code == code))).scalar_one_or_none() if code else None
        if user is None:
            await self.send(chat_id, "That link code is not valid. Make a new one in the mnemo panel → Settings.")
            return
        user.telegram_chat_id = chat_id
        user.telegram_link_code = None
        await db.commit()
        await self.send(chat_id, "Connected. " + HELP)

    # --- Asking ------------------------------------------------------------------------------------------

    def _render(self, card: Card) -> tuple[str, list[list[dict]]]:
        ctx = card.context or {}
        origin = ctx.get("source_title") or ctx.get("project") or ""
        head = "<b>mnemo</b>" + (f" · <i>{html.escape(origin[:80])}</i>" if origin else "")
        if card.kind == "mcq" and card.options:
            lines = "\n".join(f"<b>{LETTERS[i]}</b>  {html.escape(o)}" for i, o in enumerate(card.options))
            buttons = [[{"text": LETTERS[i], "callback_data": f"mc:{card.id}:{i}"} for i in range(len(card.options))]]
            buttons.append([{"text": "Skip", "callback_data": f"skip:{card.id}"}])
            return f"{head}\n\n{html.escape(card.question)}\n\n{lines}", buttons
        buttons = [[{"text": "Don't know", "callback_data": f"idk:{card.id}"}, {"text": "Skip", "callback_data": f"skip:{card.id}"}]]
        return f"{head}\n\n{html.escape(card.question)}\n\n<i>Reply with your answer.</i>", buttons

    async def ask_next(
        self, db: AsyncSession, user: User, state: TelegramState, *, proactive: bool, exclude: str | None = None, prefix: str = ""
    ) -> Card | None:
        if not proactive and state.open_card_id and not exclude:
            card = await db.get(Card, state.open_card_id)
            if card is not None:
                text, kb = self._render(card)
                await self.send(user.telegram_chat_id, "Still open:\n\n" + text, kb)
                return card
        card = await card_store.next_card(db, user.id, due_only=proactive, exclude=exclude)
        if card is None:
            if not proactive:
                await self.send(user.telegram_chat_id, prefix + "Nothing to review yet. Read something with mnemo on, or work with Claude Code, and I'll have questions for you.")
            return None
        state.open_card_id = card.id
        state.asked_at = utcnow()
        state.proactive = int(proactive)
        state.last_sent_at = utcnow()
        day = utcnow().astimezone(self.tz).date().isoformat()
        state.asked_today = state.asked_today + 1 if state.day == day else 1
        state.day = day
        text, kb = self._render(card)
        await self.send(user.telegram_chat_id, prefix + text, kb)
        return card

    # --- Answering ---------------------------------------------------------------------------------------

    async def _finish(self, db: AsyncSession, card: Card, rating: str, answer: str, feedback: str) -> str:
        card_store.apply_review(db, card, rating, "telegram", answer, feedback, self.settings.desired_retention)  # type: ignore[arg-type]
        await db.flush()
        remaining = await card_store.due_count(db, card.user_id)
        more = f"\n\n{remaining} more due. /quiz for the next." if remaining else ""
        return f"<i>Next time {_when(card.due_at - utcnow())}.</i>{more}"

    async def _answer_open(self, db: AsyncSession, chat_id: int, user: User, state: TelegramState, text: str) -> None:
        card = await db.get(Card, state.open_card_id) if state.open_card_id else None
        if card is None:
            await self.send(chat_id, "No open question. Send /quiz for one.")
            return
        if card.kind == "mcq":
            await self.send(chat_id, "Tap one of the letters above to answer.")
            return
        if text.lower().strip(" .!") in DONT_KNOW:
            rating, feedback = "again", f"No problem. Here it is:\n{html.escape(card.reference)}"
        else:
            await self.call("sendChatAction", chat_id=chat_id, action="typing")
            try:
                grade = await self.agent.grade_card(card, text)
            except LLMError as e:
                await self.send(chat_id, f"I couldn't grade that right now ({html.escape(str(e))}). The question is still open.")
                return
            rating, feedback = grade.rating, html.escape(grade.feedback)
        state.open_card_id = None
        tail = await self._finish(db, card, rating, text, feedback)
        label = {"again": "Not yet", "hard": "Partly", "good": "Got it", "easy": "Nailed it"}[rating]
        await self.send(chat_id, f"<b>{label}.</b> {feedback}\n\n{tail}")

    async def on_callback(self, cb: dict[str, Any]) -> None:
        data = cb.get("data", "")
        chat_id = cb["message"]["chat"]["id"]
        message_id = cb["message"]["message_id"]
        await self.call("answerCallbackQuery", callback_query_id=cb["id"])
        kind, _, rest = data.partition(":")
        async with self.agent.sessionmaker() as db:
            user = await self._user(db, chat_id)
            if user is None:
                return
            state = await self._state(db, user)
            state.unanswered = 0
            card_id, _, arg = rest.partition(":")
            card = await db.get(Card, card_id)
            if card is None or card.user_id != user.id:
                return
            if state.open_card_id != card.id:
                await self.call("editMessageReplyMarkup", chat_id=chat_id, message_id=message_id, reply_markup={"inline_keyboard": []})
                await db.commit()
                return
            state.open_card_id = None
            original = html.escape(cb["message"].get("text", ""))
            if kind == "skip":
                await self.call("editMessageText", chat_id=chat_id, message_id=message_id, text=original + "\n\n<i>Skipped.</i>", parse_mode="HTML")
            elif kind == "idk":
                tail = await self._finish(db, card, "again", "", "")
                await self.call(
                    "editMessageText", chat_id=chat_id, message_id=message_id, parse_mode="HTML",
                    text=f"{original}\n\n<b>Answer:</b> {html.escape(card.reference)}\n\n{tail}",
                )
            elif kind == "mc" and card.options:
                choice = int(arg)
                right = choice == card.answer_index
                tail = await self._finish(db, card, "good" if right else "again", card.options[choice], card.reference)
                correct = card.answer_index or 0
                verdict = "✓ Right." if right else f"✗ It's {LETTERS[correct]}: {html.escape(card.options[correct])}."
                await self.call(
                    "editMessageText", chat_id=chat_id, message_id=message_id, parse_mode="HTML",
                    text=f"{original}\n\n<b>{verdict}</b> {html.escape(card.reference)}\n\n{tail}",
                )
            await db.commit()

    async def _progress(self, db: AsyncSession, chat_id: int, user: User) -> None:
        all_cards = (await db.execute(select(Card).where(Card.user_id == user.id, Card.status == "active"))).scalars().all()
        due = [c for c in all_cards if c.due_at <= utcnow()]
        week_ago = utcnow() - timedelta(days=7)
        reviews = (
            await db.execute(
                select(CardReview).join(Card, Card.id == CardReview.card_id)
                .where(Card.user_id == user.id, CardReview.reviewed_at >= week_ago, CardReview.channel == "telegram")
            )
        ).scalars().all()
        recalled = sum(1 for r in reviews if r.rating in ("good", "easy"))
        by_source: dict[str, int] = {}
        for c in all_cards:
            by_source[c.source] = by_source.get(c.source, 0) + 1
        weak = (
            await db.execute(
                select(Concept.name).join(Mastery, Mastery.concept_id == Concept.id)
                .where(Mastery.user_id == user.id, Mastery.attempts > 0).order_by(Mastery.mastery_estimate).limit(3)
            )
        ).scalars().all()
        names = {"reading_quiz": "quiz", "reading_recall": "recall", "reading_applied": "applied", "lookup": "looked up", "conversation": "from your sessions"}
        lines = [
            f"<b>{len(due)}</b> due now · {len(all_cards)} cards",
            ", ".join(f"{n} {names.get(k, k)}" for k, n in sorted(by_source.items(), key=lambda kv: -kv[1])),
            f"This week on Telegram: {recalled}/{len(reviews)} recalled" if reviews else "No reviews this week yet.",
        ]
        if weak:
            lines.append("Weakest: " + ", ".join(html.escape(w) for w in weak))
        await self.send(chat_id, "\n".join(l for l in lines if l))

    # --- Proactive reminders -----------------------------------------------------------------------------

    def _quiet(self) -> bool:
        hour = utcnow().astimezone(self.tz).hour
        s, e = self.settings.quiet_start, self.settings.quiet_end
        return s != e and (s <= hour < e if s < e else hour >= s or hour < e)

    async def tick(self) -> int:
        """Called every few minutes by a scheduler. Sends at most one due question per user, within limits."""
        if self._quiet():
            return 0
        sent = 0
        async with self.agent.sessionmaker() as db:
            users = (await db.execute(select(User).where(User.telegram_chat_id.is_not(None)))).scalars().all()
            for user in users:
                state = await self._state(db, user)
                today = utcnow().astimezone(self.tz).date().isoformat()
                if state.paused or (state.day == today and state.asked_today >= self.settings.daily_limit):
                    continue
                if state.last_sent_at and utcnow() - state.last_sent_at < timedelta(minutes=self.settings.min_gap_minutes):
                    continue
                if state.open_card_id:
                    # An unanswered proactive question: after three in a row, stop nagging until they come back.
                    if not state.proactive:
                        continue
                    state.unanswered += 1
                    if state.unanswered >= 3:
                        state.paused = 1
                        await self.send(user.telegram_chat_id, "I'll stop sending reminders for now. Send /resume when you want them back, or /quiz anytime.")
                        continue
                    state.open_card_id = None
                if await self.ask_next(db, user, state, proactive=True):
                    sent += 1
            await db.commit()
        return sent

    # --- Local development: long polling -----------------------------------------------------------------

    async def run_polling(self) -> None:
        await self.call("deleteWebhook")
        me = await self.call("getMe")
        log.info("telegram bot @%s polling", me.get("username"))

        async def ticks():
            while True:
                try:
                    await self.tick()
                except Exception:
                    log.exception("tick failed")
                await asyncio.sleep(300)

        async def poll():
            offset = 0
            while True:
                try:
                    updates = await self.call("getUpdates", offset=offset, timeout=30, allowed_updates=["message", "callback_query"])
                except (httpx.HTTPError, RuntimeError) as e:
                    log.warning("polling failed: %s", e)
                    await asyncio.sleep(5)
                    continue
                for update in updates:
                    offset = update["update_id"] + 1
                    await self.handle_update(update)

        await asyncio.gather(poll(), ticks())
