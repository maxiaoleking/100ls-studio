from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, Field


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---------- auth ----------
class LoginRequest(BaseModel):
    username: str
    password: str


class RegisterRequest(BaseModel):
    username: str = Field(
        min_length=2,
        max_length=32,
        pattern=r"[\w一-鿿][\w一-鿿 .\-]*",
        description="字母/数字/下划线/中文，可含空格与 . -",
    )
    password: str = Field(min_length=6, max_length=72)
    display_name: str = Field(default="", max_length=64)


class UserOut(ORMModel):
    id: int
    username: str
    display_name: str
    role: str
    goal: str = ""
    onboarded_at: datetime | None = None


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


# ---------- content ----------
class CourseBrief(ORMModel):
    id: int
    title: str
    description: str
    order: int
    lesson_count: int = 0
    completed_count: int = 0
    sentence_count: int = 0
    passed_count: int = 0
    cover_lesson_id: int | None = None
    duration_ms: int = 0


class LevelOut(ORMModel):
    id: int
    order: int
    name: str
    description: str
    eta: str = ""
    preview: str = ""
    courses: list[CourseBrief] = []


class MediaOut(ORMModel):
    id: int
    kind: str
    source_path: str
    url: str = ""
    playback_url: str | None = None
    mime_type: str
    duration_ms: int
    width: int | None = None
    height: int | None = None
    audio_tracks: int = 0
    subtitle_format: str | None = None
    related_media_id: int | None = None
    note: str = ""


class LessonBrief(ORMModel):
    id: int
    title: str
    order: int
    sentence_count: int = 0
    passed_count: int = 0
    state: str = "new"
    last_position_ms: int = 0
    primary_media: MediaOut | None = None


class CourseOut(ORMModel):
    id: int
    title: str
    description: str
    level_id: int
    level_name: str = ""
    lessons: list[LessonBrief] = []


class SentenceOut(ORMModel):
    id: int
    order: int
    segment_id: int
    start_ms: int
    end_ms: int
    text_en: str
    text_zh: str | None = None


class SentenceProgressOut(ORMModel):
    sentence_id: int
    listen_count: int
    repeat_count: int
    shadow_count: int
    dictation_count: int
    dictation_score: float | None = None
    shadow_score: float | None = None
    passed: bool = False
    mastery: int


class LessonDetail(ORMModel):
    id: int
    title: str
    course_id: int
    course_title: str
    level_name: str
    media: list[MediaOut] = []
    sentences: list[SentenceOut] = []
    state: str = "new"
    last_position_ms: int = 0
    sentence_progress: list[SentenceProgressOut] = []
    prev_lesson_id: int | None = None
    next_lesson_id: int | None = None


class SentencePatch(BaseModel):
    text_en: str | None = None
    text_zh: str | None = None


# ---------- progress / practice ----------
class LessonProgressIn(BaseModel):
    lesson_id: int
    state: str | None = None  # learning | completed
    position_ms: int | None = None


class SentencePracticeIn(BaseModel):
    sentence_id: int
    lesson_id: int | None = None
    activity: str  # listening | repeat | shadowing | dictation | review | reading
    duration_ms: int = 0
    score: float | None = None


class PracticeOut(ORMModel):
    id: int
    activity: str
    duration_ms: int
    score: float | None = None
    created_at: datetime


class SentenceSkipIn(BaseModel):
    sentence_id: int
    lesson_id: int | None = None


# ---------- shadowing scores ----------
class ShadowScoreIn(BaseModel):
    sentence_id: int
    lesson_id: int | None = None
    recording_id: int | None = None
    total: int = Field(ge=0, le=100)
    coverage: float = Field(ge=0, le=1, default=0.0)
    timing: float = Field(ge=0, le=1, default=0.0)
    pause: float = Field(ge=0, le=1, default=0.0)
    pron: float = Field(ge=0, le=1, default=0.0)
    rate_ratio: float = 0.0
    ref_duration_ms: int = 0
    user_duration_ms: int = 0
    issues: list[dict] = []
    engine: str = "offline_dtw"


class ShadowScoreOut(ORMModel):
    id: int
    sentence_id: int
    total: int
    coverage: float
    timing: float
    pause: float
    pron: float
    passed: bool
    engine: str
    created_at: datetime


# ---------- gamification ----------
class DailyTaskOut(BaseModel):
    key: str
    label: str
    progress: int
    target: int
    xp: int
    done: bool


class TodayOut(BaseModel):
    tasks: list[DailyTaskOut] = []
    tasks_done: int = 0
    xp_today: int = 0
    xp_total: int = 0
    streak_days: int = 0
    streak_freeze_count: int = 0
    streak_protected_day: str | None = None
    streak_at_risk: bool = False
    reviews_due: int = 0
    pass_threshold: int = 70
    freeze_max: int = 2
    freeze_cost_xp: int = 200


# ---------- recordings ----------
class RecordingOut(ORMModel):
    id: int
    sentence_id: int | None = None
    lesson_id: int | None = None
    activity: str
    duration_ms: int
    size_bytes: int
    stream_url: str = ""
    created_at: datetime


