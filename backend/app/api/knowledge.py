from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Media, Phrase, ReviewItem, Sentence, SentencePattern, User, Vocabulary
from ..schemas import (
    DictionaryOut,
    KnowledgeCounts,
    PatternIn,
    PatternOut,
    PatternPatch,
    PhraseIn,
    PhraseOut,
    PhrasePatch,
    ReviewState,
    VocabularyIn,
    VocabularyOut,
    VocabularyPatch,
)
from ..security import get_current_user
from ..services import dictionary
from ..services.frame import ensure_frame, source_for_media

router = APIRouter(prefix="/knowledge", tags=["knowledge"])

_TYPE_BY_MODEL = {Vocabulary: "vocabulary", Phrase: "phrase", SentencePattern: "pattern"}


def _review_map(db: Session, user: User, item_type: str, ids: list[int]) -> dict[int, ReviewItem]:
    if not ids:
        return {}
    rows = (
        db.query(ReviewItem)
        .filter(
            ReviewItem.user_id == user.id,
            ReviewItem.item_type == item_type,
            ReviewItem.item_id.in_(ids),
        )
        .all()
    )
    return {r.item_id: r for r in rows}


def _state(ri: ReviewItem | None) -> ReviewState | None:
    if ri is None:
        return None
    return ReviewState(
        in_review=True,
        state=ri.state,
        review_count=ri.review_count,
        mastery_score=ri.mastery_score,
        next_review_at=ri.next_review_at,
    )


def _delete_review_items(db: Session, user: User, item_type: str, item_id: int) -> None:
    db.query(ReviewItem).filter_by(
        user_id=user.id, item_type=item_type, item_id=item_id
    ).delete()


def _own_or_404(db: Session, model, pk: int, user: User):
    obj = db.get(model, pk)
    if obj is None or obj.owner_id != user.id:
        raise HTTPException(404, "Not found")
    return obj


def _search_filter(model, field, q: str | None):
    if not q:
        return None
    like = f"%{q.strip()}%"
    return or_(field.ilike(like), model.meaning_zh.ilike(like))


