"""数据导出（升级计划 4.4）：生词本 → CSV / Anki 可导入 TSV，学习数据 → 全量 JSON。

全程本机生成，不联网、不落盘中间文件。口径与统计页一致：同一批行、同一套字段。
"""

import csv
import io
from datetime import date, datetime

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse, Response
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..models import (
    AchievementBadge,
    Lesson,
    LearningStatistics,
    LeagueMembership,
    LeagueStanding,
    Phrase,
    PracticeSession,
    PronunciationScore,
    Recording,
    ReviewItem,
    Sentence,
    SentencePattern,
    StreakEvent,
    User,
    UserLessonProgress,
    UserSentenceProgress,
    Vocabulary,
    XpEvent,
)
from ..security import get_current_user

router = APIRouter(prefix="/export", tags=["export"])

# 生词本一行 = 一个词条。`link` 指回原句的精听页，`timestamp_sec` 是给 Anki 用的时间戳。
VOCAB_COLUMNS = [
    "type",
    "term",
    "phonetic",
    "meaning_zh",
    "example",
    "example_zh",
    "lesson",
    "timestamp_sec",
    "sentence_id",
    "tags",
    "link",
]


def _origin(request: Request) -> str:
    """导出里的链接要能在别的设备上点开，所以得是绝对地址。

    容器 nginx 会把外层 `X-Forwarded-Proto` 覆盖成内部 scheme，所以优先读 `.env` 里的
    `PUBLIC_BASE_URL`；没配就退回请求头（本机访问时仍然正确）。
    """
    configured = get_settings().public_base_url.strip().rstrip("/")
    if configured:
        return configured
    host = request.headers.get("host", "")
    if not host:
        return ""
    proto = request.headers.get("x-forwarded-proto", "http").split(",")[0].strip()
    return f"{proto}://{host}"


def _sentence_info(db: Session, sentence_ids: set[int]) -> dict[int, Sentence]:
    if not sentence_ids:
        return {}
    return {
        s.id: s
        for s in db.query(Sentence).filter(Sentence.id.in_(sentence_ids)).all()
    }


def _lesson_titles(db: Session, lesson_ids: set[int]) -> dict[int, str]:
    if not lesson_ids:
        return {}
    return {l.id: l.title for l in db.query(Lesson).filter(Lesson.id.in_(lesson_ids)).all()}


