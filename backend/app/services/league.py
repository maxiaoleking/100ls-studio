"""周联赛（升级计划 4.1）：按自然周分组排位，只排 XP 与过关句数。

两条验收硬约束决定了这里的写法：

1. **榜单数字就是流水本身。** 周 XP = 那一周 `xp_events.amount` 求和（含冻结卡这类负数），
   过关句数 = 同区间 `source='shadow_pass'` 的行数。不另起一套统计口径，就不会出现
   联赛页和 XP 流水对不上的数。
2. **周一自动结算升降级。** 结算挂在读上：GET 联赛页先把已经过完的周逐周补结算，所以哪怕
   整周没人登录、哪怕容器重启，下一次打开时升降级也已经发生 —— 不需要 cron，也就没有
   「cron 没跑」这种漏结算。

小组是算出来的，不存：把**全部注册账号**按 user_id 排序，按周序号轮转偏移后每 `GROUP_SIZE`
人切一组。池子刻意与「谁在看」无关，所以同一周同组的人看到的组人数、名次、判定完全一致
（早期版本按"本周有流水的人"建池，结果两个人互相看不到对方，`group_size` 一边 2 一边 1）。
任何一周的分组都能凭花名册复现，所以补结算的历史判定和当时打开页面看到的榜单是同一个
判定。升段有两条路：周 XP 越过进阶线，或者在小组里排第 1 —— 但排第 1 这条要求**本周至
少有 `MIN_RANK_PROMOTION_GROUP` 个人真的练过**（`active_members`），否则一个人独占的组天
天升段，名次就不值钱。只有你一个人时升段只认 XP 进阶线。

可见范围就是计划里的「仅好友/同组可见」：这台局域网实例没有好友关系表，组就是受众 ——
接口只返回你所在小组的成员，别的成绩一概不出。
"""

from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models import LeagueMembership, LeagueStanding, User, XpEvent

GROUP_SIZE = 8
# 一次最多补结算多少周：再久以前的事不值得为它写一串零分历史
SETTLE_LOOKBACK_WEEKS = 8
# 本周不足这么多人挣到 XP 时，"排第 1" 不算成绩（否则单人类目天天升段）
MIN_RANK_PROMOTION_GROUP = 3
HISTORY_WEEKS = 8
PASS_SOURCE = "shadow_pass"


@dataclass(frozen=True)
class TierRule:
    key: str
    label: str
    icon: str
    # 本周 XP 到这个数就直接升一段；None 表示已是顶级
    promote_xp: int | None


TIERS: tuple[TierRule, ...] = (
    TierRule("bronze", "青铜", "🥉", 60),
    TierRule("silver", "白银", "🥈", 150),
    TierRule("gold", "黄金", "🥇", 280),
    TierRule("platinum", "铂金", "💠", 420),
    TierRule("diamond", "钻石", "💎", None),
)


def _as_utc(value: datetime) -> datetime:
    # SQLite 取回来的是 naive（存的本就是 UTC），不能让它按本机时区再解释一遍
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _day_dt(day: date) -> datetime:
    return datetime(day.year, day.month, day.day, tzinfo=timezone.utc)


def week_of(day: date) -> date:
    return day - timedelta(days=day.weekday())


def current_week(now: datetime | None = None) -> date:
    return week_of(_as_utc(now or datetime.now(timezone.utc)).date())


def tier_at(index: int) -> TierRule:
    return TIERS[max(0, min(index, len(TIERS) - 1))]


def _now(value: datetime | None) -> datetime:
    return _as_utc(value or datetime.now(timezone.utc))


def _weekly_ledger(db: Session, since: date, until: date) -> dict[date, dict[int, tuple[int, int]]]:
    """`[since, until)` 逐周 → {user_id: (周 XP, 过关句数)}，一次查询取回流水后在 Python 分桶。

    不在 SQL 里 date_trunc：SQLite 测试库和 PG 生产库要给出同一个数（同 badges 的逐行扫描）。
    """
    rows = (
        db.query(XpEvent.user_id, XpEvent.source, XpEvent.amount, XpEvent.created_at)
        .filter(XpEvent.created_at >= _day_dt(since), XpEvent.created_at < _day_dt(until))
        .all()
    )
    buckets: dict[date, dict[int, list[int]]] = {}
    for uid, source, amount, created in rows:
        cell = buckets.setdefault(week_of(_as_utc(created).date()), {}).setdefault(
            int(uid), [0, 0]
        )
        cell[0] += int(amount or 0)
        if source == PASS_SOURCE:
            cell[1] += 1
    return {
        week: {uid: (xp, passes) for uid, (xp, passes) in cell.items()}
        for week, cell in buckets.items()
    }


