"""Seed levels and bootstrap user. Idempotent; run at container start."""

import logging

from .config import get_settings
from .db import SessionLocal
from .models import Level, User
from .security import hash_password

logger = logging.getLogger("seed")

LEVELS = [
    ("Level 01", "基础声音 / 高频词 / 最简单句子"),
    ("Level 02", "基础日常表达"),
    ("Level 03", "简单生活场景"),
    ("Level 04", "日常对话"),
    ("Level 05", "真实生活英语"),
    ("Level 06", "工作英语"),
    ("Level 07", "自然语速英语"),
    ("Level 08", "复杂日常交流"),
    ("Level 09", "真实影视 / YouTube / Podcast"),
    ("Level 10", "接近自然英语理解与表达"),
]


def seed():
    settings = get_settings()
    db = SessionLocal()
    try:
        for order, (name, desc) in enumerate(LEVELS, start=1):
            if db.query(Level).filter_by(order=order).one_or_none() is None:
                db.add(Level(order=order, name=name, description=desc))
        if settings.bootstrap_user and settings.bootstrap_password:
            if db.query(User).filter_by(username=settings.bootstrap_user).one_or_none() is None:
                db.add(
                    User(
                        username=settings.bootstrap_user,
                        password_hash=hash_password(settings.bootstrap_password),
                        display_name=settings.bootstrap_user,
                        role="learner",
                    )
                )
                logger.info("bootstrap user created: %s", settings.bootstrap_user)
        db.commit()
        logger.info("seed done")
    finally:
        db.close()


if __name__ == "__main__":
    seed()
