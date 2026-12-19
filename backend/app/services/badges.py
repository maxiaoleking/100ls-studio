"""成就徽章（升级计划 4.2）：规则表配置化 + 徽章口径与统计页对齐。

规则表是纯数据：改阈值、加徽章只动 `BADGE_RULES`，前端不需要跟着改。
每个指标都复用 statistics/gamify 里已经用过的同一张表、同一个过滤条件，
所以徽章和四维能力区不会各说各话（计划第四阶段 DoD：XP/分数同源）。

点亮只写一次：徽章记录的是"曾经达成"，指标后面回落也不收回。
"""

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import case, func
from sqlalchemy.orm import Session

from ..models import (
    AchievementBadge,
    LearningStatistics,
    PronunciationScore,
    ReviewItem,
    UserSentenceProgress,
)

# 分类只用于前端分组展示，顺序即徽章墙上的出现顺序
CATEGORY_LABELS: dict[str, str] = {
    "consistency": "坚持",
    "ability": "能力",
    "challenge": "挑战",
}

# 跟 abilities() 一致：语速容忍带不参与徽章，发音徽章只看 7 天均分
PRON_WINDOW_DAYS = 7
# 一两次运气不配点亮能力徽章，至少要有这么多样本
PRON_MIN_ATTEMPTS = 10
MASTERED_GRADES = ("good", "easy")
# 浮点分数存 0..1，"全对"要容忍序列化误差
PERFECT_DICTATION = 0.999


@dataclass(frozen=True)
class BadgeRule:
    key: str
    category: str
    label: str
    metric: str
    target: float
    detail: str
    icon: str
    unit: str
    min_sample: int = 0


BADGE_RULES: list[BadgeRule] = [
    BadgeRule("days_7", "consistency", "七日打卡", "learning_days", 7, "累计打卡 7 天", "📅", "天"),
    BadgeRule("days_30", "consistency", "月度坚持", "learning_days", 30, "累计打卡 30 天", "🗓️", "天"),
    BadgeRule("days_100", "consistency", "百日不断", "learning_days", 100, "累计打卡 100 天", "💎", "天"),
    BadgeRule(
        "pron_85",
        "ability",
        "发音 85",
        "pron_avg",
        85,
        f"近 {PRON_WINDOW_DAYS} 天跟读均分 ≥ 85（至少 {PRON_MIN_ATTEMPTS} 次）",
        "🎯",
        "分",
        PRON_MIN_ATTEMPTS,
    ),
    BadgeRule(
        "vocab_500",
        "ability",
        "词汇 500",
        "vocab_mastered",
        500,
        "生词本里 500 张卡复习到 Good/Easy",
        "📚",
        "词",
    ),
    BadgeRule(
        "dictation_perfect",
        "challenge",
        "听写全对",
        "perfect_dictations",
        1,
        "任一句听写拿到满分",
        "✍️",
        "句",
    ),
    BadgeRule(
        "pass_streak_10",
        "challenge",
        "十连过关",
        "pass_streak",
        10,
        "连续 10 次跟读都过及格线",
        "⚡",
        "连",
    ),
]


def _pass_streak(db: Session, user_id: int) -> int:
    """按写入顺序扫一遍跟读记录，取最长的连续过关段。

    逐行扫描而不是 SQL 窗口函数：SQLite 测试库和 PG 生产库要给出同一个数。
    """
    best = run = 0
    for (passed,) in db.query(PronunciationScore.passed).filter(
        PronunciationScore.user_id == user_id
    ).order_by(PronunciationScore.id).all():
        run = run + 1 if passed else 0
        best = max(best, run)
    return best


def badge_metrics(db: Session, user_id: int) -> tuple[dict[str, float], dict[str, int]]:
    """(指标值, 样本数)。样本数只有发音维度用到，其余指标本身就是计数。"""
    week_ago = datetime.now(timezone.utc) - timedelta(days=PRON_WINDOW_DAYS)

    learning_days = (
        db.query(func.count(func.distinct(LearningStatistics.day)))
        .filter(LearningStatistics.user_id == user_id)
        .scalar()
        or 0
    )
    pron_attempts, pron_avg = db.query(
        func.count(PronunciationScore.id),
        func.coalesce(func.avg(PronunciationScore.total), 0.0),
    ).filter(
        PronunciationScore.user_id == user_id,
        PronunciationScore.created_at >= week_ago,
    ).one()
    vocab_mastered = db.query(
        func.coalesce(
            func.sum(case((ReviewItem.last_grade.in_(MASTERED_GRADES), 1), else_=0)), 0
        )
    ).filter(
        ReviewItem.user_id == user_id,
        ReviewItem.item_type == "vocabulary",
        ReviewItem.last_grade.isnot(None),
    ).scalar() or 0
    perfect_dictations = (
        db.query(func.count(UserSentenceProgress.id))
        .filter(
            UserSentenceProgress.user_id == user_id,
            UserSentenceProgress.dictation_score >= PERFECT_DICTATION,
        )
        .scalar()
        or 0
    )

    return (
        {
            "learning_days": float(learning_days),
            "pron_avg": round(float(pron_avg), 1),
            "vocab_mastered": float(vocab_mastered),
            "perfect_dictations": float(perfect_dictations),
            "pass_streak": float(_pass_streak(db, user_id)),
        },
        {"pron_avg": int(pron_attempts)},
    )


def sync_badges(db: Session, user_id: int) -> tuple[list[dict], list[dict]]:
    """算一遍规则表，把新达成的写进徽章表。返回 (全部徽章, 本次新点亮)。"""
    values, samples = badge_metrics(db, user_id)
    earned_at = {
        row.key: row.earned_at
        for row in db.query(AchievementBadge).filter(AchievementBadge.user_id == user_id).all()
    }
    now = datetime.now(timezone.utc)
    badges: list[dict] = []
    newly: list[dict] = []

    for rule in BADGE_RULES:
        value = values.get(rule.metric, 0.0)
        sample = samples.get(rule.metric, 0)
        hit = value >= rule.target and sample >= rule.min_sample
        stamp = earned_at.get(rule.key)
        just_earned = False
        if stamp is None and hit:
            db.add(
                AchievementBadge(
                    user_id=user_id, key=rule.key, metric_value=value, earned_at=now
                )
            )
            stamp = now
            just_earned = True
        badge = {
            "key": rule.key,
            "category": rule.category,
            "label": rule.label,
            "icon": rule.icon,
            "detail": rule.detail,
            "value": value,
            "target": rule.target,
            "unit": rule.unit,
            "earned": stamp is not None,
            "earned_at": stamp,
        }
        badges.append(badge)
        if just_earned:
            newly.append(badge)

    db.flush()
    return badges, newly
