def test_north_star_closed_loop_and_auto_fsrs(client, auth):
    # Ensure media exists using bootstrap user, then register an isolated user
    client.post("/api/v1/admin/scan-media", headers=auth)
    reg = client.post(
        "/api/v1/auth/register",
        json={"username": "ns_tester_01", "password": "password123", "display_name": "NS"},
    )
    assert reg.status_code == 201
    h = {"Authorization": f"Bearer {reg.json()['access_token']}"}

    # 1. Baseline north-star
    r = client.get("/api/v1/statistics/north-star", headers=h)
    assert r.status_code == 200
    data = r.json()
    assert data["weekly_target"] == 35
    assert data["six_month_target"] == 900
    assert data["weekly_mastered"] == 0
    assert data["guardrails"]["speaking_target_week"] == 12
    assert data["guardrails"]["vocab_target_week"] == 15

    sents = data["daily_mission"]["sentences"]
    assert len(sents) >= 1
    sid = sents[0]["id"]
    lid = data["daily_mission"]["lesson_id"]

    # 2. Record shadowing output -> increments weekly_output_only & speaking guardrail
    p = client.post(
        "/api/v1/progress/sentence",
        headers=h,
        json={"sentence_id": sid, "lesson_id": lid, "activity": "shadowing", "duration_sec": 12},
    )
    assert p.status_code == 204

    r2 = client.get("/api/v1/statistics/north-star", headers=h)
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["weekly_output_only"] == 1
    assert d2["guardrails"]["speaking_sentences_week"] == 1

    # 3. Create vocabulary with auto_review=True -> atomically creates ReviewItem
    v = client.post(
        "/api/v1/knowledge/vocabulary",
        headers=h,
        json={"word": "vlan", "meaning_zh": "虚拟局域网", "auto_review": True},
    )
    assert v.status_code == 201
    vdata = v.json()
    assert vdata["review"] is not None
    assert vdata["review"]["in_review"] is True

    r3 = client.get("/api/v1/statistics/north-star", headers=h)
    assert r3.json()["guardrails"]["vocab_week_count"] == 1
