from fastapi import APIRouter

from . import (
    admin,
    ai,
    ingest,
    auth,
    badges,
    content,
    export,
    gamify,
    knowledge,
    languages,
    league,
    onboarding,
    progress,
    recordings,
    review,
    statistics,
)

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(auth.router)
api_router.include_router(content.router)
api_router.include_router(knowledge.router)
api_router.include_router(progress.router)
api_router.include_router(recordings.router)
api_router.include_router(review.router)
api_router.include_router(statistics.router)
api_router.include_router(gamify.router)
api_router.include_router(badges.router)
api_router.include_router(league.router)
api_router.include_router(onboarding.router)
api_router.include_router(export.router)
api_router.include_router(admin.router)
api_router.include_router(ingest.router)
api_router.include_router(ai.router)
api_router.include_router(languages.router)
