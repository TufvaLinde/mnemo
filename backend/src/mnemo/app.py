import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from mnemo import db
from mnemo.agent.orchestrator import Agent
from mnemo.api.routes import router
from mnemo.config import BACKEND_ROOT, Settings, get_settings
from mnemo.llm import LLMProvider, build_provider
from mnemo.nexla import KnowledgeProvider, build_knowledge_provider
from mnemo.telegram.bot import TelegramBot

DEMO_DIR = BACKEND_ROOT.parent / "docs" / "demo"


def create_app(
    settings: Settings | None = None, llm: LLMProvider | None = None, knowledge: KnowledgeProvider | None = None
) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        db.configure(settings.database_url)
        await db.create_all()
        app.state.agent = Agent(
            llm or build_provider(settings), knowledge or build_knowledge_provider(settings), db.sessionmaker()
        )
        app.state.bot = TelegramBot(settings.telegram_bot_token, app.state.agent, settings) if settings.telegram_bot_token else None
        yield
        close = getattr(app.state.agent.knowledge, "aclose", None)
        if close:
            await close()
        await db.dispose()

    app = FastAPI(title="mnemo", version="0.1.0", lifespan=lifespan)
    app.state.settings = settings
    app.add_middleware(
        CORSMiddleware, allow_origin_regex=settings.cors_origin_regex, allow_methods=["*"], allow_headers=["*"]
    )
    app.include_router(router)

    @app.get("/demo/{name}", include_in_schema=False)
    async def demo_article(name: str):
        path = (DEMO_DIR / f"{name}.html").resolve()
        if path.parent != DEMO_DIR.resolve() or not path.exists():
            raise HTTPException(404, "Demo article not found")
        return FileResponse(path, media_type="text/html")

    return app


logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
app = create_app()