def _vocab_rows(db: Session, user: User, origin: str) -> list[dict]:
    vocab = db.query(Vocabulary).filter_by(owner_id=user.id).order_by(Vocabulary.id).all()
    phrases = db.query(Phrase).filter_by(owner_id=user.id).order_by(Phrase.id).all()
    patterns = (
        db.query(SentencePattern).filter_by(owner_id=user.id).order_by(SentencePattern.id).all()
    )

    items = (*vocab, *phrases, *patterns)
    sentences = _sentence_info(
        db, {x.sentence_id for x in items if getattr(x, "sentence_id", None)}
    )
    titles = _lesson_titles(db, {x.lesson_id for x in items if getattr(x, "lesson_id", None)})

    rows: list[dict] = []

    def add(kind: str, term: str, phonetic: str, meaning: str, example: str, item) -> None:
        # 句型卡没有出处列（只有词和短语记 sentence_id），所以只能导出不带回链的行
        lesson_id = getattr(item, "lesson_id", None)
        sentence_id = getattr(item, "sentence_id", None)
        sentence = sentences.get(sentence_id) if sentence_id else None
        rows.append(
            {
                "type": kind,
                "term": term,
                "phonetic": phonetic,
                "meaning_zh": meaning,
                "example": example,
                "example_zh": (sentence.text_zh or "") if sentence else "",
                "lesson": titles.get(lesson_id, "") if lesson_id else "",
                "timestamp_sec": (
                    getattr(item, "timestamp_sec", 0)
                    or (sentence.start_ms // 1000 if sentence else 0)
                ),
                "sentence_id": sentence_id or "",
                "tags": f"100LS/{kind}",
                "link": (
                    f"{origin}/lesson/{lesson_id}/train/{sentence_id}"
                    if origin and lesson_id and sentence_id
                    else ""
                ),
            }
        )

    for v in vocab:
        add("word", v.word, v.phonetic, v.meaning_zh, v.example, v)
    for p in phrases:
        add("phrase", p.text, "", p.meaning_zh, p.example, p)
    for pt in patterns:
        examples = pt.examples if isinstance(pt.examples, list) else []
        add("pattern", pt.pattern, "", pt.meaning_zh, " / ".join(str(x) for x in examples), pt)
    return rows


def _attachment(filename: str, media_type: str, body: str, bom: bool = True) -> Response:
    # BOM 是给 Excel 双击不乱码用的；Anki 认的是行首 `#`，前面塞 BOM 会让它读不到指令
    payload = body.encode("utf-8-sig" if bom else "utf-8")
    return Response(
        content=payload,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/vocabulary")
def export_vocabulary(
    request: Request,
    format: str = Query("csv", pattern="^(csv|anki)$"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """`csv` 给人看（Excel/Numbers），`anki` 给 Anki 2.1.55+ 直接认字段。

    Anki 侧不做 .apkg：包体要带媒体库，而原音得靠登录态现取，CSV 里塞不进可用的
    `[sound:]`。所以导出的是**例句时间戳 + 回原片的链接**，音频仍在 100LS 里听。
    """
    rows = _vocab_rows(db, user, _origin(request))
    today = date.today().strftime("%Y%m%d")

    buf = io.StringIO()
    if format == "anki":
        # 行首 `#` 是 Anki 的文件内元数据，不是数据行；字段名靠 `#columns:` 而不是表头行
        buf.write("#separator:Tab\n#html:false\n#deck:100LS\n")
        buf.write("#columns:" + "\t".join(VOCAB_COLUMNS) + "\n")
        writer = csv.writer(buf, delimiter="\t", lineterminator="\n")
        for row in rows:
            writer.writerow([_flat(row[c]) for c in VOCAB_COLUMNS])
        return _attachment(
            f"ls100-vocab-{today}.tsv",
            "text/tab-separated-values",
            buf.getvalue(),
            bom=False,
        )

    writer = csv.writer(buf)
    writer.writerow(VOCAB_COLUMNS)
    for row in rows:
        writer.writerow([row[c] for c in VOCAB_COLUMNS])
    return _attachment(f"ls100-vocab-{today}.csv", "text/csv", buf.getvalue())


def _flat(value: object) -> object:
    """TSV 里没有转义这回事：制表符和换行必须就地换掉，否则整行错位。"""
    if isinstance(value, str):
        return " ".join(value.split())
    return value


def _row(obj) -> dict:
    out = {}
    for column in obj.__table__.columns:
        value = getattr(obj, column.name)
        if isinstance(value, (datetime, date)):
            value = value.isoformat()
        out[column.name] = value
    return out


def _table(db: Session, model, user: User) -> list[dict]:
    owner = "owner_id" if hasattr(model, "owner_id") else "user_id"
    rows = db.query(model).filter(getattr(model, owner) == user.id).order_by(model.id).all()
    return [_row(r) for r in rows]


@router.get("/data")
def export_data(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """全量 JSON：账号设置 + 每一张属于这个用户的表，录音只给元数据不给音频。"""
    payload = {
        "exported_at": datetime.now().isoformat(timespec="seconds"),
        "app": "100LS",
        "schema_version": 1,
        "user": {
            "id": user.id,
            "username": user.username,
            "display_name": user.display_name,
            "role": user.role,
            "goal": user.goal,
            "daily_goal_minutes": user.daily_goal_minutes,
            "streak_freeze_count": user.streak_freeze_count,
            "onboarded_at": user.onboarded_at.isoformat() if user.onboarded_at else None,
            "created_at": user.created_at.isoformat() if user.created_at else None,
        },
        "vocabulary": _table(db, Vocabulary, user),
        "phrases": _table(db, Phrase, user),
        "sentence_patterns": _table(db, SentencePattern, user),
        "review_items": _table(db, ReviewItem, user),
        "lesson_progress": _table(db, UserLessonProgress, user),
        "sentence_progress": _table(db, UserSentenceProgress, user),
        "practice_sessions": _table(db, PracticeSession, user),
        "pronunciation_scores": _table(db, PronunciationScore, user),
        "daily_statistics": _table(db, LearningStatistics, user),
        "xp_events": _table(db, XpEvent, user),
        "streak_events": _table(db, StreakEvent, user),
        "achievement_badges": _table(db, AchievementBadge, user),
        "league_memberships": _table(db, LeagueMembership, user),
        "league_standings": _table(db, LeagueStanding, user),
        "recordings": _table(db, Recording, user),
    }
    payload["counts"] = {k: len(v) for k, v in payload.items() if isinstance(v, list)}
    filename = f"ls100-data-{date.today().strftime('%Y%m%d')}.json"
    return JSONResponse(
        payload,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
