// Types aligned with backend/app/schemas.py

export interface User {
  id: number;
  username: string;
  display_name: string;
  role: string;
  goal?: string;
  onboarded_at?: string | null;
}

export interface TokenOut {
  access_token: string;
  token_type: string;
  user: User;
}

export interface CourseBrief {
  id: number;
  title: string;
  description: string;
  order: number;
  lesson_count: number;
  completed_count: number;
  sentence_count: number;
  passed_count: number;
  cover_lesson_id?: number | null;
  duration_ms: number;
}

export interface Level {
  id: number;
  order: number;
  name: string;
  description: string;
  eta?: string;
  preview?: string;
  courses: CourseBrief[];
}

export type LearningGoal = "daily_conversation" | "media_shadowing" | "exam";

export interface OnboardingSample {
  sentence_id: number;
  lesson_id: number;
  text_en: string;
  start_ms: number;
  end_ms: number;
}

export interface OnboardingStart {
  level_id: number;
  level_name: string;
  level_order: number;
  lesson_id: number;
  lesson_title: string;
  samples: OnboardingSample[];
}

export interface OnboardingResult {
  goal: string;
  level_id: number;
  level_name: string;
  lesson_id: number;
  lesson_title: string;
}

export type MediaKind = "video" | "audio" | "subtitle";

export interface Media {
  id: number;
  kind: MediaKind | string;
  source_path: string;
  url: string;
  playback_url?: string | null;
  mime_type: string;
  duration_ms: number;
  width?: number | null;
  height?: number | null;
  audio_tracks: number;
  subtitle_format?: string | null;
  related_media_id?: number | null;
  note: string;
}

export interface LessonBrief {
  id: number;
  title: string;
  order: number;
  sentence_count: number;
  passed_count: number;
  state: string; // new | learning | completed
  last_position_ms: number;
  primary_media?: Media | null;
}

export interface Course {
  id: number;
  title: string;
  description: string;
  level_id: number;
  level_name: string;
  lessons: LessonBrief[];
}

export interface Sentence {
  id: number;
  order: number;
  segment_id: number;
  start_ms: number;
  end_ms: number;
  text_en: string;
  text_zh?: string | null;
}

export interface SentenceProgress {
  sentence_id: number;
  listen_count: number;
  repeat_count: number;
  shadow_count: number;
  dictation_count: number;
  dictation_score?: number | null;
  shadow_score?: number | null; // best 0-100 shadowing score
  passed: boolean; // shadowing pass gate cleared
  mastery: number; // 0-5
}

export interface LessonDetail {
  id: number;
  title: string;
  course_id: number;
  course_title: string;
  level_name: string;
  media: Media[];
  sentences: Sentence[];
  state: string;
  last_position_ms: number;
  sentence_progress: SentenceProgress[];
  prev_lesson_id?: number | null;
  next_lesson_id?: number | null;
}

export type Activity =
  | "listening"
  | "repeat"
  | "shadowing"
  | "dictation"
  | "review"
  | "reading";

export interface Recording {
  id: number;
  sentence_id?: number | null;
  lesson_id?: number | null;
  activity: string;
  duration_ms: number;
  size_bytes: number;
  stream_url: string;
  created_at: string;
}

export interface ReviewItem {
  id: number;
  item_type: string; // sentence | vocabulary | phrase | pattern
  item_id: number;
  state: string; // new | learning | familiar | mastered
  review_count: number;
  mastery_score: number;
  next_review_at?: string | null;
  preview: string;
  stability?: number | null;
  difficulty?: number | null;
  lapses?: number;
  last_grade?: string | null;
}

export interface ReviewForecast {
  due_today: number;
  due_tomorrow: number;
  total_active: number;
}

export interface ReviewState {
  in_review: boolean;
  state: string; // new | learning | familiar | mastered
  review_count: number;
  mastery_score: number;
  next_review_at?: string | null;
}

export interface Vocabulary {
  id: number;
  word: string;
  phonetic: string;
  meaning_zh: string;
  example: string;
  lesson_id?: number | null;
  sentence_id?: number | null;
  timestamp_sec?: number;
  created_at: string;
  review?: ReviewState | null;
}

/** One offline ECDICT hit backing the selection word card. */
export interface DictHit {
  query: string;
  found: boolean;
  source: "exact" | "lemma" | "miss";
  word: string;
  phonetic: string;
  meaning_zh: string;
  lemma: string;
  forms: { label: string; word: string }[];
}

export interface Phrase {
  id: number;
  text: string;
  meaning_zh: string;
  example: string;
  lesson_id?: number | null;
  sentence_id?: number | null;
  timestamp_sec?: number;
  created_at: string;
  review?: ReviewState | null;
}

export interface SentencePattern {
  id: number;
  pattern: string;
  examples: string[];
  meaning_zh: string;
  created_at: string;
  review?: ReviewState | null;
}

export interface KnowledgeCounts {
  vocabulary: number;
  phrase: number;
  pattern: number;
}

export type ReviewQuality = "again" | "hard" | "good" | "easy";

// ---------- shadowing scores ----------
export interface ShadowScore {
  id: number;
  sentence_id: number;
  total: number;
  coverage: number;
  timing: number;
  pause: number;
  pron: number;
  passed: boolean;
  engine: string;
  created_at: string;
}

// ---------- gamification ----------
export interface DailyTask {
  key: "shadow_pass" | "dictation" | "review_clear" | string;
  label: string;
  progress: number;
  target: number;
  xp: number;
  done: boolean;
}

