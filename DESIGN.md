# 100LS English Learning System — 设计文档（Phase 1）

部署目标：your-server.example.com（Ubuntu 24.04，已运行 ctsf / wireless-nms / zabbix / influxdb 等系统，全部隔离不触碰）

## 1. 架构

```
浏览器 (HTTPS, 录音需安全上下文)
   │
   ▼
宿主 nginx :8443 ssl (复用 /etc/nginx/ssl/lab.crt, 独立 server block, 不改 ctsf.conf)
   │ proxy_pass 127.0.0.1:8300
   ▼
┌────────────────── Docker Compose (network: 100ls_net, 与现有容器隔离) ──────────────────┐
│ 100ls-frontend  nginx:alpine      bind 127.0.0.1:8300                                   │
│    ├─ /            静态 SPA (React+TS+Vite+Tailwind 构建产物)                            │
│    ├─ /api/        → proxy 100ls-backend:8000                                           │
│    └─ /media/      → alias 只读挂载的素材目录 (支持 Range, 视频直接由 nginx 流式服务)      │
│ 100ls-backend   python:3.12-slim + ffmpeg   bind 127.0.0.1:8301 (调试直连用)             │
│    └─ FastAPI /api/v1/*, 录音上传与回放, 媒体导入器, SRT 提取                              │
│ 100ls-db        postgres:16-alpine   仅 compose 内网, 不暴露宿主端口                      │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

**为什么这样选：**

| 决策 | 理由 | 风险/代价 |
|---|---|---|
| 独立 compose 网络 + 独立 PG 容器 | 宿主 PG(:5432) 有 zabbix/data_analysis/ctsf 生产库，绝不共用 | 多 ~100MB 内存 |
| nginx :8443 独立 server block | 不动正在服务聪聪学堂的 443；证书 SAN=IP:your-server.example.com 直接复用 | 用户需记端口 |
| 媒体由 frontend nginx 直接流式服务 | 视频 seek 需 HTTP Range，FastAPI FileResponse 不支持 Range；nginx 原生支持 | 媒体 URL 无鉴权（局域网单用户可接受，后续可加 auth_request） |
| 素材零复制引用 | DB 存 source_path，容器只读挂载 /opt/100ls/media-source | 素材已从 /tmp 复制一份到 /opt（防 tmpfiles 30d 清理），/tmp 原件不动 |
| SQLite→PG 兼容 | 直接用 SQLAlchemy 2.0 ORM，无 PG 专有类型，未来换库仅改 URL | — |

**端口使用：** 8443 (宿主 nginx ssl) / 8300 (frontend, 仅 127.0.0.1) / 8301 (backend, 仅 127.0.0.1)。均确认空闲。

**数据位置：**

| 数据 | 路径 |
|---|---|
| 原始素材（保护副本） | /opt/100ls/media-source/（/tmp/English-Learning 原件不动） |
| 数据库 | /opt/100ls/data/database/ (PG 容器 volume) |
| 用户录音 | /opt/100ls/data/recordings/{user_id}/{sentence_id}/{ts}.webm |
| 提取的 SRT / waveform / 缩略图 | /opt/100ls/data/processed/ |
| WebKit 安全 remux（MKV→MP4, -c copy） | /opt/100ls/data/processed/playback/{media_id}.mp4，经 /playback/ 提供 |
| 代码 | /opt/100ls/app/ |
| 备份 | /opt/100ls/backups/ |
| 日志 | docker compose logs + /opt/100ls/logs/ |

## 2. 代码目录结构

```
100ls/                        (本地开发目录, rsync 到服务器 /opt/100ls/app/)
├── DESIGN.md  README.md  .env.example  .gitignore
├── docker-compose.yml
├── backend/
│   ├── Dockerfile
│   ├── app/
│   │   ├── main.py           FastAPI 入口 + 路由注册 (/api/v1)
│   │   ├── config.py         pydantic-settings, 全部读 env
│   │   ├── db.py             SQLAlchemy engine/session
│   │   ├── models/           ORM (见 §3)
│   │   ├── schemas/          Pydantic
│   │   ├── api/              auth, levels, courses, lessons, sentences,
│   │   │                     progress, practice, recordings, review, statistics
│   │   ├── services/         importer.py(扫描+ffprobe+SRT提取), srt.py, stats.py
│   │   └── seed.py           初始化 levels/user/demo 数据
│   ├── alembic/              数据库 migration
│   └── tests/                pytest: API/DB/auth/录音上传/进度
├── frontend/
│   ├── Dockerfile            (node:22 build → nginx:alpine)
│   ├── nginx.conf            SPA fallback + /api 反代 + /media alias
│   └── src/
│       ├── pages/            Login, Dashboard, Path, Lesson, SentenceTraining,
│       │                     Shadowing, Review, Progress
│       ├── components/       Player, SubtitleOverlay, SentenceList, Recorder, ABEq对比
│       ├── api/  store/  hooks/
├── nginx/100ls.conf          (宿主 :8443 server block)
└── scripts/                  deploy.sh  backup.sh  scan-media.sh
```

## 3. 数据库 ER 与 Schema

```
users ─┬─ user_progress ──── lessons ── courses ── levels
       ├─ user_sentence_progress ─┐
       ├─ user_vocabulary ──── vocabulary
       ├─ user_phrase_progress ── phrases ── sentence_patterns
       ├─ practice_sessions ── recordings
       ├─ pronunciation_scores ── sentences / lessons / recordings
       ├─ xp_events  streak_events  achievement_badges (留存账本 + 成就)
       ├─ review_items (多态: sentence/vocabulary/phrase/pattern)
       └─ learning_statistics (按天聚合)

