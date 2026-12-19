"""周联赛（升级计划 4.1）：榜单=流水、结算只一次、升降级规则与分组可复现。"""

from datetime import datetime, time, timedelta, timezone

from app.db import SessionLocal
from app.models import LeagueStanding, User, XpEvent
from app.services.gamify import DICTATION_XP, SHADOW_XP
from app.services.league import (
    GROUP_SIZE,
    MIN_RANK_PROMOTION_GROUP,
    TIERS,
    active_count,
    group_of,
    ranked_by_week,
    settle_week,
    week_of,
)


def _member(client, name):
    res = client.post("/api/v1/auth/register", json={"username": name, "password": "secret123"})
    assert res.status_code == 201, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def _uid(username):
    db = SessionLocal()
    try:
        return db.query(User.id).filter_by(username=username).one().id
    finally:
        db.close()


def _this_monday():
    return week_of(datetime.now(timezone.utc).date())


def _weeks(n):
    return _this_monday() - timedelta(weeks=n)


def _grant(user_id, monday, source, amount, times=1):
    """直接写流水：联赛只认这张表，所以测试也从这里进。"""
    db = SessionLocal()
    try:
        when = datetime.combine(monday + timedelta(days=1), time(9, 0), tzinfo=timezone.utc)
        for _ in range(times):
            db.add(XpEvent(user_id=user_id, source=source, amount=amount, created_at=when))
        db.commit()
    finally:
        db.close()


def _ledger_totals(user_id, since, until):
    """独立复算一遍周流水，作为榜单的对照。"""
    db = SessionLocal()
    try:
        rows = (
            db.query(XpEvent.source, XpEvent.amount)
            .filter(
                XpEvent.user_id == user_id,
                XpEvent.created_at >= datetime.combine(since, time(0), tzinfo=timezone.utc),
                XpEvent.created_at < datetime.combine(until, time(0), tzinfo=timezone.utc),
            )
            .all()
        )
    finally:
        db.close()
    return sum(a for _, a in rows), sum(1 for s, _ in rows if s == "shadow_pass")


def _league(client, headers):
    res = client.get("/api/v1/league", headers=headers)
    assert res.status_code == 200, res.text
    return res.json()


def _standings(user_id):
    db = SessionLocal()
    try:
        rows = (
            db.query(LeagueStanding)
            .filter_by(user_id=user_id)
            .order_by(LeagueStanding.week_start)
            .all()
        )
        return [{c.name: getattr(r, c.name) for c in r.__table__.columns} for r in rows]
    finally:
        db.close()


def _shadow(client, headers, sentence_id, lesson_id, total):
    res = client.post(
        "/api/v1/progress/shadowing-score",
        headers=headers,
        json={
            "sentence_id": sentence_id,
            "lesson_id": lesson_id,
            "total": total,
            "coverage": 0.9,
            "timing": 0.85,
            "pause": 0.85,
            "pron": 0.85,
            "rate_ratio": 1.0,
            "ref_duration_ms": 3000,
            "user_duration_ms": 3000,
            "issues": [],
        },
    )
    assert res.status_code == 201, res.text


def _dictate(client, headers, sentence_id, lesson_id):
    res = client.post(
        "/api/v1/progress/sentence",
        headers=headers,
        json={
            "sentence_id": sentence_id,
            "lesson_id": lesson_id,
            "activity": "dictation",
            "duration_ms": 4000,
            "score": 0.7,
        },
    )
    assert res.status_code == 204


# ---------- 规则本身（纯函数，不依赖数据库）----------
def test_promotion_needs_the_xp_line_or_a_real_group():
    line = TIERS[0].promote_xp
    # 本周只有一个人练过：排第 1 不算成绩，这是冷启动唯一的诚实做法
    assert settle_week(0, line - 1, rank=1, active_members=1)[0] == 0
    assert settle_week(0, line - 1, rank=1, active_members=MIN_RANK_PROMOTION_GROUP - 1)[0] == 0
    assert settle_week(0, line - 1, rank=2, active_members=8)[0] == 0
    # 卡线算达成，哪怕组里只有自己
    promoted, note = settle_week(0, line, rank=1, active_members=1)
    assert promoted == 1 and "进阶线" in note
    # 够人的小组里第 1 不必碰线也能升
    promoted, note = settle_week(0, line - 1, rank=1, active_members=5)
    assert promoted == 1 and "排第 1" in note


def test_demotion_stops_at_bronze_and_diamond_is_a_ceiling():
    assert settle_week(2, 0, rank=3, active_members=8)[0] == 1
    assert settle_week(2, -200, rank=8, active_members=8)[0] == 1  # 冻结卡那种负数照样算未练习
    assert settle_week(0, 0, rank=4, active_members=8) == (0, "整周未练习，已在最低段")
    top = len(TIERS) - 1
    assert settle_week(top, 10_000, rank=1, active_members=8)[0] == top