# ---------- review ----------
class ReviewAddIn(BaseModel):
    item_type: str  # sentence | vocabulary | phrase | pattern
    item_id: int


class ReviewItemOut(ORMModel):
    id: int
    item_type: str
    item_id: int
    state: str
    review_count: int
    mastery_score: float
    next_review_at: datetime | None = None
    preview: str = ""
    stability: float | None = None
    difficulty: float | None = None
    lapses: int = 0
    last_grade: str | None = None


class ReviewForecastOut(BaseModel):
    due_today: int
    due_tomorrow: int
    total_active: int


class ReviewDoneIn(BaseModel):
    quality: str = Field(default="good", pattern="^(again|hard|good|easy)$")


class ReviewRemoveIn(BaseModel):
    item_type: str  # sentence | vocabulary | phrase | pattern
    item_id: int


# ---------- knowledge (vocabulary / phrase / pattern) ----------
class ReviewState(BaseModel):
    in_review: bool = False
    state: str = "new"
    review_count: int = 0
    mastery_score: float = 0.0
    next_review_at: datetime | None = None


class VocabularyOut(ORMModel):
    id: int
    word: str
    phonetic: str = ""
    meaning_zh: str = ""
    example: str = ""
    lesson_id: int | None = None
    sentence_id: int | None = None
    timestamp_sec: int = 0
    created_at: datetime
    review: ReviewState | None = None


class VocabularyIn(BaseModel):
    word: str
    phonetic: str = ""
    meaning_zh: str = ""
    example: str = ""
    lesson_id: int | None = None
    sentence_id: int | None = None
    timestamp_sec: int = 0
    auto_review: bool = False


class VocabularyPatch(BaseModel):
    word: str | None = None
    phonetic: str | None = None
    meaning_zh: str | None = None
    example: str | None = None
    lesson_id: int | None = None
    sentence_id: int | None = None
    timestamp_sec: int | None = None


class PhraseOut(ORMModel):
    id: int
    text: str
    meaning_zh: str = ""
    example: str = ""
    lesson_id: int | None = None
    sentence_id: int | None = None
    timestamp_sec: int = 0
    created_at: datetime
    review: ReviewState | None = None


class PhraseIn(BaseModel):
    text: str
    meaning_zh: str = ""
    example: str = ""
    lesson_id: int | None = None
    sentence_id: int | None = None
    timestamp_sec: int = 0


class PhrasePatch(BaseModel):
    text: str | None = None
    meaning_zh: str | None = None
    example: str | None = None
    lesson_id: int | None = None
    sentence_id: int | None = None
    timestamp_sec: int | None = None


class PatternOut(ORMModel):
    id: int
    pattern: str
    examples: list[str] = []
    meaning_zh: str = ""
    created_at: datetime
    review: ReviewState | None = None


class PatternIn(BaseModel):
    pattern: str
    examples: list[str] = []
    meaning_zh: str = ""


class PatternPatch(BaseModel):
    pattern: str | None = None
    examples: list[str] | None = None
    meaning_zh: str | None = None


class KnowledgeCounts(BaseModel):
    vocabulary: int = 0
    phrase: int = 0
    pattern: int = 0


class DictForm(BaseModel):
    label: str
    word: str


class DictionaryOut(BaseModel):
    query: str
    found: bool
    source: str = "miss"
    word: str = ""
    phonetic: str = ""
    meaning_zh: str = ""
    lemma: str = ""
    forms: list[DictForm] = []


# ---------- statistics ----------
class SummaryOut(BaseModel):
    learning_days: int = 0
    streak_days: int = 0
    total_seconds: int = 0
    seconds_listening: int = 0
    seconds_speaking: int = 0
    seconds_shadowing: int = 0
    lessons_completed: int = 0
    lessons_total: int = 0
    sentences_mastered: int = 0
    sentences_studied: int = 0
    vocabulary_count: int = 0
    dictation_sessions: int = 0
    dictation_avg_score: float = 0.0
    recordings_count: int = 0
    shadowing_sessions: int = 0
    reviews_due: int = 0
    current_level: str = ""
    current_lesson: str = ""
    current_lesson_id: int | None = None
    resume_position_ms: int = 0
    resume_sentence_num: int | None = None
    resume_sentence_total: int | None = None
    today_seconds: int = 0
    daily_goal_minutes: int = 20
    today_goal_pct: float = 0.0
    sentences_passed: int = 0
    streak_freeze_count: int = 0
    streak_protected_day: str | None = None
    streak_at_risk: bool = False
    xp_total: int = 0
    xp_today: int = 0
    tasks_done: int = 0


class GoalIn(BaseModel):
    daily_goal_minutes: int


class DailyOut(BaseModel):
    day: date
    seconds_listening: int
    seconds_speaking: int
    seconds_shadowing: int
    sentences_studied: int
    recordings_count: int
    reviews_done: int


class DictationLessonOut(BaseModel):
    """一课的听写正确率：每句取最好的一次，再按课平均（升级计划 2.4）。"""

    lesson_id: int
    lesson_title: str
    sentences_practiced: int
    sentences_total: int
    accuracy: float