lessons ── media (video/audio, 相关媒体经 related_media_id 配对)
media ── segments (时间块) ── sentences (SRT cue 一句一条)
```

关键表字段（均含 id PK, created_at, updated_at；外键建索引）：

| 表 | 核心字段 |
|---|---|
| users | username UNIQUE, password_hash, display_name, role, daily_goal_minutes(默认20), streak_freeze_count(默认1) |
| levels | order UNIQUE, name, description |
| courses | level_id FK, title, description, order |
| lessons | course_id FK, title, order, UNIQUE(course_id, order) |
| media | lesson_id FK, kind(video/audio/subtitle), source_path(相对 MEDIA_SOURCE), mime, size, duration_ms, width, height, audio_codec, sample_rate, channels, subtitle_format, language, related_media_id FK(self) |
| segments | media_id FK, order, start_ms, end_ms, title |
| sentences | segment_id FK, lesson_id FK(冗余便于查询), order, start_ms, end_ms, text_en, text_zh NULL, source(srt_import/manual/edited), UNIQUE(segment_id, order) |
| vocabulary | word UNIQUE, phonetic, meaning_zh, example, lesson_id FK NULL |
| phrases / sentence_patterns | text UNIQUE, meaning_zh, example / pattern, examples JSONB |
| user_progress | user_id+lesson_id UNIQUE, state(new/learning/completed), last_position_ms, completed_at |
| user_sentence_progress | user_id+sentence_id UNIQUE, listen_count, repeat_count, shadow_count, dictation_score, shadow_score(跟读历史最高), passed_at(首次过关时间), mastery(0-5), last_practiced_at |
| user_vocabulary / user_phrase_progress | user_id+item UNIQUE, mastery, review_count |
| practice_sessions | user_id, activity(listening/shadowing/dictation/repeat/review), lesson_id, sentence_id NULL, duration_ms, score NULL, created_at(idx) |
| recordings | user_id, sentence_id, file_path, duration_ms, mime, activity |
| review_items | user_id, item_type, item_id, state(new/learning/familiar/mastered), review_count, mastery_score(=稳定度/30 天封顶), next_review_at(idx), UNIQUE(user_id,item_type,item_id)；FSRS 列 stability/difficulty/fsrs_state/fsrs_step/last_reviewed_at/last_grade/lapses（stability 为空=还没调度过，从 Learning 起步） |
| learning_statistics | user_id+date UNIQUE, seconds_listening/speaking/shadowing, sentences_studied, reviews_done, recordings_count |
| pronunciation_scores | 每次跟读评分一行：user_id, sentence_id, lesson_id NULL, recording_id NULL, total(0-100), coverage/timing/pause/pron, rate_ratio, ref_duration_ms, user_duration_ms, issues_json, engine(offline_dtw), passed(idx), created_at(idx) |
| xp_events | 只追加的 XP 账本：user_id, source(shadow_pass/dictation/review_clear/freeze_redeem/manual_grant), amount(可为负), ref_type/ref_id, created_at(idx)；余额 = SUM(amount) |
| streak_events | user_id, kind(freeze_used/freeze_earned), for_day NULL, amount, note, UNIQUE(user_id,kind,for_day) ← 该唯一约束是「同一天只烧一张卡」的幂等保证 |
| achievement_badges | user_id, key, metric_value, earned_at, UNIQUE(user_id,key) ← 只在达成那一刻写一行，徽章是历史事实，指标后面回落也不收回 |
| league_memberships | user_id UNIQUE, tier(当前段位指针), settled_through(已结算到哪一周) ← 一人一行、只存「现在第几段 + 结算到哪儿」，重复 GET 靠这个指针跳过已定周的账 |
| league_standings | user_id+week_start UNIQUE(idx), xp, passes, rank, group_size, tier_start, tier_end, promoted, demoted, change_note, created_at ← 一个自然周的结算结果=历史事实，写一次不再改；当前周榜单不落库、每次现算 |

联赛常量（`app/services/league.py`）：`GROUP_SIZE=8` 人一组，`TIERS` 青铜 60 / 白银 150 / 黄金 280 / 铂金 420 / 钻石（无进阶线），
`MIN_RANK_PROMOTION_GROUP=3`（拿第 1 想升段，本组至少要 3 人**本周挣到正 XP**），`SETTLE_LOOKBACK_WEEKS=8`（补结算窗口），
`HISTORY_WEEKS=8`（展示周数）。周 XP 与过关数一律从 `xp_events` 现算（含 `freeze_redeem` 的负数；过关数只认 `source='shadow_pass'`），
分桶在 Python 里按周一（UTC）做而不用 SQL `date_trunc` —— 否则 SQLite 测试库和 PG 生产库的口径会不一致。
**建池看花名册（全体 `users.id`）而不是本周有流水的人**：按流水建池会让同组两个人各自算出自己的组，互相看不到对方（2026-10-05 生产实测复现过）。

留存机制常量（`app/services/gamify.py`）：过关线 `pass_threshold=70`；XP 为每句**首次**过关 +3、每句听写 +4、
三任务完成奖励 30/20/20；任务进度按 `count(distinct sentence_id)` 计，刷同一句填不满任务；
冻结卡 200 XP 兑换 1 张、上限 2 张；漏学 1 天自动烧 1 张保住连胜，漏 2 天以上连胜归零。
单一写入者是 `record_shadow_attempt()`：一次请求内落 pronunciation_scores +
user_sentence_progress（计数/最高分/passed_at）+ 首次过关自动入 review_items + practice_sessions + 当日统计 + XP 入账。

复习引擎间隔（Phase 5 实装，字段现已预留）：new → 1d → 3d → 7d → 14d → 30d → mastered。

## 4. API（/api/v1，全部 JWT 除 auth/login 与 auth/register；content router 无二级前缀，health 在 `/api/health`）

```
POST /auth/login                     → {token}
POST /auth/register                  {username, password, display_name?} → 201 直接返回 Token（注册即登录，重名 409）
GET  /levels                         → 100LS 学习路径 + 各 level 进度（course 带 sentence_count/passed_count + cover_lesson_id + duration_ms：每课只取它最长的一条媒体相加，音画配对不翻倍）
GET  /courses?level_id=  /courses/{id}
GET  /lessons/{id}                   → 课程页聚合: media(video+audio) + segments + sentences + 我的进度
GET  /lessons/{id}/cover?pos_ms=     → 封面帧 JPEG（ffmpeg 抽帧缓存到 /data/processed/lessoncover/；pos_ms 优先，缺省取片长 1/4 并夹到最后 1 秒；无视频/失败 404）
GET  /sentences/{id}  PATCH /sentences/{id}   (纠错编辑, Phase 3 UI)
POST /progress/lesson                {lesson_id, state, position_ms}
POST /progress/sentence              {sentence_id, activity, score?} → 更新 user_sentence_progress + practice_sessions + 当日统计
POST /progress/shadowing-score       {sentence_id, lesson_id?, recording_id?, total, coverage, timing, pause, pron, rate_ratio, ref/user_duration_ms, issues[]} → 201 落评分并结算过关/XP/复习入队
POST /progress/skip                  {sentence_id, lesson_id?} → 204 记「学过未过关」（未知句 404，重复不重复计数）
GET  /progress/shadowing-scores?sentence_ids=  某几句的历史评分
GET  /gamify/today                   → 三任务进度 + xp_today/xp_total + 连胜/冻结卡状态(streak_freeze_count, streak_protected_day, streak_at_risk) + pass_threshold/freeze_max/freeze_cost_xp
POST /gamify/freeze/redeem           200 XP 兑换 1 张冻结卡（上限 2 → 409「已达上限」；余额不足 → 409「XP 不足，还需 N XP」）
GET  /badges                         徽章墙：按 `BADGE_RULES` 重算并落库新达成的徽章 → 分组 + earned_count/total_count + 本次 newly_unlocked
GET  /league                         周联赛：进来一次先补结算「已过期且还没定榜」的周（`settled_through` 指针 + `UNIQUE(user_id,week_start)` 幂等，最多回补 8 周），再返回榜单 → tiers/tier/min_rank_group + 本周 days_left + group_size/active_members/my_rank/my_xp/my_passes + members(整组，含本周没练的人) + history(最多 8 周) + newly_settled(只回一次)
GET  /sentences/{id}/reference       该句原音 16k mono WAV（EBU R128 归一到 -16 LUFS），供浏览器内离线评分
POST /recordings  (multipart)        {sentence_id, activity, blob} → 存文件+元数据
GET  /recordings/{id}/stream         回放用户录音
GET  /recordings?sentence_id=        某句历史录音
GET  /review/queue                   今日到期复习项
POST /review/{item}/done             {quality} → 推进间隔
POST /review/add  /review/remove     纳入/移出生词·短语·句型·句子复习
GET  /knowledge/vocabulary|phrases|patterns   列表(q/limit/offset, 按 owner 过滤, 合并复习态)
POST/PATCH/DELETE /knowledge/...     三类知识 CRUD（owner 隔离, 重复 409）
GET  /knowledge/counts               三类总数（Tab 角标）
GET  /statistics/summary             Dashboard/Progress 页数据（含每日目标与完成度，以及续学落点 current_lesson_id/resume_position_ms/resume_sentence_num/resume_sentence_total）
PATCH /statistics/goal               {daily_goal_minutes} 设置每日目标
GET  /statistics/daily?days=30       成长曲线
GET  /statistics/abilities           四维能力（发音/流利度/词汇/坚持）+ 弱项 Top3 + 本周进步最快；窗口无数据→score:null
GET  /statistics/dictation-by-lesson 按课时的听写正确率（一句取历史最好一次）
GET  /export/vocabulary?format=csv|anki  生词本导出：CSV 带 BOM 给 Excel；`anki` 是裸 UTF-8 TSV，行首 `#separator/#html/#deck/#columns:` 元数据（Anki 2.1.55+）
GET  /export/data                    当前用户全量学习数据 JSON（15 张表 + 账号设置 + counts，录音只给元数据）
POST /admin/scan-media               触发导入器 (扫描 MEDIA_SOURCE)
```

## 5. 媒体导入流（Media Importer）

```
/opt/100ls/media-source (只读挂载)
  → 递归扫描 video/audio/subtitle/script 文件 (mkv/mp4/webm/mp3/m4a/opus + .srt/.vtt + .json)
  → 路径解析归级: Level NN/<Course>/<Lesson>.<ext>（顶层 Level NN 或纯数字目录决定归级），
    无 Level 前缀则落 DEFAULT_LEVEL=9；「当幸福来敲门」按 partNN 归同一 lesson（特例保留）；
    文件名里的 SxxEyy 成为课时标题（S01E02）并按 season*100+episode 排序，一集一课
  → ffprobe 提取 duration/resolution/codec/sample_rate/channels/size
  → 有内嵌字幕轨? ffmpeg -map 0:s:0 提取 SRT → data/processed/{media_id}.srt
  → 句子来源优先级: <stem>.json 人工剧本 > 视频内嵌 subrip > 同名 sidecar .srt/.vtt；
    一个 lesson 只落一套句子（已有 Sentence 则跳过，避免视频+音频双写）
  → 双语 sidecar 按行拆 text_en / text_zh（CJK 判定用 \u3400-\u4dbf\u4e00-\u9fff + 全角标点）
  → script.json: [{text,start,end,text_zh?}] 或 {"sentences":[...]}，秒/ms 都吃；
    目录级 script.json 仅在该目录只有一个媒体文件时生效，否则会错贴给音频
  → 每 SEGMENT_SECONDS(默认120s) 一个 segment; cue → sentences(start_ms,end_ms,text_en,text_zh)
  → MKV 无损 remux → data/processed/playback/{media_id}.mp4 供 WebKit 播放
  → 幂等: media 以 (source_path,size) 判重; course/lesson order 冲突时自动补排唯一值