def test_grouping_is_a_deterministic_partition_that_rotates():
    pool = set(range(1, 21))
    assert group_of(_weeks(1), pool, 7) == group_of(_weeks(1), pool, 7)
    # 每个人都恰好在一个小组里一次
    groups = {tuple(group_of(_weeks(1), pool, uid)) for uid in pool}
    assert sum(len(g) for g in groups) == len(pool)
    assert all(len(g) <= GROUP_SIZE for g in groups)
    # 组要按周洗牌，否则永远和同两个人比
    shuffled = {frozenset(group_of(w, pool, uid)) for w in (_weeks(1), _weeks(5)) for uid in pool}
    assert len({tuple(sorted(s)) for s in shuffled}) > 1


def test_board_orders_by_xp_then_passes_then_user_id():
    totals = {1: (60, 3), 2: (60, 5), 3: (90, 1), 4: (0, 0)}
    assert ranked_by_week([4, 2, 1, 3], totals) == [3, 2, 1, 4]


def test_active_members_counts_only_people_who_earned_xp():
    totals = {1: (60, 3), 2: (0, 0), 3: (-200, 0)}
    assert active_count([1, 2, 3, 4], totals) == 1  # 没流水的、只被冻结卡扣分的都不算练过
    assert active_count([2, 4], totals) == 0


# ---------- 端到端 ----------
def test_a_fresh_account_gets_no_tier_and_no_history(client):
    h = _member(client, "league_fresh")
    body = _league(client, h)
    assert body["tier"] == 0 and body["tiers"][0]["label"] == "青铜"
    assert body["my_xp"] == 0 and body["my_passes"] == 0
    assert body["group_size"] == len(body["members"])
    assert sum(1 for m in body["members"] if m["is_me"]) == 1
    me = next(m for m in body["members"] if m["is_me"])
    assert (me["xp"], me["tier"], me["rank"]) == (0, 0, body["my_rank"])
    # 榜上写了几个人，group_size 就是几；active_members 只数真挣到 XP 的
    assert body["active_members"] == sum(1 for m in body["members"] if m["xp"] > 0)
    assert body["history"] == [] and body["newly_settled"] == []
    assert 1 <= body["days_left"] <= 7
    # 没有历史就不该凭空造出结算行
    assert _standings(_uid("league_fresh")) == []
    assert client.get("/api/v1/league").status_code in (401, 403)


def test_two_accounts_in_a_group_see_the_same_group(client):
    """建池必须与观察者无关。

    早期版本用「本周有流水的人」建池再并入自己：零流水的 B 榜上有练过的 A，A 的榜上却
    没有 B，同组两个人报出两个 `group_size`。现在池子是花名册，互相看得到就必须是同一组。
    """
    a, b = _member(client, "league_sym_a"), _member(client, "league_sym_b")
    uid_a, uid_b = _uid("league_sym_a"), _uid("league_sym_b")
    _grant(uid_a, _this_monday(), "shadow_pass", 3, times=2)  # 只有 A 本周有流水

    board_a, board_b = _league(client, a), _league(client, b)
    ids_a = {m["user_id"] for m in board_a["members"]}
    ids_b = {m["user_id"] for m in board_b["members"]}
    assert (uid_b in ids_a) == (uid_a in ids_b), "同组两人互相看不到对方"
    if uid_b in ids_a:
        assert ids_a == ids_b
        assert board_a["group_size"] == board_b["group_size"] == len(ids_a)
        assert board_a["active_members"] == board_b["active_members"]
    # 自己的 XP 在自己的榜上永远是那个数；出现在别人榜上时也必须是同一个数
    assert next(m for m in board_a["members"] if m["user_id"] == uid_a)["xp"] == 6
    peer = next((m for m in board_b["members"] if m["user_id"] == uid_a), None)
    assert peer is None or peer["xp"] == 6
    for uid, body in ((uid_a, board_a), (uid_b, board_b)):
        ids = {m["user_id"] for m in body["members"]}
        assert uid in ids and body["group_size"] == len(ids)
        assert body["active_members"] == sum(1 for m in body["members"] if m["xp"] > 0)


def test_board_numbers_are_the_xp_ledger_itself(client, pool):
    h = _member(client, "league_ledger")
    uid = _uid("league_ledger")
    # 走真实写入路径：每句第一次过关才给 XP，重刷刷不出分
    for sid, lid in pool[:2]:
        _shadow(client, h, sid, lid, 88)
    for sid, lid in pool[:2]:
        _dictate(client, h, sid, lid)
    for sid, lid in pool[:1]:
        _shadow(client, h, sid, lid, 91)

    xp, passes = _ledger_totals(uid, _this_monday(), _this_monday() + timedelta(days=7))
    assert (xp, passes) == (2 * SHADOW_XP + 2 * DICTATION_XP, 2)
    body = _league(client, h)
    assert (body["my_xp"], body["my_passes"]) == (xp, passes)
    me = next(m for m in body["members"] if m["is_me"])
    assert (me["xp"], me["passes"]) == (xp, passes)
    # 本周还没过完，绝不能落结算行
    assert body["newly_settled"] == [] and body["history"] == []
    assert _standings(uid) == []