export interface Today {
  tasks: DailyTask[];
  tasks_done: number;
  xp_today: number;
  xp_total: number;
  streak_days: number;
  streak_freeze_count: number;
  streak_protected_day?: string | null;
  streak_at_risk: boolean;
  reviews_due: number;
  pass_threshold: number;
  freeze_max: number;
  freeze_cost_xp: number;
}

export interface Summary {
  learning_days: number;
  streak_days: number;
  total_seconds: number;
  seconds_listening: number;
  seconds_speaking: number;
  seconds_shadowing: number;
  lessons_completed: number;
  lessons_total: number;
  sentences_mastered: number;
  sentences_studied: number;
  vocabulary_count: number;
  dictation_sessions: number;
  dictation_avg_score: number;
  recordings_count: number;
  shadowing_sessions: number;
  reviews_due: number;
  sentences_passed: number;
  streak_freeze_count: number;
  streak_protected_day?: string | null;
  streak_at_risk: boolean;
  xp_total: number;
  xp_today: number;
  tasks_done: number;
  current_level: string;
  current_lesson: string;
  current_lesson_id?: number | null;
  resume_position_ms: number;
  resume_sentence_num?: number | null;
  resume_sentence_total?: number | null;
  today_seconds: number;
  daily_goal_minutes: number;
  today_goal_pct: number;
}

export interface DailyStat {
  day: string;
  seconds_listening: number;
  seconds_speaking: number;
  seconds_shadowing: number;
  sentences_studied: number;
  recordings_count: number;
  reviews_done: number;
}

/** 一课的听写正确率（升级计划 2.4 的成长页指标）。 */
export interface DictationLesson {
  lesson_id: number;
  lesson_title: string;
  sentences_practiced: number;
  sentences_total: number;
  accuracy: number;
}

/** score 为 null 表示统计窗口内没有数据点，此时展示 hint 引导而不是 0 分。 */
export interface Ability {
  key: "pronunciation" | "fluency" | "vocabulary" | "consistency";
  label: string;
  score: number | null;
  sample: number;
  detail: string;
  hint: string;
}

export interface WeakSpot {
  kind: string;
  label: string;
  count: number;
  sentence_id: number;
  lesson_id: number;
}

export interface ImprovedSentence {
  sentence_id: number;
  lesson_id: number;
  text_en: string;
  first_score: number;
  last_score: number;
  delta: number;
  attempts: number;
}

export interface Abilities {
  dimensions: Ability[];
  weak_spots: WeakSpot[];
  most_improved: ImprovedSentence | null;
}

// ---------- badges（升级计划 4.2）----------
export interface Badge {
  key: string;
  category: "consistency" | "ability" | "challenge";
  label: string;
  icon: string;
  detail: string;
  value: number;
  target: number;
  unit: string;
  earned: boolean;
  earned_at: string | null;
}

export interface BadgeGroup {
  key: Badge["category"];
  label: string;
  badges: Badge[];
}

export interface Badges {
  groups: BadgeGroup[];
  earned_count: number;
  total_count: number;
  newly_unlocked: Badge[];
}

// ---------- 周联赛（升级计划 4.1）----------
export interface LeagueTier {
  index: number;
  key: string;
  label: string;
  icon: string;
  /** 本周 XP 到这个数就升一段；null 表示已是顶级段位 */
  promote_xp: number | null;
}

export interface LeagueMember {
  user_id: number;
  name: string;
  xp: number;
  passes: number;
  tier: number;
  rank: number;
  is_me: boolean;
}

export interface LeagueWeek {
  week_start: string;
  xp: number;
  passes: number;
  rank: number | null;
  group_size: number;
  tier_start: number;
  tier_end: number;
  promoted: boolean;
  demoted: boolean;
  change_note: string;
}

export interface League {
  tier: number;
  tiers: LeagueTier[];
  min_rank_group: number;
  week_start: string;
  week_end: string;
  days_left: number;
  group_size: number;
  /** 本周真挣到 XP 的组员数：名次这条升段路看它，不看 group_size。 */
  active_members: number;
  my_rank: number;
  my_xp: number;
  my_passes: number;
  members: LeagueMember[];
  history: LeagueWeek[];
  newly_settled: LeagueWeek[];
}


// ---------- 北极星指标（P0 架构升级）----------
export interface NorthStarGuardrails {
  speaking_sentences_week: number;
  speaking_target_week: number;
  speaking_ratio: number;
  srs_due_today: number;
  srs_done_today: number;
  srs_clear_rate: number;
  vocab_week_count: number;
  vocab_target_week: number;
}

export interface DailyMissionSentence {
  id: number;
  order: number;
  text_en: string;
  text_zh: string | null;
  start_ms: number;
  end_ms: number;
  has_output: boolean;
  in_srs: boolean;
  mastered: boolean;
}

export interface DailyMission {
  target: number;
  done_today: number;
  lesson_id: number | null;
  lesson_title: string;
  course_title: string;
  sentences: DailyMissionSentence[];
}

export interface NorthStar {
  weekly_target: number;
  weekly_mastered: number;
  weekly_output_only: number;
  week_start: string;
  week_end: string;
  total_mastered: number;
  six_month_target: number;
  streak_days: number;
  guardrails: NorthStarGuardrails;
  daily_mission: DailyMission;
}