原始文件全程只读, 不做任何破坏性转码。
```

扫描入口: `POST /api/v1/admin/scan-media`（同步，返回 summary）与
`/scan-media/async` + `GET /api/v1/admin/scan-status`（大素材集 remux 耗时长，避免 nginx 超时）。

已知素材事实（Phase 0 实测）：6×~20min part；subbed.mkv 1080p/AC3 5.1/内嵌英文 ASR SRT；mp3 与 mkv 时长一一对应；根目录 720p mkv 双 AAC 音轨无语言标签（疑似国配+英音，MVP 不用，标记 kind=video 备用）。SRT 为 ASR 产物有错句、无中文 → 现有 1350 句 text_zh 全空，导入器已支持中文（双语 srt 或 script.json 的 text_zh），补翻需重放素材。

硬字幕（烧录字幕、无字幕轨）素材由 `scripts/hardsub_ocr.py` + `scripts/ocr_vision.swift` 在开发机离线
产出 `<stem>.json`，导入器不感知 OCR 这件事：它看到的仍是一份人工剧本。切分靠「逐帧识别 → 按文本聚类」
而非像素差分，识别质量靠多缩放投票 + 语言分开跑 + 中文按置信度双峰取 0.5 门槛 + 英文按框上边界剔除画面
招牌字。约 6min/集，全程不联网。

## 6. 前端页面与学习流

| 页面 | 内容 |
|---|---|
| Dashboard | 今日学习(Listening/Speaking/Shadowing/Vocabulary/Review 分钟数)、总进度条、当前 Level/Lesson、连续天数 + 冻结卡、**今日三任务卡（进度/奖励 XP/完成态）**、XP 余额与兑换冻结卡按钮、**今日时长目标环（120px，环心写「还差 N 分钟」/「✓ 达成」，跟读任务还差几句也一并写进环心）**、听/说/跟读三分条各自是 `<a href="/progress?metric=xxx">` 直达成长页筛选态、继续学习卡带封面帧与「续学第 N 句 / 共 M 句」并跳回 `?t=秒`（升级计划 5.2） |
| Path | Level 1-10 垂直 roadmap，展开显示 course/lesson 与完成度（进度按**过关句数**，回退到课时）。5.2 起一屏能回答「这课值不值得练、我打到哪了」：Level 节点与课程行都挂 `CoverThumb`（`/lessons/{id}/cover` 抽帧，走带 JWT 的 blob；抽不到的课留虚线「无画面」占位，不塞假图），课程行写「N 课 · 时长」+「过关 x/y 句」，整级过关把节点数字换成 `✓`（带 `aria-label`），Stars 只在有过关时出现且 `<span class="sr-only">` 给文字说明；顶部「我的 100 天计划」条是 `role="progressbar"`（`aria-valuenow` = 真实打卡天数，文案「第 N / 100 天 · 过关 M 句 · 还差 K 天满 100 天」，**不替用户编计划起点**）。窄屏靠 `min-w-0` + `truncate` 收长标题，缩略图 `shrink-0` 定宽不被文字挤扁 |
| Lesson | 视频播放器 + 英文字幕浮层(可切中文/关，**盲听**时整条换成提示 chip) + 右侧句子列表(点击跳句，每行 `StatusDot`：绿=过关/琥珀=学过未过关/灰=未学；盲听时文本用点位遮罩) + 控制(上一句/下一句/0.5-1.25x/**精听四模式 连续·单句·A-B·逐句**/**停 0.5·1·2s**/**盲听开关**) + 学习进度。**句表虚拟滚动（5.2）**：行高 `rowH` 是按「上下 margin + 序号 + 英文行 + 精听按钮 40/48px + 中文行(可选)」加出来的**算出来的定值**（代码注释写明：靠量测会把当前句推出视口，因为 index×rowH 必须与真实布局一致），只渲染视口内前后各 6 行（`OVERSCAN=6`），上下用 `padTop/padBottom` 占位 div 把总高补回 `句数×rowH + 容器 pb-6`，所以 228 句的课不再一次挂 228 个节点、滚动条长度也不失真；容器暴露 `data-rowh/first/last` 给线上验算脚本读。当前句变化时自动把它滚回容器垂直中心，用户手动滚动后的 500ms 内不打断（`selfScrollUntilRef`）、3s 后自动恢复跟随；`减少动效` 打开时用 `behavior:"auto"` 而不是 smooth。视口高度用 `ResizeObserver` 拿（三档断点下句表分别是常驻列/右滑抽屉/底部面板，写死高度会算错窗口） |
| 精听控制（升级计划 3.3） | 四种模式互斥（单个 `IntensiveMode` 状态，再点当前项回「连续」）：**单句循环**在 cue 边界回跳；**A-B 复读**一次点击落一个点（无区段→A，有 A 无 B→B 并把播放头拉回 A，已完整→重起 A），区段按 `lessonId` 存放，换课即失效；**逐句自动**句尾 park（每句只 park 一次，靠 `autoParkedRef` 记句子 id，休息 gap 秒后自动跳下一句）；**盲听**只遮应用侧字幕与句表。时序判定收在纯函数 `utils/intensive.ts::intensiveAction`（17 条判定表可离线跑），模式/休息时长/盲听/A-B 落 localStorage（`usePersistentState`），刷新不丢。**硬字幕素材遮不住**：文字烧在画面里，应用侧无从隐藏 |
| Sentence Training | 单句: Play/Repeat/Slow/循环/录音跟读/AB 对比(原音↔我的录音)/Add to Review |
| Shadowing | 音频或视频影子跟读: 原音自动播 → delay(0.5/1/1.5/2/3s 自定义)后开始录音 → 停止 → 双轨回放 → 再练; 记 practice_sessions。**5.2 两处改动**：① 段落文本不再拼成一整块「文本墙」，改成每句一行的 `[data-line]` 列表（`max-h-44 overflow-y-auto`），原音走到哪句就把哪句带回中间并高亮（`bg-glow/15 + text-ink-hi`，中文行降为句下小字），跟丢了至少知道「现在该念第几句」；② 录音期间挂 `LiveWaveform`（音频/视频两种模式都在），不再用纯 CSS 的 `.wave-bar` 假动画糊弄「在录了」 |
| 跟读训练（PacedTrainer） | 听原音(0.6/0.8/1x) → 停顿倒计时 → 录音 → 浏览器内离线评分 → 问题逐词高亮；**过关制**：未达 `pass_threshold` 只能「再听原音/0.6x 慢速练/跳过此句」，过关才出「下一句」；页头「本课过关 x/y 句 · ≥N 分过关」+ 可点句号地图；每 10 句过关弹星级庆祝；评分与录音一并 POST 落库。录音阶段同样挂 `LiveWaveform` |
| 实时电平波形（升级计划 5.2 跟读页③） | `components/LiveWaveform.tsx` 复用 `Waveform` 的绘制（同一套柱子、同一套配色），差别是 `levels` 数组由 `useRecorder` 的 AnalyserNode peak（0..1，RAF 逐帧）喂：`utils/liveLevels.ts::pushLevel` 每 **80ms** 把当前电平推到队尾、超过 `bars` 就挤掉最左一帧（定长、右＝最新，越界先 clamp 到 0..1）。为什么不逐帧写 state：60fps 的 setState 会把整页拖成渲染瓶颈，80ms 一帧足够看出「有没有在动」。柱子高度下限 4%（0.04）是**故意的**：静音时是一条平线，配文案「波形一直是平的就说明没拾到声音」，用户能一眼区分「在录但没进声」和「根本没录」。**假动画判据**：线上验算脚本 `scripts/live-recording-check.mjs` 连一个带 `--use-fake-device-for-media-stream` 的 headless Chrome（9334），数柱子（48 根）、验两帧签名不同、并断言页面里 `.wave-bar` 个数为 0。注：Chrome 假麦克风是「嘟—停—嘟」的周期信号不是连续人声，取样要轮询到某一帧顶起来（`waitForSignal`），一次性快照会把「有信号」误读成平线 |
| Dictation | 逐句听写: 原音/0.75x/0.5x + 可选中文提示 → 默写 → 浏览器内离线逐词批改（LCS 对齐 + 单字母增删改算「小错」，重音/撇号不敏感）→ 得分 + 写对/小错/错词/漏写/多写 + 逐词着色；标点与大小写只进 hints 不扣分；错词一键入生词本（离线词典补释义，上限 15）；`score<1.0` 自动以 `strict` 评级进复习队列。记 dictation 活动与历史最高分。**5.2 已听遍数点阵**：`LISTEN_DOTS=5` 颗圆点随重听次数从左亮到右（`bg-mint` / `bg-white/10`），外层 `role="img" + aria-label="已听 N 遍"`，点阵旁边始终保留「已听 N 遍」的等宽数字 —— 第 6 遍以后点阵封顶不再变、数字继续加，所以「听了很多遍」不会被 5 颗点吃掉了。配色之外还有文字，色弱用户也能读 |
| 通勤连播（升级计划 3.4） | 纯音频连播页：选课程 → 多选课时 → 取句范围（没学过的 / 没过关的 / 整课重听）→ 与 FSRS 到期复习句按「每 3 条新课插 1 条复习」混排，按目标时长（15/30/45/60 分）截断。句子时长取时间轴，复习句用全队列均值估。进度（整条队列 + 当前下标）落 `localStorage.ls100.commute.queue`，刷新/重开页能接着放；播完一句上报 `listening` 时长。取音先查离线库、没有再走在线，chip 明写「离线音频 / 在线取音」；断网时只有已下载的课能播。混排/截断在纯函数 `utils/commuteQueue.ts`（22 条判定离线跑通：去重优先级、`reviewEvery` 边界、畸形时间轴、`targetMs` 截断、`formatMinutes` 取整） |
| 离线与 PWA（升级计划 3.4） | 手写 Service Worker（零新依赖）+ `manifest.webmanifest`（含 通勤/复习 两个 shortcut）。三层缓存：应用外壳（`/`、manifest、图标 + 构建时从 `dist/index.html` 注入的带哈希入口资源 `scripts/inject-precache.mjs`）、课时元数据（`/api/v1` GET 按 `Authorization` 哈希分桶、只收 JSON、上限 150 条）、课时原音（页面自己写 `ls100-data-audio`，不进 SW）。**`/sentences/{id}/reference` 与 `/recordings/` 是二进制，SW 一律不拦不缓存**，靠离线库；认证接口与 auth 端点不兜底以免缓存串号。换 schema 时 `activate()` 只清 `MANAGED_CACHES` 名单内的前缀，用户下载的课时原音绝不会被版本升级扫掉。导航断网回落缓存的 `index.html`；进度上报有 localStorage outbox 补投。课时页「离线本课」= 3 并发拉全课句子原音（不进播放器缓存），半途取消或失败则整课回滚不留孤儿音频，账本 `localStorage.ls100.offline.lessons` 记 keys/bytes，Dashboard 汇总「N 课 · M 句 · X MB」并提示装到手机 |
| 成绩卡片（升级计划 4.3） | 纯前端 canvas 出图，零新依赖零上传。**布局与绘制都不在组件里**：`utils/shareCard.ts` 负责 spec→绘制项（`Measure` 注入，能脱离浏览器离线跑），`utils/shareCardPaint.ts` 只照 items 画（能被假 ctx 跑），`components/ShareCard.tsx` 只管弹窗与存/分享。三个入口：成长页「定级/阶段报告卡」（`growthCard`：四维条 + 亮点句=本周进步最大 + 天数/时长/XP/课程/生词/徽章）、跟读结算「分享这一句」（`shadowCard`：大分数 + 星级 + 四项子分条 + 本句原文）、每 10 句星级结算「分享本组」（同一 builder 走 group 分支，不编单句亮点）。**卡片上的数字全部是接口字段原值**（`/statistics/summary`、`/statistics/abilities`、`/badges`），只有一处派生：四维均分，且**少于 3 个维度有数据就不给这个大数**（线上真实数据只有「坚持 20」，当门面会被读成成绩）。防截断靠三条硬规则：单行字段一律 `ellipsize`；亮点句贪心换行 `wrapText` 行数上限 3（超长词先逐字符拆，保证「行数」是硬上限而不是尽力而为）；被截断的末行必带 `…`（`truncateLine`），放不下就整体按 1→0.72 缩，仍放不下再从尾部丢统计格/能力条并在弹窗写明丢了什么。固定 2 倍图导出（`canvas.width = 1080*2`），`toBlob("image/png")` 后 `<a download>`；`navigator.canShare({files})` 可用时多一个「分享给朋友」按钮，不可用就只留保存 |
| 周联赛（升级计划 4.1） | 导航「🏆 联赛」→ `/league`。头部：当前段位卡（大图标 + 第 N 名 · 本组 x 人 · 本周 y 人在练，人不够 3 时补一句「拿第 1 也不升段」）+ 本周进度条（离下一段的差额直接写成「还差 N XP」）+ 剩余天数；「刷新并结算」按钮重跑 GET，`newly_settled` 有升降级时顶部出一条结算横幅。**升段两条路都摆在段位阶梯上**：XP 线 + 名次线，并写明「本周不足 3 人在练时只有 XP 线算数」。榜单「只同组可见 · 没练过的同伴也占一行」（冷启动 2 个账号也照实显示对方 0 XP，不伪装成「本周没有对手」）。下面是 8 周结算历史（名次/组规模/升降段）。判定全在纯函数 `utils/league.ts`（`tierAt`/`weekProgress`/`xpGap`/`promotionLines`，41 条断言可离线跑，含「组大但没人练」这一态），配色收在 `TIER_STYLE` |
| Login | 登录 / 开放注册双 Tab（用户名与密码长度前端校验 + 后端 409/422 透传），注册即登录 |
| Review | 今日队列（**FSRS** 到期）: 句子(听音选句/跟读)、词汇、短语；手动四档 again/hard/good/easy 直接喂给调度器 |
| Knowledge 生词本 | 三类 Tab（单词/短语/句型）+ 搜索 + 划词快捷加入 + 一键纳入复习；页头「⬇ 导出」菜单三项：生词本 CSV（Excel 双击不乱码）、Anki 导入 TSV（自带 `#columns:` 字段名）、全部学习数据 JSON。下载走 `downloadAuthedFile()`（`<a href>` 不带 Authorization，只能 fetch 成 blob 再点），文件名取自 `Content-Disposition` |
| Progress | 学习天数/时长/完成课程/听力/跟读/Shadowing/词汇量/句型量 + 30 天曲线 + **跟读过关卡（过关 N / 学过 M）** + **XP 卡（余额 / 今日 +N / 任务 x-3）** + 冻结卡张数 + **四维能力仪表盘（发音/流利度/词汇/坚持 四轴 + 弱项 Top3 + 本周进步最快；窗口无数据点显示「暂无数据 + 去练链接」，不显示 0 分；页面标注「数据全部来自本机离线评分」）** + **按课时听写正确率条形** + 「⤴ 生成成绩卡」弹窗。**5.2 图表三件事**（`Progress.tsx`）：① 每根柱子把数值写成字 —— 一份 `tipLines` 数组同时喂 native `title`（用 ` · ` 连，键盘/触屏兜底）和悬停浮层（同一份内容用 `\n` 分行，不再两边各写一套），内容是「日期 + 三条明细 + 合计 + 学过 N 句 + 录音 M 条」；② `role="group" aria-label="按维度筛选图表"` 的三个 toggle：点一次只看一条色带（柱内只渲染一个 div，目标虚线随之隐藏，避免单条上再叠及格线）并把选择同步进 URL `?metric=`，从今日页那条分条点进来直接就是筛好态，再点同一个恢复三条堆叠并清空 query；未筛选时三个按钮都是 `aria-pressed=false`（三条都在＝没按下）；③ 周对比写在图表上方，本周/上周各自按 7 天窗口聚合，文案「本周 N 分钟 · 上周 M 分钟（±x%）· 本周练了 a 天 / 上周 b 天」，全 0 时不输出 `NaN%` |

