import shutil
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..models import Recording, Sentence, User
from ..schemas import RecordingOut
from ..security import get_current_user
from ..services.stats import bump_daily_stats

router = APIRouter(prefix="/recordings", tags=["recordings"])

ALLOWED_MIME_PREFIXES = ("audio/", "video/")


def _out(r: Recording) -> RecordingOut:
    out = RecordingOut.model_validate(r)
    out.stream_url = f"/api/v1/recordings/{r.id}/stream"
    return out


@router.post("", response_model=RecordingOut)
async def upload_recording(
    file: UploadFile = File(...),
    sentence_id: int | None = Form(None),
    lesson_id: int | None = Form(None),
    activity: str = Form("repeat"),
    duration_ms: int = Form(0),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    settings = get_settings()
    mime = file.content_type or "audio/webm"
    if not mime.startswith(ALLOWED_MIME_PREFIXES):
        raise HTTPException(415, "Only audio/video uploads allowed")
    if sentence_id is not None and db.get(Sentence, sentence_id) is None:
        raise HTTPException(404, "Sentence not found")

    max_bytes = settings.max_upload_mb * 1024 * 1024
    dest_dir = Path(settings.recordings_dir) / str(user.id) / str(sentence_id or "free")
    dest_dir.mkdir(parents=True, exist_ok=True)
    ext = Path(file.filename or "").suffix or ".webm"
    if len(ext) > 8 or not all(c.isalnum() or c == "." for c in ext):
        ext = ".webm"
    dest = dest_dir / f"{uuid.uuid4().hex}{ext}"

    size = 0
    with dest.open("wb") as fh:
        while chunk := await file.read(1024 * 1024):
            size += len(chunk)
            if size > max_bytes:
                fh.close()
                dest.unlink(missing_ok=True)
                raise HTTPException(413, "Recording too large")
            fh.write(chunk)
    if size == 0:
        dest.unlink(missing_ok=True)
        raise HTTPException(422, "Empty recording")

    rec = Recording(
        user_id=user.id,
        sentence_id=sentence_id,
        lesson_id=lesson_id,
        activity=activity,
        file_path=str(dest.relative_to(settings.recordings_dir)),
        mime_type=mime,
        duration_ms=duration_ms,
        size_bytes=size,
    )
    db.add(rec)
    db.flush()
    bump_daily_stats(db, user.id, recordings_count=1)
    db.commit()
    db.refresh(rec)
    return _out(rec)


@router.get("", response_model=list[RecordingOut])
def list_recordings(
    sentence_id: int | None = None,
    limit: int = 20,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    q = db.query(Recording).filter_by(user_id=user.id)
    if sentence_id is not None:
        q = q.filter_by(sentence_id=sentence_id)
    rows = q.order_by(Recording.id.desc()).limit(min(limit, 100)).all()
    return [_out(r) for r in rows]


@router.get("/{recording_id}/stream")
def stream_recording(
    recording_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    rec = db.get(Recording, recording_id)
    if rec is None or rec.user_id != user.id:
        raise HTTPException(404, "Recording not found")
    settings = get_settings()
    path = (Path(settings.recordings_dir) / rec.file_path).resolve()
    root = Path(settings.recordings_dir).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise HTTPException(404, "File missing")
    return FileResponse(path, media_type=rec.mime_type)