class AbilityOut(BaseModel):
    """一个能力维度。score 为 None 表示统计窗口内没有数据点，前端显示引导而非 0 分。"""

    key: str
    label: str
    score: float | None
    sample: int
    detail: str
    hint: str


class WeakSpotOut(BaseModel):
    kind: str
    label: str
    count: int
    sentence_id: int
    lesson_id: int


class ImprovedSentenceOut(BaseModel):
    sentence_id: int
    lesson_id: int
    text_en: str
    first_score: int
    last_score: int
    delta: int
    attempts: int


class AbilitiesOut(BaseModel):
    """成长页四维能力区（升级计划 2.6）。"""

    dimensions: list[AbilityOut]
    weak_spots: list[WeakSpotOut]
    most_improved: ImprovedSentenceOut | None


# ---------- badges ----------
class BadgeOut(BaseModel):
    """一枚徽章。earned=True 时 value/target 只是当前指标，不参与展示进度。"""

    key: str
    category: str
    label: str
    icon: str
    detail: str
    value: float
    target: float
    unit: str
    earned: bool
    earned_at: datetime | None = None


class BadgeGroupOut(BaseModel):
    key: str
    label: str
    badges: list[BadgeOut] = []


class BadgesOut(BaseModel):
    """成长页徽章墙（升级计划 4.2）。newly_unlocked 只在这一次请求里出现。"""

    groups: list[BadgeGroupOut]
    earned_count: int
    total_count: int
    newly_unlocked: list[BadgeOut] = []


# ---------- league ----------
class LeagueTierOut(BaseModel):
    index: int
    key: str
    label: str
    icon: str
    promote_xp: int | None


class LeagueMemberOut(BaseModel):
    """同组的一名成员。计划要求「仅好友/同组可见」，所以只有榜上这几项，不带别的档案。"""

    user_id: int
    name: str
    xp: int
    passes: int
    tier: int
    rank: int
    is_me: bool


class LeagueWeekOut(BaseModel):
    """一个已结算周的成绩。rank=None 只在花名册空到分不出组时出现，正常不会发生。"""

    week_start: date
    xp: int
    passes: int
    rank: int | None
    group_size: int
    tier_start: int
    tier_end: int
    promoted: bool
    demoted: bool
    change_note: str


class LeagueOut(BaseModel):
    """联赛页（升级计划 4.1）。GET 本身就是结算：这次补结算的周在 newly_settled 里出现一次。"""

    tier: int
    tiers: list[LeagueTierOut]
    # 本周至少这么多人挣到 XP，"排第 1" 才算升段成绩
    min_rank_group: int
    week_start: date
    week_end: date
    days_left: int
    group_size: int
    # 本周真挣到 XP 的组员数：名次这条升段路看的是它，不是 group_size
    active_members: int
    my_rank: int
    my_xp: int
    my_passes: int
    members: list[LeagueMemberOut]
    history: list[LeagueWeekOut]
    newly_settled: list[LeagueWeekOut] = []


class ScanSummary(BaseModel):
    files: int
    media_new: int
    media_updated: int
    skipped: int
    sentences: int
    courses: int = 0
    lessons: int = 0


class ScanStatus(BaseModel):
    started: bool = False
    running: bool = False
    started_at: str | None = None
    finished_at: str | None = None
    result: ScanSummary | None = None
    error: str | None = None


# ---------- onboarding ----------
class OnboardingSample(BaseModel):
    sentence_id: int
    lesson_id: int
    text_en: str
    start_ms: int
    end_ms: int


class OnboardingStartOut(BaseModel):
    level_id: int
    level_name: str
    level_order: int
    lesson_id: int
    lesson_title: str
    samples: list[OnboardingSample] = []


class OnboardingFinishIn(BaseModel):
    goal: str = Field(pattern="^(daily_conversation|media_shadowing|exam)$")
    avg_score: float | None = Field(default=None, ge=0, le=100)
    level_id: int | None = None


class OnboardingOut(BaseModel):
    goal: str
    level_id: int
    level_name: str
    lesson_id: int
    lesson_title: str


class NorthStarGuardrails(BaseModel):
    speaking_sentences_week: int
    speaking_target_week: int = 12
    speaking_ratio: float
    srs_due_today: int
    srs_done_today: int
    srs_clear_rate: float
    vocab_week_count: int
    vocab_target_week: int = 15


class DailyMissionSentence(BaseModel):
    id: int
    order: int
    text_en: str
    text_zh: str | None = None
    start_ms: int
    end_ms: int
    has_output: bool = False
    in_srs: bool = False
    mastered: bool = False


class DailyMissionOut(BaseModel):
    target: int = 5
    done_today: int = 0
    lesson_id: int | None = None
    lesson_title: str = ""
    course_title: str = ""
    sentences: list[DailyMissionSentence] = []


class NorthStarOut(BaseModel):
    weekly_target: int = 35
    weekly_mastered: int = 0
    weekly_output_only: int = 0
    week_start: str
    week_end: str
    total_mastered: int = 0
    six_month_target: int = 900
    streak_days: int = 0
    guardrails: NorthStarGuardrails
    daily_mission: DailyMissionOut