播放器实现要点：`<video>` 单元素 + **120ms 轮询 `currentTime`**（`timeupdate` 粒度约 250ms，靠它做不到句尾 park 和 A-B 边界），一次轮询里依次做字幕高亮、精听判定（`intensiveAction` 纯函数）、逐句听进度上报、节流课时进度（10s）；不切媒体元素。边界都留余量（轮询间隔 + seek 不保证落在毫秒上）：句尾 60ms / A-B 尾 40ms / 句首回跳容忍 400ms。音频跟读用同 video 元素的 audio 或独立 `<audio>` 播 mp3。录音 MediaRecorder(webm/opus) → POST multipart。AB 对比顺序播放原音段(audio element + currentTime 窗)与录音 blob URL。

UI 风格：深色沉浸式学习界面（参考任务书 §26），非后台管理风。

## 7. 100LS 学习体系映射

Level 01-10 按任务书 §8 seed（基础声音→自然英语）。当前素材=真实电影 → **Level 09 真实影视**。Level 01-08 先建空框架，后续放新课程素材时由 importer 按目录约定 `media-source/Level NN/<Course>/<Lesson>` 自动归级（现有电影目录作为特例规则处理）。

跟读素材清单（muse 生成，2026-09-29）的三档与本系统 Level 的对应，以及清单「四阶段练法」的落点：

| 清单档位 | 代表素材 | 归级 | 系统落点 |
|---|---|---|---|
| 初级 STARTER A1–A2 | Zootopia / Toy Story / Coco / Finding Nemo / Monsters, Inc.；Extra English、Friends（两人对话）、Modern Family | `Level 02`–`Level 04`（基础日常表达→日常对话） | Lesson 播放器（字幕开）→ SentenceTraining 逐句 → Dictation 听写 |
| 中级 INTERMEDIATE B1–B2 | Forrest Gump / Flipped / Notting Hill / Love Actually / Devil Wears Prada / Charlie and the Chocolate Factory；TBBT、Desperate Housewives | `Level 05`–`Level 08`（真实生活→复杂日常） | 字幕关闭的 SentenceTraining + Shadowing 跟读训练（0.6/0.8/1x）+ 离线发音评分 |
| 高级 ADVANCED C1+ | The Social Network / Wolf of Wall Street / The Godfather；The Newsroom、House of Cards、Better Call Saul | `Level 09`–`Level 10`（真实影视 / 接近自然英语） | Shadowing 同步跟读（delay 自定 + 双轨回放 + 录音回听），全片无字幕 |

清单的四阶段与升级判据在系统里的映射：① 看字幕逐句跟 = Lesson/SentenceTraining 字幕开；② 看字幕同步跟 = Shadowing 同步模式；③ 无字幕逐句跟 = SentenceTraining 字幕关 + Dictation 验证「听清」；④ 无字幕同步跟 + 录音回听 = Shadowing 同步模式 + Recordings 回放。升级判据里「无字幕听懂 85%+」由 Dictation 逐句得分对齐（best 分记入 `UserSentenceProgress.dictation_score`），「同步跟上 3 遍」对应 `shadow_count`，「复述/模仿语气重音」目前只有 Shadowing 的离线评分部分覆盖，复述仍无落点。

清单提到的外部工具 DashPlayer / Sentence Looper（YouTube 侧）仅作参考，本系统的逐句导航/循环/自动停顿已在 Lesson 播放器内实现，不引入第三方依赖。

## 8. 安全 / 备份 / 日志

- `.env`（DB_PASSWORD、SECRET_KEY、MEDIA_SOURCE）不进 git，`.env.example` 提供模板；源码与仓库零硬编码凭据
- `scripts/backup.sh`: docker exec pg_dump + 打包 .env/processed/recordings 元数据 → /opt/100ls/backups/{date}/，保留最近 7 份
- `scripts/restore.sh <备份目录>`: 恢复前自动快照当前库到 `pre-restore-*`，再 `DROP DATABASE … WITH (FORCE)` + `CREATE` 灌入备份；完成后重启 backend
- `scripts/100ls-backup.cron` → `/etc/cron.d/100ls-backup`: 每日 03:30 自动备份，命名隔离不影响其它服务，日志写 /opt/100ls/logs/backup.log
- 日志: 容器 json-file 轮转（max-size 10m × max-file 3）；uvicorn/nginx 标准输出 → `docker compose logs`；应用日志落 /opt/100ls/logs/
- 录音上传限制 50MB（nginx client_max_body_size 同步 8443 与 frontend 两层）

## 9. Phase 边界与现状

