"""Backfill WebKit-safe playback files for legacy media: python -m app.build_playback"""

import logging
from pathlib import Path

from .config import get_settings
from .db import SessionLocal
from .models import Media
from .services.playback import ensure_playback, needs_playback

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")


def main() -> None:
    root = Path(get_settings().media_source)
    db = SessionLocal()
    try:
        for media in db.query(Media).order_by(Media.id).all():
            if not needs_playback(media):
                continue
            rel = ensure_playback(media, root / media.source_path)
            if rel and rel != media.playback_path:
                media.playback_path = rel
                db.commit()
                print(f"media {media.id}: {rel}", flush=True)
    finally:
        db.close()


if __name__ == "__main__":
    main()