@router.get("/counts", response_model=KnowledgeCounts)
def knowledge_counts(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    def _count(model) -> int:
        return db.query(func.count(model.id)).filter(model.owner_id == user.id).scalar() or 0

    return KnowledgeCounts(
        vocabulary=_count(Vocabulary),
        phrase=_count(Phrase),
        pattern=_count(SentencePattern),
    )


@router.get("/dictionary", response_model=DictionaryOut)
def dictionary_lookup(
    q: str = Query(..., min_length=1, max_length=80),
    user: User = Depends(get_current_user),
):
    """Offline ECDICT lookup for the selection-driven vocabulary card."""
    return dictionary.lookup(q)


# ============================ Vocabulary ============================
@router.get("/vocabulary", response_model=list[VocabularyOut])
def list_vocabulary(
    q: str | None = Query(None),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    query = db.query(Vocabulary).filter(Vocabulary.owner_id == user.id)
    sf = _search_filter(Vocabulary, Vocabulary.word, q)
    if sf is not None:
        query = query.filter(sf)
    rows = query.order_by(Vocabulary.created_at.desc()).offset(offset).limit(limit).all()
    rmap = _review_map(db, user, "vocabulary", [r.id for r in rows])
    out = []
    for r in rows:
        o = VocabularyOut.model_validate(r)
        o.review = _state(rmap.get(r.id))
        out.append(o)
    return out


@router.post("/vocabulary", response_model=VocabularyOut, status_code=201)
def create_vocabulary(
    body: VocabularyIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    word = body.word.strip()
    if not word:
        raise HTTPException(422, "word required")
    exists = (
        db.query(Vocabulary)
        .filter_by(owner_id=user.id, word=word)
        .one_or_none()
    )
    if exists:
        raise HTTPException(409, "已在生词本")
    v = Vocabulary(
        owner_id=user.id, word=word, phonetic=body.phonetic,
        meaning_zh=body.meaning_zh, example=body.example, lesson_id=body.lesson_id,
        sentence_id=body.sentence_id, timestamp_sec=body.timestamp_sec,
    )
    db.add(v)
    db.flush()
    ri = None
    if body.auto_review:
        ri = ReviewItem(
            user_id=user.id,
            item_type="vocabulary",
            item_id=v.id,
            state="new",
            next_review_at=datetime.now(timezone.utc),
        )
        db.add(ri)
    db.commit()
    db.refresh(v)
    out = VocabularyOut.model_validate(v)
    out.review = _state(ri)
    return out


@router.patch("/vocabulary/{pk}", response_model=VocabularyOut)
def update_vocabulary(
    pk: int, body: VocabularyPatch, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    v = _own_or_404(db, Vocabulary, pk, user)
    data = body.model_dump(exclude_unset=True)
    if "word" in data:
        data["word"] = (data["word"] or "").strip()
        if not data["word"]:
            raise HTTPException(422, "word required")
    for k, val in data.items():
        setattr(v, k, val)
    db.commit()
    db.refresh(v)
    rmap = _review_map(db, user, "vocabulary", [v.id])
    out = VocabularyOut.model_validate(v)
    out.review = _state(rmap.get(v.id))
    return out


@router.delete("/vocabulary/{pk}", status_code=204)
def delete_vocabulary(pk: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    v = _own_or_404(db, Vocabulary, pk, user)
    _delete_review_items(db, user, "vocabulary", v.id)
    db.delete(v)
    db.commit()


def _frame(kind: str, pk: int, db: Session, user: User) -> FileResponse:
    model = Vocabulary if kind == "vocabulary" else Phrase
    obj = _own_or_404(db, model, pk, user)
    if obj.sentence_id is None:
        raise HTTPException(404, "无原片上下文")
    sentence = db.get(Sentence, obj.sentence_id)
    if sentence is None or sentence.segment is None:
        raise HTTPException(404, "原句已删除")
    media = db.get(Media, sentence.segment.media_id)
    at = obj.timestamp_sec or max(0, sentence.start_ms // 1000)
    jpg = ensure_frame(kind, pk, media, source_for_media(media), at)
    if jpg is None:
        raise HTTPException(404, "画面不可用")
    return FileResponse(jpg, media_type="image/jpeg")


@router.get("/vocabulary/{pk}/frame")
def vocabulary_frame(pk: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    return _frame("vocabulary", pk, db, user)


@router.get("/phrases/{pk}/frame")
def phrase_frame(pk: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    return _frame("phrase", pk, db, user)


# ============================ Phrase ============================
@router.get("/phrases", response_model=list[PhraseOut])
def list_phrases(
    q: str | None = Query(None),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    query = db.query(Phrase).filter(Phrase.owner_id == user.id)
    sf = _search_filter(Phrase, Phrase.text, q)
    if sf is not None:
        query = query.filter(sf)
    rows = query.order_by(Phrase.created_at.desc()).offset(offset).limit(limit).all()
    rmap = _review_map(db, user, "phrase", [r.id for r in rows])
    out = []
    for r in rows:
        o = PhraseOut.model_validate(r)
        o.review = _state(rmap.get(r.id))
        out.append(o)
    return out


@router.post("/phrases", response_model=PhraseOut, status_code=201)
def create_phrase(
    body: PhraseIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    text = body.text.strip()
    if not text:
        raise HTTPException(422, "text required")
    exists = db.query(Phrase).filter_by(owner_id=user.id, text=text).one_or_none()
    if exists:
        raise HTTPException(409, "已在生词本")
    p = Phrase(
        owner_id=user.id, text=text, meaning_zh=body.meaning_zh,
        example=body.example, lesson_id=body.lesson_id,
        sentence_id=body.sentence_id, timestamp_sec=body.timestamp_sec,
    )
    db.add(p)
    db.commit()
    db.refresh(p)
    return PhraseOut.model_validate(p)


@router.patch("/phrases/{pk}", response_model=PhraseOut)
def update_phrase(
    pk: int, body: PhrasePatch, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    p = _own_or_404(db, Phrase, pk, user)
    data = body.model_dump(exclude_unset=True)
    if "text" in data:
        data["text"] = (data["text"] or "").strip()
        if not data["text"]:
            raise HTTPException(422, "text required")
    for k, val in data.items():
        setattr(p, k, val)
    db.commit()
    db.refresh(p)
    rmap = _review_map(db, user, "phrase", [p.id])
    out = PhraseOut.model_validate(p)
    out.review = _state(rmap.get(p.id))
    return out


@router.delete("/phrases/{pk}", status_code=204)
def delete_phrase(pk: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    p = _own_or_404(db, Phrase, pk, user)
    _delete_review_items(db, user, "phrase", p.id)
    db.delete(p)
    db.commit()


# ============================ SentencePattern ============================
@router.get("/patterns", response_model=list[PatternOut])
def list_patterns(
    q: str | None = Query(None),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    query = db.query(SentencePattern).filter(SentencePattern.owner_id == user.id)
    if q:
        like = f"%{q.strip()}%"
        query = query.filter(
            or_(SentencePattern.pattern.ilike(like), SentencePattern.meaning_zh.ilike(like))
        )
    rows = query.order_by(SentencePattern.created_at.desc()).offset(offset).limit(limit).all()
    rmap = _review_map(db, user, "pattern", [r.id for r in rows])
    out = []
    for r in rows:
        o = PatternOut.model_validate(r)
        o.review = _state(rmap.get(r.id))
        out.append(o)
    return out


@router.post("/patterns", response_model=PatternOut, status_code=201)
def create_pattern(
    body: PatternIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    pattern = body.pattern.strip()
    if not pattern:
        raise HTTPException(422, "pattern required")
    exists = db.query(SentencePattern).filter_by(owner_id=user.id, pattern=pattern).one_or_none()
    if exists:
        raise HTTPException(409, "已在生词本")
    sp = SentencePattern(
        owner_id=user.id, pattern=pattern, examples=body.examples, meaning_zh=body.meaning_zh,
    )
    db.add(sp)
    db.commit()
    db.refresh(sp)
    return PatternOut.model_validate(sp)


@router.patch("/patterns/{pk}", response_model=PatternOut)
def update_pattern(
    pk: int, body: PatternPatch, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    sp = _own_or_404(db, SentencePattern, pk, user)
    data = body.model_dump(exclude_unset=True)
    if "pattern" in data:
        data["pattern"] = (data["pattern"] or "").strip()
        if not data["pattern"]:
            raise HTTPException(422, "pattern required")
    for k, val in data.items():
        setattr(sp, k, val)
    db.commit()
    db.refresh(sp)
    rmap = _review_map(db, user, "pattern", [sp.id])
    out = PatternOut.model_validate(sp)
    out.review = _state(rmap.get(sp.id))
    return out


@router.delete("/patterns/{pk}", status_code=204)
def delete_pattern(pk: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    sp = _own_or_404(db, SentencePattern, pk, user)
    _delete_review_items(db, user, "pattern", sp.id)
    db.delete(sp)
    db.commit()
