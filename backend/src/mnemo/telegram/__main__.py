"""python -m mnemo.telegram            long-poll locally (no public URL needed)
python -m mnemo.telegram webhook    register PUBLIC_URL/telegram/webhook with Telegram (cloud)"""

import asyncio
import logging
import sys

from mnemo import db
from mnemo.agent.orchestrator import Agent
from mnemo.config import get_settings
from mnemo.llm import build_provider
from mnemo.nexla import build_knowledge_provider
from mnemo.telegram.bot import TelegramBot


async def main() -> None:
    settings = get_settings()
    if not settings.telegram_bot_token:
        sys.exit("TELEGRAM_BOT_TOKEN is not set. Create a bot with @BotFather and add the token to .env.")
    db.configure(settings.database_url)
    await db.create_all()
    agent = Agent(build_provider(settings), build_knowledge_provider(settings), db.sessionmaker())
    bot = TelegramBot(settings.telegram_bot_token, agent, settings)
    if sys.argv[1:] == ["webhook"]:
        print(await bot.set_webhook())
        return
    await bot.run_polling()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    asyncio.run(main())