def _rotate(order: list[int], offset: int) -> list[int]:
    if not order:
        return order
    k = offset % len(order)
    return order[k:] + order[:k]


def _roster(db: Session) -> set[int]:
    """建池用的花名册：全部账号。刻意不看流水，否则同组两个人会算出两个不同的组。"""
    return {int(uid) for (uid,) in db.query(User.id).all()}


def group_of(week: date, pool: set[int], user_id: int) -> list[int]:
    """确定性分组：排序 → 按周轮转 → 每 GROUP_SIZE 人一刀，取含你的那一刀。"""
    ordered = sorted(pool | {user_id})
    rotated = _rotate(ordered, week.toordinal() // 7)
    for i in range(0, len(rotated), GROUP_SIZE):
        chunk = rotated[i : i + GROUP_SIZE]
        if user_id in chunk:
            return chunk
    return [user_id]


def ranked_by_week(members: list[int], totals: dict[int, tuple[int, int]]) -> list[int]:
    """XP 优先，同分看过关句数，再看 user_id —— 排序必须可复现，不然名次会漂。"""
    return sorted(
        members,
        key=lambda uid: (-totals.get(uid, (0, 0))[0], -totals.get(uid, (0, 0))[1], uid),
    )


def active_count(members: list[int], totals: dict[int, tuple[int, int]]) -> int:
    """本周真挣到 XP 的组员数（正数才算：只兑换过冻结卡的那种负数不算练过）。"""
    return sum(1 for uid in members if totals.get(uid, (0, 0))[0] > 0)


def settle_week(
    tier: int, week_xp: int, rank: int | None, active_members: int
) -> tuple[int, str]:
    """一周结算完该升该降。规则全在这里，测试逐条对着它跑。

    `active_members` 是本周真正挣到 XP 的组员数（不是组的大小）：名次这条升段路只认它，
    不然一个人都没练的组里，随便挣 3 XP 就是"第 1 名"。
    """
    rule = tier_at(tier)
    if week_xp <= 0:
        if tier == 0:
            return 0, "整周未练习，已在最低段"
        return tier - 1, "整周未练习，降一段"

    reasons: list[str] = []
    if rule.promote_xp is not None and week_xp >= rule.promote_xp:
        reasons.append(f"周 XP {week_xp} 越过 {rule.label} 进阶线 {rule.promote_xp}")
    if rank == 1 and active_members >= MIN_RANK_PROMOTION_GROUP:
        reasons.append(f"{active_members} 人本周有成绩，排第 1")

    if rule.promote_xp is None:
        return tier, "已是最高段位"
    if reasons:
        return tier + 1, "；".join(reasons)
    return tier, f"保持 {rule.label} · 距进阶线还需 {rule.promote_xp - week_xp} XP"


def _membership(db: Session, user_id: int) -> LeagueMembership:
    row = (
        db.query(LeagueMembership).filter_by(user_id=user_id).one_or_none()
    )
    if row is None:
        row = LeagueMembership(user_id=user_id, tier=0)
        db.add(row)
        db.flush()
    return row


def _first_xp_week(db: Session, user_id: int) -> date | None:
    earliest = db.query(func.min(XpEvent.created_at)).filter(
        XpEvent.user_id == user_id
    ).scalar()
    return week_of(_as_utc(earliest).date()) if earliest else None


def _standing_dict(row: LeagueStanding) -> dict:
    return {
        "week_start": row.week_start,
        "xp": row.xp,
        "passes": row.passes,
        "rank": row.rank,
        "group_size": row.group_size,
        "tier_start": row.tier_start,
        "tier_end": row.tier_end,
        "promoted": row.promoted,
        "demoted": row.demoted,
        "change_note": row.change_note,
    }


def settle(db: Session, user: User, now: datetime | None = None) -> list[dict]:
    """把已结束的周逐周结算掉，返回本次新结算的周（前端拿去弹「升段」提示）。"""
    now = _now(now)
    this_week = current_week(now)
    membership = _membership(db, user.id)

    floor = this_week - timedelta(weeks=SETTLE_LOOKBACK_WEEKS)
    if membership.settled_through is not None:
        start = membership.settled_through + timedelta(days=7)
    else:
        first = _first_xp_week(db, user.id)
        if first is None:
            return []  # 一分 XP 没挣过：没有可结算的历史
        start = first
    start = max(start, floor)
    if start >= this_week:
        return []

    # 建池只看花名册，不看流水：这样同组的人算出来的组、名次、判定完全一样
    roster = _roster(db)
    ledger = _weekly_ledger(db, start, this_week)
    settled: list[dict] = []
    cursor = start
    while cursor < this_week:
        totals = ledger.get(cursor, {})
        members = group_of(cursor, roster, user.id)
        ranked = ranked_by_week(members, totals)
        rank = ranked.index(user.id) + 1 if user.id in ranked else None
        xp, passes = totals.get(user.id, (0, 0))
        before = membership.tier
        after, note = settle_week(before, xp, rank, active_count(members, totals))
        row = LeagueStanding(
            user_id=user.id,
            week_start=cursor,
            tier_start=before,
            tier_end=after,
            xp=xp,
            passes=passes,
            rank=rank,
            group_size=len(members),
            promoted=after > before,
            demoted=after < before,
            change_note=note,
        )
        db.add(row)
        membership.tier = after
        membership.settled_through = cursor
        db.flush()
        settled.append(_standing_dict(row))
        cursor += timedelta(days=7)
    return settled


def history(db: Session, user_id: int, limit: int = HISTORY_WEEKS) -> list[dict]:
    rows = (
        db.query(LeagueStanding)
        .filter_by(user_id=user_id)
        .order_by(LeagueStanding.week_start.desc())
        .limit(limit)
        .all()
    )
    return [_standing_dict(row) for row in reversed(rows)]


def board(db: Session, user: User, now: datetime | None = None) -> dict:
    """本周实时榜：不落库，数字现从流水里算，所以刷新一次就是一个真时时的名次。"""
    now = _now(now)
    week = current_week(now)
    totals = _weekly_ledger(db, week, week + timedelta(days=7)).get(week, {})
    members = group_of(week, _roster(db), user.id)

    names = {
        u.id: (u.display_name or u.username)
        for u in db.query(User).filter(User.id.in_(members)).all()
    }
    tiers = {
        m.user_id: m.tier
        for m in db.query(LeagueMembership).filter(
            LeagueMembership.user_id.in_(members)
        ).all()
    }
    ranked = ranked_by_week(members, totals)
    my_xp, my_passes = totals.get(user.id, (0, 0))
    return {
        "week_start": week,
        "week_end": week + timedelta(days=7),
        "days_left": 7 - now.date().weekday(),
        "group_size": len(members),
        "active_members": active_count(members, totals),
        "my_rank": ranked.index(user.id) + 1,
        "my_xp": my_xp,
        "my_passes": my_passes,
        "members": [
            {
                "user_id": uid,
                "name": names.get(uid, f"学习者 {uid}"),
                "xp": totals.get(uid, (0, 0))[0],
                "passes": totals.get(uid, (0, 0))[1],
                "tier": tiers.get(uid, 0),
                "rank": i + 1,
                "is_me": uid == user.id,
            }
            for i, uid in enumerate(ranked)
        ],
    }


def league_state(db: Session, user: User, now: datetime | None = None) -> dict:
    """GET 的同步点：先结算，再出当前周榜单 + 历史 + 段位阶梯。"""
    newly = settle(db, user, now)
    membership = _membership(db, user.id)
    return {
        "tier": membership.tier,
        "tiers": [
            {
                "index": i,
                "key": t.key,
                "label": t.label,
                "icon": t.icon,
                "promote_xp": t.promote_xp,
            }
            for i, t in enumerate(TIERS)
        ],
        "min_rank_group": MIN_RANK_PROMOTION_GROUP,
        **board(db, user, now),
        "history": history(db, user.id),
        "newly_settled": newly,
    }