- **Phase 2 MVP（已完成）**：登录、Dashboard、Path、Lesson 播放页、Sentence Training(录音+AB 对比)、Audio/Video Shadowing、进度记录、导入器、compose 部署、8443 HTTPS
- **Phase 3（已完成）**：知识系统（单词/短语/句型 CRUD + owner 隔离 + 复习态合并 + 划词快捷加入）、复习引擎深化（多态条目 + remove）、生词本页与导航
- **Phase 4（已完成）**：录音真实波形（Web Audio 解码 → 峰值条 → 点击跳转），集成单句精听与影子跟读；Shadowing 本句段历史录音列表与回放
- **Phase 5（已完成）**：每日目标（User.daily_goal_minutes，Dashboard 目标环 + 内联设置，Progress 目标线/完成度卡）；成长曲线/连续天数/掌握度（已具备）
- **Phase 6（已完成）**：备份 cron + restore.sh + 容器日志轮转 + 文档
- **Phase 7（已完成）**：多课程素材导入管线（Level 目录归级 / 双语 sidecar / script.json / 异步扫描）、听写模式（离线逐词比对 + 统计）、开放注册（前端双 Tab + 每用户隔离）
- **Phase 8（已完成）**：硬字幕 OCR 工具链（macOS Vision 逐帧识别 + 按识别文本聚类切分 + 中英分行/多尺度投票 + 批次超时看门狗）、`SxxEyy` 剧集命名导入、新课程《开心汉堡店》S01（Level 07，13 课 / 6594 句，英文 100%、中文 85.4%）
- **Phase 9（已完成，2026-10-04）**：P0 留存四件套 —— 跟读评分落库（`pronunciation_scores`，LAN-only 浏览器评分结果持久化）、跟读过关制（≥70 分才算过关，课时/课程/路径按过关句数计进度，可跳过）、Streak 冻结卡（漏学 1 天自动保连胜 + XP 兑换）、每日三任务 + XP 账本（`xp_events`）。迁移 `d7f1a2c3b4e5`；后端 40 测试（新增 `tests/test_gamification.py` 11 个）
- **Phase 10（已完成，2026-10-04/05）**：升级计划 P1 批次，全程 LAN-only —— FSRS 复习调度(2.3，`fsrs==6.3.2`，迁移 `c2f8a5471b09`，head)、听写自动批改深化(2.4，逐词小错档 + hints + 错词入生词本 + 严一档进队列)、四维能力仪表盘(2.6，`GET /statistics/abilities`，无数据显示「暂无数据」)、精听控制(3.3，单句循环/A-B 复读/逐句自动/盲听 + localStorage 持久化，判定收在纯函数 `utils/intensive.ts`)。**「弱点音素 Top3」在 LAN-only 下做不到**：离线评分器只有片段级问题类型与时间区间，没有音素/IPA 数据，已按「近期弱项 Top3（按问题类型）」实现。后端 77 测试全过
- **Phase 11（已完成，2026-10-05）**：升级计划 3.4 PWA 离线与通勤连播，零新增依赖 —— 手写 Service Worker（外壳预缓存 + `/api/v1` GET 按用户分桶只读兜底 + 导航回落 `index.html`，二进制端点不拦）、构建后注入带哈希入口资源预缓存（`scripts/inject-precache.mjs`）、课时级原音离线库（`ls100-data-audio` + localStorage 账本，整课原子下载/回滚）、进度上报 localStorage outbox、`manifest.webmanifest` + Dashboard 安装卡与更新提示、通勤连播页（复习句与新课句混排 + 目标时长截断 + 队列持久化）。nginx 对 `sw.js`/`manifest` 设 `no-cache` 保证发版即生效。**验证**：`commuteQueue` 22 条判定离线跑通、`tsc && vite build` 干净、本地 `vite preview` + 杀服务端做真离线复验（新访问过的深链仍能起壳、样式与已缓存资源齐全）、生产 8443/18300 部署后回归（三容器 restarts=0，宿主 80/3000 未受影响）。过程中修掉两个真问题：预缓存条目是 no-cors 形态、`caches.match(Request)` 匹配不到（改按 URL 二次查找）；`activate()` 曾按 `ls100-` 前缀清缓存，会连带删掉用户下载的课时原音（改成 `MANAGED_CACHES` 白名单）
- **Phase 12（已完成，2026-10-05）**：升级计划 Phase 4 增长批次里**不依赖内容与他人**的那件 —— 4.4 数据导出（`app/api/export.py`，`GET /export/vocabulary?format=csv|anki` + `GET /export/data`，无迁移）。**不做 .apkg**：包体要带媒体库，而原音得靠登录态现取，CSV 里塞不进可用的 `[sound:]`，所以导出的是「例句时间戳 + 回单句精听页的链接」，音频仍在 100LS 里听。回链前缀读 `.env` 的 `PUBLIC_BASE_URL`（容器 nginx 会把外层 `X-Forwarded-Proto` 覆盖成内部 scheme，光靠请求头会拼出 `http://…:8443`）。后端 81 测试（新增 `tests/test_export.py` 4 个）。生产实测揪出一个真问题：Anki TSV 原本带着 Excel 用的 UTF-8 BOM，会让 Anki 读不到行首 `#separator:Tab`，导出改为按格式决定是否加 BOM 并落到字节断言
- **Phase 13（已完成，2026-10-05）**：升级计划 4.2 成就徽章体系。规则表配置化在 `app/services/badges.py::BADGE_RULES`（坚持 7/30/100 天、能力 发音近 7 天均分 85 且 ≥10 次样本 / 生词本 500 张卡评到 Good-Easy、挑战 听写一次满分 / 十连过关），分类·阈值·单位·文案全在表里，前端只渲染。指标全部复用统计页的同一套取数（`LearningStatistics.day` 去重计数、`PronunciationScore.total` 7 天均值、`ReviewItem.last_grade`、`UserSentenceProgress.dictation_score`），满足第四阶段 DoD「XP/分数同源」；唯一新写法是「历史最长连过关」按 `PronunciationScore.id` 顺序扫一遍（窗口函数在 SQLite 测试库与 PG 生产库会给出不一致的数）。新表 `achievement_badges`（迁移 `b4e8a17c2d63`，head）只在达成那一刻写 `earned_at`，**指标回落不收回徽章**。`GET /api/v1/badges` 本身就是同步动作：进来一次算一遍、把新达成的盖时间戳落库并在 `newly_unlocked` 里回一次。前端成长页徽章墙（`components/BadgeWall.tsx`，已点亮显示「N 天前点亮」，未点亮显示进度条 + `x / y 单位`），跟读过关后额外拉一次 GET 让点亮当场弹 toast（`badge-pop` 动效 + `prefers-reduced-motion` 降级）。徽章行同时进 4.4 的全量 JSON 导出。后端 90 测试（新增 `tests/test_badges.py` 9 个）
- **Phase 14（已完成，2026-10-05）**：升级计划 4.3 成绩卡片分享，纯前端、零新增依赖、图片不出本机。三件套分工：`utils/shareCard.ts`（spec→绘制项的布局与三个 builder，`Measure` 由外部注入所以能离线验算）、`utils/shareCardPaint.ts`（canvas 绘制，接受一个 PaintContext 子集接口，所以假 ctx 也能跑真实绘制路径）、`components/ShareCard.tsx`（弹窗 + `toBlob` 保存 + Web Share）。**卡片数字与真实成绩一致**这条是靠「builder 只做字段映射」保证的：`growthCard` 直接取 `/statistics/summary`+`/statistics/abilities`+`/badges` 的原值，唯一的派生数（四维均分）在维度不足 3 项时干脆不给 —— 线上 `leo` 当时只有「坚持 20」，把它当门面大数分享出去就是误导。**图片无错位截断**靠布局不变式：单行字段 ellipsize、亮点句行数硬上限 3、被截处必带省略号、放不下先缩后丢并在 UI 里如实列出丢掉的项。验证：`/tmp/sharecard-check.mts` 106 条离线断言全过（数据映射逐字段核对、四种真实/极端内容下无任何绘制项越出画布或压过页脚、假 ctx 跑通绘制并校验 2 倍图与对齐复位）；`tsc && vite build` 干净；生产部署后线上 bundle `index-DTLjnywx.js` 与 `sw.js` PRECACHE 同一哈希。**界面外观仍未做视觉验证**（Browser 面板隐藏），与真机麦克风链路一起等用户验
- **Phase 15（已完成，2026-10-05）**：升级计划 4.1 周联赛 / 好友榜（LAN-only，零新增依赖）。两张新表 `league_memberships`（段位指针 + `settled_through` 补结算水位）与 `league_standings`（一周一行、`UNIQUE(user_id,week_start)`、定榜后不改），迁移 `d6b3c90f4a21`（head，down `b4e8a17c2d63`），由容器 `entrypoint.sh` 上线时自动 `alembic upgrade head`。`GET /api/v1/league` 沿用徽章页那套「GET 即结算」：先按 `settled_through` 往回补最多 8 个已过期周（`SETTLE_LOOKBACK_WEEKS`），再把这次落的行在 `newly_settled` 里回一次。周 XP / 过关数**不另记一份**，直接读 `xp_events` 账本（含 `freeze_redeem` 的负数；过关只认 `source='shadow_pass'`），按周一（UTC）在 Python 里分桶而不用 SQL `date_trunc`，保证 SQLite 测试与 PG 生产同数。分组用 `sorted(roster)` 按 `week.toordinal()//7` 轮转切 8 人一组 —— 可重放，任何人任何时候算出同一个组。**过程中修掉一个生产真 bug**：初版按「本周有流水的人」建池，`leo` 与验证实测账号在同一周里一个看到 `group_size=2`、一个看到 `1`，互相看不见对方；改成花名册（全体 `users.id`）建池后，同组两人报出的成员集合/组规模/名次完全一致。副作用一并处理：名次那条升段路不再看 `group_size` 而看 `active_members`（本组**本周挣到正 XP** 的人数，`MIN_RANK_PROMOTION_GROUP=3`），否则「组里躺着 7 个没练的人」也能白拿升段；接口去掉 `solo`，前端文案改成「本组 8 人里本周只有 1 人在练 · 拿第 1 也不升段，只认 XP」，冷启动两个账号都 0 XP 时照实显示对方 0 分而不是假装没有对手。验证：后端 102 测试（新增 `tests/test_league.py` 12 个，含把上述不对称钉死的同组互视测试 + `group_of` 花名册交叉核对；把两处调用点退回流水池能确定性复现失败）；`/tmp/league-check.mts` 41 条前端纯函数断言在 UTC / Asia/Shanghai / Pacific/Kiritimati 三个时区全过；`tsc && vite build` 干净；线上 bundle `index-B0QKcslc.js`。**本批次补上了视觉验证**：Browser 面板隐藏时连接器点不动（`NATIVE_BROWSER_VIEWPORT_UNAVAILABLE`），改用手写 CDP 驱动 headless Chrome（`/tmp/ls100-cdp.cjs`，Node 24 全局 `WebSocket`，零依赖）从 zustand persist 键 `100ls-auth` 注入登录态，实开 `/league` 取 `innerText` + 截图（`/tmp/league-leo.png`、`/tmp/league-verify.png`），console 零报错。验证用的临时账号（id 13）连同 15 张按用户隔离的表已按事务清扫干净、审计零残留，`leo` 数据未动；结算历史里当时出现的 3 行是修复前代码写的（故其 `rank` 显示「第 1/1」），定榜是历史事实、不回头重算
- **Phase 16（已完成，2026-10-06）**：升级计划 Phase 5 前端专项里可自动化的三件 —— 5.1 Design Tokens、5.3 通用组件库、5.6 可访问性（零新增依赖，不动后端）。
  **5.1**：`src/tokens.css` 收口颜色/圆角/阴影/字阶/间距/字幕字号/动效；`src/tailwind.colors.js` 仍写字面量（Tailwind 认不了 `var()` 上的 `/alpha` 修饰符，全站上百处 `bg-night-850/80` 改不动），改由 `scripts/check-tokens.mjs` 断言两份表逐项相等 + 成绩卡 canvas 调色板相等，漂移即构建失败。lint 共五道：裸 hex（白名单只留令牌定义处与 canvas 出图 4 个文件）、Tailwind↔tokens 相等、canvas 调色板相等、文字三级对底色对比度、**`text-ink-3` 只许出现在 ≥17px 的字上**（直接扫源码同行内的 `text-base/lg/xl/…`，用临时探针文件验证过这条规则真的会拦）。`.input` 的 placeholder 因此从 `placeholder-ink-3` 改成 `placeholder-ink-2`。
  **5.3**：七个组件全部落到真实调用点（不是躺在目录里）—— `EmptyState` 7 个文件、`Skeleton` 11、`Toast` 6、`Modal` 3、`ScoreBadge` 3、`WordText` 2、`ProgressRing` 1。各页自写的 `notice/flash` 横幅与遮罩层删掉换成 `toast()` / `<Modal>`（ShareCard、WordCard、Knowledge 三处遮罩收口，Knowledge 表单补上 `htmlFor`/`id`）；评分染色与档位判定集中在 `utils/tone.ts`，`npm run test:ui`（`scripts/check-ui.mjs`，Node ≥22 直接 import .ts）钉住 85/70 两个分档边界、`scoreLabel` 非空、每个档位都有 `label`。
  **5.6**：`hooks/useHotkeys.ts`（三道闸：修饰键、输入框内、有 `role=dialog` 开着时一律不抢键）+ `components/ShortcutHelp.tsx`（`?` 浮层，`<kbd>` 键帽），播放器/跟读训练/单句精听三页接空格·←→·R·Enter·`?`；字幕字号 14/17/20px 三档按钮组（`role=group` + `aria-pressed`）写进 `localStorage.ls100.subtitle.size`。
  **线上验算抓到的一个真问题**：`btn-primary` 与选中态是「#6d8bff 底 + 白字」，实测只有 **3.09:1** —— 主色对深色底有 6.42:1 所以令牌级 lint 一直没报警，但按钮文字是正文级、必须 ≥4.5:1。新增填充档 `--color-primary-fill: #4c60d8`（白字 5.29:1）、`--color-danger-fill: #c0304a`（5.58:1），`.btn-primary`/`.btn-danger` 与 8 处 `bg-glow text-ink-hi` 选中态全部改用填充档，hover 从「变亮」改成 `brightness-95`（变亮会进一步压对比度）；lint 补上「填充档 × 反白文字 ≥4.5:1」这道断言，防止下次又拿主色当按钮底。
  **验证**：`tsc && lint:styles && test:ui && vite build` 干净（服务器 `node:22-alpine` 镜像内构建产物哈希与本地一致：`index-Bog_kw6a.js` / `index-C42qZiEA.css`，说明三道门在容器里同样生效）；`scripts/live-a11y-check.mjs` 手写 CDP 驱动 headless Chrome 打线上 18300，**24 项断言全过**：计算样式取到 `#edf0fa`/`#070912`/圆角 16px（令牌真的生效）、`?` 浮层标题与 7 个 `<kbd>`、Esc 关闭、→ 真的换句（字幕文本前后不同）、A−→A+ 字号 14px→20px 且刷新后仍是 20px、知识弹窗焦点落在 `role=dialog` 内且 4 个 `label[for]` 有对应控件、听写结果 `ScoreBadge` 带「待加强」文字、`WordText` 5 个词的 `aria-label` 形如「Time：错词 · 你写了「this」…」（颜色之外有文字编码）、操作反馈走 `[role=status][aria-live=polite]` 且贴在右下角、9 个页面 920 个可见文字节点按「正文 ≥4.5 / 大字 ≥3」取样**零不达标（最低 5.29:1）**。对比度取样器踩过两个坑，都写进脚本注释：只读 `backgroundColor` 会把「深字压亮渐变」误判成 1.03:1（要看 `background-image` 的色标），以及低 alpha 的装饰性渐变标不能当不透明底。截图在 `/tmp/ls100-shots/`（快捷键浮层、A+ 字幕、知识弹窗、听写结果含 toast）。验算用的一次性账号 `ui_probe_56`（id 14）连同 15 张按用户隔离的表已按事务清扫（先 dry-run ROLLBACK 再 COMMIT，删前跑 `scripts/backup.sh`），库里只剩 `leo, maxinyue`。**5.2 六页改造清单 / 5.4 动效规范 / 5.5 响应式断点** 属人眼判断与内容层，未做自动化断言；真机麦克风→评分→上传链路仍待用户在 https://your-server.example.com:8443 实测