def test_a_finished_week_settles_once_and_promotes_on_the_xp_line(client):
    h = _member(client, "league_promote")
    uid = _uid("league_promote")
    last = _weeks(1)
    _grant(uid, last, "shadow_pass", 3, times=TIERS[0].promote_xp // 3)

    body = _league(client, h)
    assert len(body["newly_settled"]) == 1
    row = body["newly_settled"][0]
    assert row["week_start"] == str(last)
    assert row["xp"] == TIERS[0].promote_xp
    assert row["tier_start"] == 0 and row["tier_end"] == 1
    assert row["promoted"] is True and row["demoted"] is False
    assert body["tier"] == 1
    # 同一周不会被第二次结算，也不重复报新
    again = _league(client, h)
    assert again["newly_settled"] == [] and again["tier"] == 1
    assert len(again["history"]) == 1 == len(_standings(uid))


def test_an_absent_week_demotes_one_tier_then_sits_at_bronze(client):
    h = _member(client, "league_demote")
    uid = _uid("league_demote")
    _grant(uid, _weeks(2), "shadow_pass", 3, times=20)  # 60 XP → 白银

    body = _league(client, h)
    rows = {row["week_start"]: row for row in body["history"]}
    assert rows[str(_weeks(2))]["tier_end"] == 1
    absent = rows[str(_weeks(1))]
    assert absent["xp"] == 0 and absent["tier_start"] == 1 and absent["tier_end"] == 0
    assert absent["demoted"] is True and absent["change_note"] == "整周未练习，降一段"
    assert body["tier"] == 0
    assert [r["tier_end"] for r in body["history"]] == [1, 0]
    assert len(_standings(uid)) == 2


def test_a_two_person_week_ranks_but_earns_no_promotion(client):
    a, b = _member(client, "league_pair_a"), _member(client, "league_pair_b")
    uid_a, uid_b = _uid("league_pair_a"), _uid("league_pair_b")
    week = _weeks(5)
    _grant(uid_a, week, "shadow_pass", 3, times=6)  # 18 XP
    _grant(uid_b, week, "shadow_pass", 3, times=10)  # 30 XP：仍不到进阶线

    first_a = {r["week_start"]: r for r in _league(client, a)["history"]}[str(week)]
    first_b = {r["week_start"]: r for r in _league(client, b)["history"]}[str(week)]
    # 组是按花名册切的，这两个人是否同组不由本测试决定；两种情况下都不该升段：
    # 同组 → 本周只有 2 人有成绩，不足 3 人，第 1 名不算成绩；不同组 → 各自是独苗。
    assert (first_a["xp"], first_b["xp"]) == (18, 30)
    assert first_a["rank"] is not None and first_b["rank"] is not None
    assert first_a["promoted"] is first_b["promoted"] is False
    assert first_a["tier_end"] == 0 and first_b["tier_end"] == 0
    # 结算时用的组必须是花名册切出来的那一刀，不是"本周练过的人"
    db = SessionLocal()
    try:
        roster = {int(r[0]) for r in db.query(User.id).all()}
    finally:
        db.close()
    assert first_a["group_size"] == len(group_of(week, roster, uid_a))
    assert first_b["group_size"] == len(group_of(week, roster, uid_b))

    body_b = _league(client, b)
    assert [r["change_note"] for r in body_b["history"][1:]] == ["整周未练习，已在最低段"] * 4
    payload = client.get("/api/v1/export/data", headers=a).json()
    assert payload["counts"]["league_standings"] == 5
    assert all(r["user_id"] == uid_a for r in payload["league_standings"])
    assert [r["tier"] for r in payload["league_memberships"]] == [0]
    outsider = client.get("/api/v1/export/data", headers=_member(client, "league_outsider")).json()
    assert outsider["counts"]["league_standings"] == 0


def test_live_board_is_self_consistent_and_shows_only_the_group(client):
    h = _member(client, "league_live")
    _grant(_uid("league_live"), _this_monday(), "shadow_pass", 3, times=5)

    body = _league(client, h)
    assert body["my_xp"] == 15 and body["my_passes"] == 5
    assert [m["rank"] for m in body["members"]] == list(range(1, len(body["members"]) + 1))
    xps = [m["xp"] for m in body["members"]]
    assert xps == sorted(xps, reverse=True)
    mine = [m for m in body["members"] if m["is_me"]]
    assert len(mine) == 1 and mine[0]["rank"] == body["my_rank"]
    assert body["week_start"] == str(_this_monday())
    assert body["week_end"] == str(_this_monday() + timedelta(days=7))
    assert 1 <= body["days_left"] <= 7
    # 同组可见的范围就是榜上这几项，不夹带别的档案
    assert set(body["members"][0]) == {"user_id", "name", "xp", "passes", "tier", "rank", "is_me"}
    assert body["active_members"] == sum(1 for m in body["members"] if m["xp"] > 0)
    assert body["active_members"] >= 1
    assert body["tier"] == 0 and body["history"] == []
