"""Web Clipper ingestion endpoint for reading technical docs (Aruba / FortiGate / F5 / web)."""

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import ReviewItem, User, Vocabulary
from ..security import get_current_user
from ..services import dictionary

router = APIRouter(prefix="/ingest", tags=["ingest"])

# Seed high-frequency networking / engineering vocabulary tags (inspired by most-frequent-technology-english-words)
TECH_CORE_WORDS = {
    "vlan", "trunk", "subnet", "routing", "route", "gateway", "firewall", "policy",
    "tunnel", "ipsec", "bgp", "ospf", "acl", "nat", "dhcp", "dns", "snmp", "syslog",
    "latency", "throughput", "jitter", "packet", "payload", "handshake", "certificate",
    "authentication", "authorization", "failover", "redundancy", "cluster", "virtual",
    "load", "balance", "balancer", "pool", "health", "monitor", "timeout", "deprecated",
    "parameter", "interface", "endpoint", "provision", "deploy", "upgrade", "rollback",
    "troubleshoot", "diagnostic", "threshold", "bandwidth", "encryption", "cipher",
    "roaming", "channel", "beacon", "interference", "controller", "mobility", "ap",
    "ssid", "radius", "tacacs", "ldap", "saml", "oauth", "token", "quota", "rate",
}


class ClipIn(BaseModel):
    word: str = Field(..., min_length=1, max_length=120)
    meaning_zh: str = ""
    phonetic: str = ""
    context_sentence: str = ""
    source_url: str = ""
    auto_review: bool = True


class ClipOut(BaseModel):
    id: int
    word: str
    meaning_zh: str
    phonetic: str
    is_new: bool
    in_review: bool
    tech_core: bool


@router.post("/clip", response_model=ClipOut)
def clip_vocabulary(
    body: ClipIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    word = body.word.strip()
    if not word:
        raise HTTPException(422, "word required")

    low = word.lower()
    is_tech = low in TECH_CORE_WORDS or any(tok in TECH_CORE_WORDS for tok in low.split())

    hit = dictionary.lookup(word)
    meaning = (body.meaning_zh or hit.get("meaning_zh") or "").strip()
    phonetic = (body.phonetic or hit.get("phonetic") or "").strip()

    example_parts = []
    if body.context_sentence.strip():
        example_parts.append(body.context_sentence.strip())
    if is_tech:
        example_parts.append("[tech-core]")
    if body.source_url.strip():
        example_parts.append(f"Source: {body.source_url.strip()}")
    example = "\n".join(example_parts)

    existing = db.query(Vocabulary).filter_by(owner_id=user.id, word=word).one_or_none()
    is_new = existing is None
    if existing is None:
        v = Vocabulary(
            owner_id=user.id,
            word=word,
            phonetic=phonetic,
            meaning_zh=meaning,
            example=example,
        )
        db.add(v)
        db.flush()
    else:
        v = existing
        if not v.meaning_zh and meaning:
            v.meaning_zh = meaning
        if not v.phonetic and phonetic:
            v.phonetic = phonetic
        if not v.example and example:
            v.example = example

    ri = (
        db.query(ReviewItem)
        .filter_by(user_id=user.id, item_type="vocabulary", item_id=v.id)
        .one_or_none()
    )
    if body.auto_review and ri is None:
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
    return ClipOut(
        id=v.id,
        word=v.word,
        meaning_zh=v.meaning_zh,
        phonetic=v.phonetic,
        is_new=is_new,
        in_review=ri is not None,
        tech_core=is_tech,
    )