- **Phase 17（已完成，2026-10-06）**：升级计划 5.4 动效规范（零新增依赖，不动后端）。**唯一取值处** `src/utils/motion.ts`：`easeStandard()` 用 24 步二分把 CSS `cubic-bezier(.2,.7,.3,1)` 的时间→进度反解出来（JS 侧滚动计数与 CSS 侧缓动必须同一条曲线），`countUpValue(from,to,elapsed,reduced)` 封顶 600ms 且 **reduced 时直接给终值**（「可关」的含义是拿不到中间态，不是关得快一点），开关落 `localStorage.ls100.motion.reduced` 并写成 `html[data-motion]`。时长令牌补 `--motion-tab: 150ms` / `--motion-count: 600ms`，`tailwind.config.js` 把 `transitionTimingFunction.DEFAULT` 覆盖成 `var(--ease-standard)`，于是全站上百个 `transition` 工具类一次性收口到规范曲线（线上 `getComputedStyle(button).transitionTimingFunction` 实测就是它）。微胜利清单五种全落到真实调用点：星星依次点亮 `star-pop`（`--i`×140ms 错峰，十句结算卡）、对勾描边+轻震 `check-draw`/`pass-nudge`（跟读单句过关）、卡片翻转 `task-flip`（Dashboard 任务卡，只在本次会话「刚跨过完成线」那一次播，首屏已完成的三张不集体翻）、火焰跳动 `flame`（只在 `streak_protected_day` 那天跳，天数走 `useCountUp`）、光晕扩散 `.badge-pop::after haloOut`（徽章点亮，600ms 外环淡出）。Tab 淡入 150ms 用在生词本三个 Tab（`key={tab}` 包一层才会重播）与跟读页两种训练器；数字滚动用在 `ScoreBadge` 与今日 XP/余额/连续天数。**可关/可跳过分三层**：系统 `prefers-reduced-motion`（默认值，reduce 块逐条列 animation 并隐藏光晕伪元素）、用户开关（侧栏 `MotionToggle`，写 localStorage 覆盖系统）、`html[data-motion=off]` 一刀切（时长压到 0.001ms、delay 归零、`scroll-behavior` 关掉）；结算遮罩点任意处或「继续」立即收场 = 可跳过。**验证**：`npm run test:ui` 从 4 项涨到 8 项 —— 新增「300ms 原则的时长区间」「JS 缓动与 CSS 曲线同源且单调」「countUpValue 收敛/越界夹紧/reduced 无中间态/同值不重播」，以及一道结构断言：扫 `index.css` 里每条带 `animation:` 的类名，必须都出现在 `prefers-reduced-motion` 块里（以后新加动效忘了降级会直接构建失败）。线上 `scripts/live-a11y-check.mjs` 加 C 段，**38/38 全过**（A/B 段 24 项不回归）：C 段不读本地 CSS 文本，而是往真实 DOM 挂探针类名再读 computed style，逐项确认线上构建里 `starPop .42s / nudge .26s / flame .9s / tabIn .15s / flipDone .42s / checkDraw .3s+dasharray 24px / haloOut .6s+2px` 都在；并实跑「切到句型 Tab → 容器播放 tabIn 150ms」「点侧栏减少动效 → `data-motion=off` + localStorage=1 + 探针动画塌到 1e-06s，再点恢复 → 0.42s」「Dashboard 连续天数落位后屏上数字与 aria-label 终值一致」。踩到一个取样坑并已写进脚本：浏览器把自定义属性按压缩后的写法回显（`150ms`→`.15s`、`cubic-bezier(0.2,…)`→`(.2,…)`），断言必须先归一化成数值再比，否则线上明明生效却报失败。部署：`tsc && lint:styles && test:ui && vite build` 干净，容器内外产物哈希一致（`index-yK98Pg1d.js` / `index-C8EjReOn.css`）；验算再次用的一次性账号 `ui_probe_56`（这次 id 15）按同一道 dry-run→COMMIT 事务清扫，库里仍只剩 `leo, maxinyue`。**动效的「好不好看」仍属人眼判断**：C 段钉的是时长/缓动/可关这些硬约束，观感需要用户在真机上看
- **Phase 18（已完成，2026-10-06）**：升级计划 5.5 响应式断点与移动端拇指区（零新增依赖，不动后端）。三档：**<768 单栏**（侧栏收成底部五格导航：今日/路径/复习/成长/我的，通勤·生词本·周联赛·减少动效·退出登录全部进「我的」抽屉）；**768–1023 两栏**（侧栏在场，播放器页的句表收成**右侧抽屉**，顶栏多一颗「📜 句表」）；**≥1024 三栏**（课时导航列 / 播放器 / 常驻句表，导航列是同课程课时 + 过关数，只在 `isWide` 才多打一次 `getCourse`）。新组件 `components/Sheet.tsx`（贴边抽屉，与居中 `Modal` 的分工：拇指区在屏幕下沿，居中弹窗会把主操作顶到手够不着的地方；底部拉起 ≤80vh + `env(safe-area-inset-bottom)`，右侧滑出 `min(22rem,88vw)`，Esc/点遮罩/把手/✕ 四路可关，焦点入层再还原）与 `hooks/useMediaQuery.ts`。**为什么走 JS 断点而不是纯 CSS**：抽屉要 portal 到 `document.body`，CSS 断点做不到「同一份控件在常驻列和抽屉之间二选一」，而挂两份 DOM 又会让状态与焦点翻倍 —— 所以 `transport / intensiveGroup / timeReadout / secondaryGroup / seekBar / lessonActions / sentenceListBody / courseRail` 是一组 fragment，每个断点只挂载一次。手机播放页根容器改 `h-[100dvh] overflow-hidden`，视频区 `flex-1` 吸顶、次级动作全进 ⚙ 抽屉，底部拇指区只留 ⏮ ▶ ⏭ +「🎯 跟读这一句」（跳当前句精听）+ 📜。**48px 收口**：新令牌 `--tap-min: 48px`，`index.css` 里 `<768` 给 `.btn/.btn-primary/.btn-ghost/.btn-danger/.btn-mint` 统一 `min-height:var(--tap-min)`（写在 `@tailwind utilities` 之后，同特异性源序在后才压得住页面里的 `min-h-*` 工具类；`@apply` 是把声明复制进各类，所以五个类名必须逐个列），其余非 `.btn` 的分段控件/句表精听入口/Sheet 把手与关闭用 `max-lg:min-h-12`；Sheet 的把手从 12×48 的小胶囊改成**整宽命中区**（视觉仍是细条，命中面积翻几倍）。触屏没有 hover，精听训练入口改 `opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100`。**验证**：`scripts/live-a11y-check.mjs` 加 D 段 20 项（**58/58 全过**），用 `Emulation.setDeviceMetricsOverride` 真改 layout viewport（matchMedia 会跟着变，验的是线上包里的断点行为而不是本地文本），逐档读 computed style 与 `getBoundingClientRect`。D 段抓到一条真 bug 并已修：Dashboard 的 `grid gap-4 md:grid-cols-3` 三张卡在 375 下把布局视口撑到 **480**（grid item 默认 `min-width:auto`，卡内 `truncate` 行是 nowrap）—— 给三张卡补 `min-w-0` 后归位，这条现在钉在「375 宽 10 个页面都不横向溢出」断言里（含听写/影子跟读页）。两条取样教训写进了脚本：判「元素在不在」不能只 `Boolean(querySelector())`（`md:hidden` 只是 display:none，节点还在），必须读 computed display + rect 宽度；`offsetParent` 对 `position:fixed` 恒为 null，不能用它筛可见性。部署：容器内外产物哈希一致（`index-EhKAbNyv.js` / `index-BzKCIbK3.css`），一次性账号 `ui_probe_56`（这次 id 16）按 15 张表 dry-run→COMMIT 清扫，库里仍只剩 `leo, maxinyue`；8443 200、`/api/v1/levels` 未登录 401、host 80/3000/8300 200、根盘 44%。**三档视口是 headless Chrome 模拟出来的**，iOS Safari 的 `100dvh`/安全区、真机拖抽屉的手感仍需用户上手
- **Phase 19（已完成，2026-10-06）**：升级计划 5.2「六页逐条改造清单」（唯一动了后端的一批：路径页要有封面与时长、今日页要能一句话说清还差多少）。**后端**：新端点 `GET /api/v1/lessons/{id}/cover` 复用生词卡那套 `services/frame.py`（ffmpeg `-frames:v 1 -vf scale=640:-2 -q:v 4`，`.part` 临时文件再 `replace`，60s 超时，失败返回 None 而不是 500；`FRAME_DIR` 按 kind 分目录，封面落在 `processed/lessoncover/lesson_{id}.jpg`，与生词卡帧混在一份目录里以后没法按目录排查是谁长的）；取帧源走 `source_for_media()`，**优先用 WebKit 安全的 remux**，没有才回原始 MKV；`pos_ms` 缺省取片长 25%，今日页会传学习者上次停下的位置。**已知取舍**：缓存键只有 lesson id，所以同一课的第二个人拿到的封面帧位置是第一个人那次的（不重算）—— LAN 自用可接受，别当成 bug 去修。`CourseBrief` 补 `cover_lesson_id`（本群里最靠前的有视频的课时）与 `duration_ms`，其中时长是**每课只加它最长的一条媒体**：导入器给音画配对的课时留了相同 duration 的两行，直接 `sum(media.duration_ms)` 会把《当幸福来敲门》Part 06 报成两小时四十分钟。`SummaryOut` 补 `resume_position_ms/resume_sentence_num/resume_sentence_total`，句号由 `last_position_ms` 在句子时间轴上现算（`count(start_ms<=pos)+1` 再夹到总数内）。**前端六页**：今日页目标环固定 120px、**环心写「还差 N 分钟」而不是百分比**（百分比要用户自己做减法，跟读任务还差几句一起写进环心），听/说/跟读三分条各自是 `<a href="/progress?metric=…">`，继续学习卡带封面帧 + 「续学第 N 句 / 共 M 句」并跳 `?t=秒`；路径页 Level 节点与课程行挂 `CoverThumb`（带 JWT 的 blob，`loading="lazy"`，抽不到留虚线「无画面」占位而不是塞假图），课程行写「N 课 · 素材时长 · 过关 x/y 句」，整级过关把节点数字换成 `✓`+`aria-label`，Stars 只在有过关时出现且文字进 `sr-only`，顶部「我的 100 天计划」是 `role="progressbar"` 且**不替用户编计划起点**（`aria-valuenow` 就是真实打卡天数）；播放器页句表改**虚拟滚动**（`rowH` 是逐项加出来的定值 —— index×rowH 必须与真实布局一致，靠运行时量测会把当前句推出视口；`OVERSCAN=6`，`padTop/padBottom` 占位把总高补回 `句数×rowH + 容器 pb-6`，容器暴露 `data-rowh/first/last` 给线上验算读，视口高度走 `ResizeObserver` 因为三档断点下句表挂在不同地方）+ 当前句自动居中跟随（手动滚动后 500ms 不打断、3s 后恢复跟随，`减少动效` 时 `behavior:"auto"`）；跟读页**拆掉文本墙**，段落改成逐句 `[data-line]` 的 `max-h-44 overflow-y-auto` 列表，120ms 媒体轮询驱动高亮与跟随（跟丢了至少知道该念第几句）；录音期挂 `components/LiveWaveform.tsx`（复用 `Waveform` 的绘制，差别是柱子由 `useRecorder` 的 AnalyserNode peak 喂），采样节流放在纯函数 `utils/liveLevels.ts::pushLevel`（**80ms** 一帧、定长、右＝最新、越界先 clamp —— 60fps 逐帧 setState 会把整页拖成渲染瓶颈，80ms 足够看出在不在动）；**柱高下限 4% 是故意的**，静音时是一条平线，配文案「波形一直是平的就说明没拾到声音」，用户能区分「在录但没进声」和「根本没录」；听写页 5 颗「已听 N 遍」点阵外层 `role="img" + aria-label`，且点阵旁始终保留等宽数字（第 6 遍起点阵封顶，只靠点会把「听了很多遍」吃掉）；成长页图表**一处分级**（一份 `tipLines` 同时喂 native `title` 与悬浮层，之前两边各写一套、内容已经飘了）、三个维度 toggle 点一次只留一条色带（柱内单个 div、目标虚线随之隐藏，避免单条上再叠及格线）并把选择同步进 `?metric=`、再点同一个恢复堆叠，周对比移到图表上方且全 0 时不输出 `NaN%`。**验证**：后端 `105 passed`（新增 `tests/test_path_meta.py` 3 个：封面/时长字段与「配对媒体不翻倍」、`/cover` 真的落出一张非空 jpg、summary 的续学句号在边界值上夹得住）；`npm run test:ui` 15 项；`scripts/live-a11y-check.mjs` 加 E 段 20 项后 **78/78 全过**（A 令牌与快捷键 / B 弹窗与 toast 与 549 节点对比度 / C 动效 / D 三档断点 / E 六页内容，全打线上包）；需要真播放与真麦克风的目标（实时电平尾巴、逐句跟随居中）挪到 `scripts/live-recording-check.mjs`，用 9334 那个带 `--use-fake-device-for-media-stream --autoplay-policy=no-user-gesture-required` 的 Chrome 实跑，**8/8**：48 根柱子、两帧签名不同、页面 `.wave-bar` 数为 0（证明不是 CSS 假动画）、跟随侧 `mounted:25 / scrollTop:15 / litCenter:88 / boxH:176`（当前句确实被拉回垂直中心）；停止走 `recorder.cancel()` 不落库。部署：`tsc && lint:styles && test:ui && vite build` 干净，线上 bundle `index-DE_mmmQ9.js`。**四条取样教训写进了脚本注释**：① headless Chrome 154 没有 `HTMLImageElement.currentWidth`（`typeof` 就是 undefined），图片解码判据只能是 `img.complete && img.naturalWidth > 0`；② Chrome 假麦克风是「嘟—停—嘟」的周期信号，固定时刻快照会把「有信号」读成平线，必须轮询到某一帧顶起来（`waitForSignal`）；③ 属性包含选择器会多命中 —— `[title*="Listening"]` 同时匹配标题为「只看 Listening」的筛选按钮（里面没有数字），得写成 `div.group[title*=…]`；④ 虚拟列表的 `scrollHeight` 判据要连容器 `pb-6` 的 24px 一起算，且 375 档下句表在抽屉里，不先点「句子列表」根本读不到 `[data-rowh]`。另修掉一处探针 ReferenceError：Node 侧变量不能直接写进浏览器侧字符串。**仍未验到的**：真机 麦克风→评分→上传 链路（自动化浏览器无麦克风权限，只有假设备）、以及这六页改造的观感与手感 —— 需要用户在 https://your-server.example.com:8443 上眼过一遍
- **Phase 20（已完成，2026-10-07）**：人眼评审驱动的视觉升级（零新增令牌、零后端改动）。背景是 Phase 16–19 把 5.1–5.6 的自动化部分全部落地后，观感层仍是「扁平填充」：`.btn-primary/.btn-mint/.btn-danger` 是纯色块、`.card` 是平贴的一层底。用户实测反馈「UI 样式并没有发生改变」（上一轮只做了听写页垂直居中 + 移动端顶栏收按钮 + 标题 title 三处克制微调，桌面端几乎不可见）—— 结论记下：**观感改版必须做成一眼可见的变化，微调不算交付**。本轮改动收在 `src/index.css` 组件层与四处页面类名：按钮改 135° 令牌渐变（primary 为 fill→dim，填充对比度守住 5.29/7.44 两端 ≥4.5；mint 为 success→加深 26%，深字压在上面仍 ≥7.5）+ 高光内描边 + 发光阴影，hover 上浮 1px、active 落回；`.card` 加顶部 5% 光泽带与内描高光，`a.card` 统一 hover 上浮 2px + `--shadow-pop`（写成无层样式压过各页的 `transition` 工具类，否则每页时长不一、手感碎）；细进度条新增 `.bar-grad/.bar-grad-done`（靛蓝→薄荷），Dashboard 任务卡与路径课程行接入；新增 `.text-grad` 渐变字工具（只给大字：今日页「分钟」大数字与登录「100LS」字标）；登录页加两团模糊氛围光（primary 右上 / mint 左下，`bg-primary-soft` + `bg-mint/10` 令牌取色）与卡片 `shadow-pop`；Dashboard 主视觉补第二团 mint 光；侧栏激活项改 `from-glow/20 via-glow/10 to-mint/10` 渐变带；移动端底部导航激活项靠 `a[aria-current="page"]::before` 加一道 28×3px 渐变指示条（NavLink 自带 aria-current，纯 CSS 零 JS）。**约束自觉**：新样式不引入任何裸 hex（全部 `var(--color-…)` / `color-mix()` / rgba 光泽层），不动 `--motion-*` 时长与 `--ease-standard`，`check-ui` 的「每条 animation 必须在 reduced-motion 里有降级」是靠不新增 `@keyframes` 绕开而不是绕过。**验证**：`tsc && lint:styles && test:ui && vite build` 干净，线上 bundle `index-CkFLx8RC.js` / `index-BJjoPr-U.css`；Playwright 截图逐页人眼对比（`~/workspace/100ls-ui-shots/{before,after,after2}`）—— 登录/Dashboard/Path/跟读四页变化一眼可辨，桌面与 375 宽均无溢出回归。探针账号 `uiview2026`（id 22）截图后按事务删除（users + league_memberships 两行），库内仍只剩 `leo, maxinyue`；改前备份 `ls100-frontend:bak-r1-20261007` + `frontend-src-bak-r1-20261007.tar.gz` 在 `/opt/100ls/backups/`
- **Phase 21（已完成，2026-10-07）**：浅色时尚主题改版（用户否定深色主题：「UI 太暗色，不时尚」，要求参照全球先进网站重新设计）。先做了带来源的竞品与趋势调研（Stripe/Linear/Notion/Airbnb/Duolingo 等的浅色设计语言，结论：暖纸底 + 白卡 + 1px 细边 + 极淡暖色阴影 + 一个高饱和主色 + 圆体标题 + 粉彩色块），再整表翻令牌：`tokens.css` 与 `tailwind.colors.js` 同步换值 —— bg `#f7f6f2` 暖纸、surface `#ffffff`、raised `#f4f1ea`、line `#e6e2d9`/line-strong `#c9c3b6`、ink-hi `#171410`、text-1/2/3 `#22201b`/`#55524a`/`#6a665b`、primary `#533afd`（Stripe 靛蓝，含 hover `#4032c8` / active `#3729ad` / dim `#2b2185` / fill 同主色）、success `#0a7a42`、warning `#b54708`、danger `#b42318`（三个语义色刻意取深一号，使同一值既能在浅底当文字、又能当白字按钮底，双向过 AA）；阴影换暖调 whisper 档（card 两层合计透明度 ≈0.05，pop 带靛蓝染色），`--radius-lg` 16→20px 卡片更圆润。`scripts/check-tokens.mjs` 的填充档断言把「白字」从 `raw.textHi` 改为字面 `#ffffff`（ink-hi 翻成近黑后语义已变），其余断言原样通过：实测 ink-1 15.05:1、ink-2 7.21:1、primary-fill 白字 6.19:1。**翻转的机械面**：全站 142 处 `white/` alpha 工具类脚本化替换为 `ink-1/` 等值（`border-white/5→border-ink-1/10`、`/10→/15`、`/20→/25` 三档单独加重，浅底细边需要更高 alpha 才看得见）；定点修正 7 处：三处 `text-night-950`（=bg 令牌，翻后变近白）与四处 `bg-primary-fill text-ink-hi` 改 `text-white`、播放器字幕浮层 `text-ink-hi→text-white`（压在黑视频上）、舞台 `bg-black/40→bg-black`（浅底外框下 40% 黑是脏灰带）、`ProgressRing` 轨道 `rgba(255,255,255,0.07)→var(--color-line)`、成绩卡 `CARD_COLOR` 整表按角色 remap 到新令牌（浅色卡面，lint 第 3 条逐项相等仍守）。字体零外链自托管：`@fontsource-variable/inter` + `@fontsource-variable/nunito` 进 bundle，`font-display` 工具类 + 全局 `h1` 规则走 Nunito 圆体；`index.html` 去 `class="dark"`、theme-color 与 manifest 同步 `#f7f6f2`；登录页两团氛围光加 `auroraDrift` 12s 缓漂（新 `@keyframes` 按 Phase 17 的规矩同步登记进 `prefers-reduced-motion` 降级名单，`check-ui` 结构断言过）。上一轮 Phase 20 的渐变按钮/卡片光泽/`text-grad`/渐变指示条全部保留，在浅底上自动成立（btn-mint 的 `text-canvas` 恰好翻成近白压深绿，6.19:1 同源）。**验证**：`tsc && lint:styles && test:ui && vite build` 干净（一次 `@apply bg-surface` 类名不存在的失败已修为 `bg-canvas-surface`），线上 bundle `index-Cbem0k4J.js`；Playwright 14 视图逐页人眼验收（`~/workspace/100ls-ui-shots/after3/`）—— 登录/今日/路径/课程/跟读/听写/复习/生词本/成长/联赛/通勤 + 375 移动三页，重点确认了字幕浮层白字、选中态白字、环轨道、空状态 dots 在浅底可读，无横向溢出。探针账号 `uiview2026`（id 23）按事务删除，库内仍只剩 `leo, maxinyue`；回滚点 `ls100-frontend:bak-r2-20261007` + `frontend-src-bak-r2-20261007.tar.gz`。**仍待真机**：真麦克风链路与 iOS 安全区，与此前各 Phase 同
- **内容入库（2026-10-07）**：新增课程 `English Singsing 少儿英语`（Level 01，36 课、2,177 句、约 3.9 小时）。素材原为无字幕的 Bilibili 下载件（`/opt/100ls/media-source/english111/`，36 个数字命名 mp4），因无任何字幕轨/硬字幕，走本机 ASR 生成句级文本：在服务器新建 `/opt/100ls/asr-venv`（faster-whisper small/int8，模型经 hf-mirror + `HF_HUB_DISABLE_XET=1` 拉取，PyAV 需钉 `av==12.3.0`），词级时间戳转写后按句末标点切句、滤片头报幕（Theme/Dialogue/Song/频道 jingle 及报幕区单词主题词），产 sidecar SRT；3 集 Theme 编号由 ASR 听写成英文数字/残片，人工听辨回填 5/7/18，另 2 集万圣节歌特辑作 Special 35/36。文件改名 `Theme NN · <最高频句>` 移入 `Level 01/English Singsing 少儿英语/`（源目录 english111 清空后删除），在 backend 容器内直接调 `importer.scan()` 入库（PYTHONPATH=/srv），课序按 Theme 号 SQL 校正；封面由 `frame.py` 按 25% 时长预生成 36 张（默认首帧是片头淡入，近空白）。**注意**：全树扫描会把 media-source 里任何未入库文件一并吞入——本次顺带把 `chapt-english/` 的 Pursuit SUNSPOT mkv/mp3 当新媒体挂到旧 6 课（+8.6GB remux 副本），已删除那 12 条 media 与 6 个 playback 文件恢复原状；以后往 media-source 放文件前先想清楚，或扫描后查一遍新增 media。mp4 源不需要 playback 副本（`needs_playback` 对 web-safe 扩展名返回 False，前端直读源文件），句子参考 wav 按需从源截取，已验。转写与清单留档 `/opt/100ls/asr-work/`（asr_batch.py / make_srt.py / out/、srt/ 含 manifest.json）。
- **修复（2026-10-07）**：课程页播放器黑长条。用户 iPad 录屏反馈视频下方黑区很长、要滑很久才够到播放键；实测桌面端同病——36 课入库后左栏课表把页面撑到 2024px。根因：`Lesson.tsx` 根容器是 `min-h-screen`（可增长），左栏课表 `min-h-0 flex-1 overflow-y-auto` 的整条 flex 高度链没有定高祖先，内容多高页面多高，中间播放器 `flex-1` 跟着拉长、控制条被推到两屏外（Bobs 13 课时页面只略超一屏，一直没暴露）。改三处：根容器统一 `h-[100dvh] overflow-hidden`（与手机分支一致的应用壳）、左栏 `<nav>` 补 `min-h-0`、视频 `max-h` 由 vh 改 dvh 单位。部署后三尺寸（1180×820 / 1366×1024 / 1440×900）实测文档高度=视口高度，三栏各自内滚，Theme 01 与 Pursuit Part 01 播放/字幕/控制条一屏齐全。回滚点 `ls100-frontend:bak-r3-20261007` + `frontend-src-bak-r3-20261007.tar.gz`。**经验**：`overflow-y-auto` 必须有定高祖先才真滚动；内容量级变化（6→36 课）会放大潜伏布局缺陷，入库后须按真实数据复测。
- **换源（2026-10-09）**：《当幸福来敲门》6 课视频由根目录旧版（1280x720）换成 `chapt-english/` 的 SUNSPOT 1080p BluRay 版（1920x800，用户指示）。该套自带英文自动字幕轨（错字多，不用它做课文），现有 1,350 句仍沿用原校订字幕。实测两套片源时间轴不一致：新版整体快约 0.6%（集尾漂移可达 14-16 秒）且每集切分点还差 -8~+2.5 秒——直接换文件字幕必错位。做法：服务器 ASR（faster-whisper small）对 6 个新文件出词级时间戳，与原字幕做全文词序对齐取 800+ 个高置信锚点，逐集拟合仿射变换（斜率 ≈0.994，σ≈0.6s）后重写全部句子时间，并按新时间把 86 句跨 120 秒分段的句子搬回正确 segment 后重排序号（`(segment_id, order)` 唯一约束，须先把 order 暂置为 -id 再重排）。媒体行 2-7 改指新文件，playback 以「视频直拷 + AC3 转 AAC（iPad/WebKit 放不了 AC3）」重制。抽查验证：Part 03 在 12:10「my name is Chris Gardner」画面（拘留所电话亭）与字幕一致；六集预测与 ASR 独立命中点误差 ≤0.7s。回滚点：整库备份 `/opt/100ls/backups/20261009-pursuit-swap/pre-swap.sql` + 旧 playback 改名 `*.mp4.bak-20261009`；旧源文件未删。经验：换片源先测时间轴漂移（斜率），不要假设只是平移；仿射锚点要用 ASR 词流全局对齐，内嵌自动字幕噪声大只能当旁证。
- **边界修正（2026-10-10）**：用户反馈 Part 02 跟读时原音与所显句子对不上（第 2 句「We'll start with this…」放出来的是片头）。复核证实：换源时每集开头 1-2 句的时间被仿射映射压到 0（钳制）——新版切分点比旧版晚几秒，这几句其实落在上一集文件的结尾。审计 6 个切分点共 170 句边界句，确认错位 6 句 + 时间待修 1 句，已按 ASR 词级时间归位（含跨课迁移）：3991→Part 01 尾（1196.0s）、4230→Part 02 尾（1192.5s）、4474/4475→Part 03 尾（1201.9s/1204.8s）、4977/4978→Part 05 尾（1197.5s/1202.6s）；3992 留在 Part 02 并按新片实际发音改为 0-1.7s。受影响 segment 已重排序号，7 句的旧参考音频缓存已删除并重新生成、逐条 ASR 反听验证内容一致。用户对 3991 的跟读最佳分（43）按句 id 保留，现归 Part 01。**经验**：仿射重定时对「切分点漂移」无解，换源后必须单独审计每集头尾句的归属（是否跨到相邻文件）。
- **未做（升级计划里已明确推后的批次）**：入学定级(2.5，需用户自备 CEFR 定级句库)、AI 对话(3.2，与 LAN-only 冲突待用户决策)；云端发音评估(2.1/2.2)按用户决策**不做**（Azure/外部 API 全部排除）；以及 AI 补翻、字幕人工编辑界面、复述练习模式、性能压测。5.2/5.4/5.5 三条前端专项已在 Phase 16–19 落地并有线上断言（5.2 见 Phase 19），剩下的只有「好不好看、上手顺不顺」这类人眼判断。**5.2 里有两条子项挂在 2.2 上，LAN-only 决策下明确不做**：① 跟读结果按「每词一个发音分」染红黄绿（现有替代：DTW 问题时间区间 → `wordSpans()` 映射到原文单词高亮，给的是「哪里出了问题」而不是「这个词 73 分」—— 能量维特征算不出音素级精度，硬造每词分数是假精确）；② 成长页「弱点音素 Top3」卡（现有的是四维弱项 Top3）。**空 Level 的「预计上线」日期也没有**：素材由用户自备，任何日期都是编的，所以只留「内容筹备中」+ 该级预告描述。另 **3.4 的离线终态 chip 与通勤实播**只在 headless 里验过队列与缓存逻辑，断网真机连播待用户确认。**联赛的竞技性取决于用户量**：当前 2 个账号，榜单必然只有同组两人且本周 0 人在练，只走 XP 线升段 —— 代码与文案都已按这个现实写，不假装热热闹闹
