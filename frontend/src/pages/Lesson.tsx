import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "../components/Toast";
import Skeleton from "../components/Skeleton";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  downloadLessonOffline,
  getCourse,
  getLesson,
  removeOfflineLesson,
  reportLessonProgress,
  reportSentenceProgress,
} from "../api";
import type { CancelToken, OfflineProgress } from "../api";
import type { LessonBrief, LessonDetail, Sentence } from "../types";
import { formatBytes, offlineRecord, requestPersistentStorage, type OfflineLesson } from "../utils/offlineLibrary";
import { pickAudioMedia, pickVideoMedia, playUrl, sentenceIndexAt } from "../utils/media";
import { fmtMs, STATE_COLOR, STATE_LABEL } from "../utils/format";
import { intensiveAction } from "../utils/intensive";
import { motionReduced } from "../utils/motion";
import type { AbRegion, IntensiveMode } from "../utils/intensive";
import MasteryDots from "../components/MasteryDots";
import Sheet from "../components/Sheet";
import StatusDot, { type SentenceState } from "../components/StatusDot";
import WordCard from "../components/WordCard";
import WordText from "../components/WordText";
import { usePersistentState } from "../hooks/usePersistentState";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useHotkeys } from "../hooks/useHotkeys";
import ShortcutHelp, { ShortcutHint, type Shortcut } from "../components/ShortcutHelp";

type PlayerMode = "video" | "audio";
type SubtitleMode = "en" | "zh" | "off";
/** 字幕三档字号（升级计划 5.6）：值就是 tokens.css 里的 --subtitle-*。 */
type SubtitleSize = "sm" | "md" | "lg";
const SUBTITLE_SIZES: [SubtitleSize, string][] = [
  ["sm", "A−"],
  ["md", "A"],
  ["lg", "A+"],
];
const RATES = [0.5, 0.75, 1.0, 1.25];
const GAPS = [0.5, 1, 2];
const INTENSIVE_LABEL: Record<IntensiveMode, string> = {
  none: "连续",
  loop: "单句",
  ab: "A-B",
  auto: "逐句",
};
const INTENSIVE_MODES: IntensiveMode[] = ["none", "loop", "ab", "auto"];
const INTENSIVE_HINT: Record<IntensiveMode, string> = {
  none: "连续播放",
  loop: "单句循环：反复播当前句",
  ab: "A-B 复读：在标记的区段内循环",
  auto: "逐句自动：播完一句停下，休息后跳下一句",
};
const PLAYER_SHORTCUTS: Shortcut[] = [
  { keys: ["空格"], what: "播放 / 暂停" },
  { keys: ["←", "→"], what: "上一句 / 下一句" },
  { keys: ["R"], what: "重听当前句" },
  { keys: ["Enter"], what: "带着当前句去跟读" },
  { keys: ["?"], what: "打开/关闭这张表" },
];

/** 盲听时句表用点位占位，不暴露任何文本 */
const BLIND_MASK = "••••••••••••••••";

export default function Lesson() {
  const { id } = useParams<{ id: string }>();
  const lessonId = Number(id);

  const [lesson, setLesson] = useState<LessonDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<PlayerMode>("video");
  const [subtitleMode, setSubtitleMode] = useState<SubtitleMode>("en");
  const [subSize, setSubSize] = usePersistentState<SubtitleSize>("ls100.subtitle.size", "md");
  const [playing, setPlaying] = useState(false);
  const [timeMs, setTimeMs] = useState(0);
  const [intensive, setIntensive] = usePersistentState<IntensiveMode>(
    "ls100.intensive.mode",
    "none"
  );
  const [gapSec, setGapSec] = usePersistentState<number>("ls100.intensive.gap", 1);
  const [blind, setBlind] = usePersistentState<boolean>("ls100.intensive.blind", false);
  const [ab, setAb] = usePersistentState<AbRegion | null>("ls100.intensive.ab", null);
  const [rate, setRate] = useState(1.0);
  const [volume, setVolume] = useState(1);
  const [resumePrompt, setResumePrompt] = useState<number | null>(null);
  const [selWord, setSelWord] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [cardWord, setCardWord] = useState<string | null>(null);
  // 离线预下载（升级计划 3.4）：只缓存句子原音，视频画面太大不手机友好
  const [offline, setOffline] = useState<OfflineLesson | null>(() => offlineRecord(lessonId));
  const [offlineProgress, setOfflineProgress] = useState<OfflineProgress | null>(null);
  const [offlineNote, setOfflineNote] = useState<string | null>(null);
  const offlineCancel = useRef<CancelToken | null>(null);

  // 响应式三档（升级计划 5.5）：<768 单栏 + 底部拇指区；768–1023 句表收成右侧抽屉；≥1024 导航/内容/句表三栏
  const isMobile = useMediaQuery("(max-width: 767px)");
  const isWide = useMediaQuery("(min-width: 1024px)");
  const isDesktop = useMediaQuery("(min-width: 1280px)");
  const isTablet = !isMobile && !isWide;
  const [listOpen, setListOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [courseNav, setCourseNav] = useState<{ courseId: number; items: LessonBrief[] } | null>(null);

  // ?t=<sec>&sentence=<id> from a vocabulary card jumps straight to that moment
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const jumpSec = Number(searchParams.get("t"));
  const jumpSentence = Number(searchParams.get("sentence"));
  const missionIds = (searchParams.get("mission") || "")
    .split(",")
    .map((x) => Number(x))
    .filter((n) => Number.isFinite(n) && n > 0);
  const inMission = missionIds.length > 0;

  const mediaRef = useRef<HTMLVideoElement>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const reportedLearningRef = useRef(false);
  const watchRef = useRef<{ idx: number; reported: boolean } | null>(null);
  const lastProgressReportRef = useRef(0);
  const autoTimerRef = useRef<number | null>(null);
  const autoParkedRef = useRef<number | null>(null);
  // 单句循环时锁定目标句 ID，防止播放越界或句间空隙时在“本句/下一句”间反复横跳
  const loopSentenceIdRef = useRef<number | null>(null);
  // 句表跟随（升级计划 5.2）：手动滚 3 秒后再回到跟随当前句
  const activeIdxRef = useRef(-1);
  const followingRef = useRef(true);
  const followTimerRef = useRef<number | null>(null);
  /** 自己发起的滚动会连着触发 onScroll，这段时间窗内不判定成「用户手动滚动」 */
  const selfScrollUntilRef = useRef(0);

  // A-B 区段按课时存放：换课就不再是本页的区段
  const abRegion = ab && ab.lessonId === lessonId ? ab : null;

  function clearAuto() {
    if (autoTimerRef.current != null) {
      window.clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
  }

  useEffect(() => {
    getLesson(lessonId)
      .then((data) => {
        setLesson(data);
        const audio = pickAudioMedia(data);
        const video = pickVideoMedia(data);
        if (!video && audio) setMode("audio");
        const jumped = data.sentences.find((s) => s.id === jumpSentence);
        if (inMission) {
          setIntensive("loop");
        }
        if (jumped) {
          loopSentenceIdRef.current = jumped.id;
          pendingSeekRef.current = Math.max(0, jumped.start_ms - 20);
        } else if (Number.isFinite(jumpSec) && jumpSec > 0) {
          pendingSeekRef.current = jumpSec * 1000;
        }
        if (pendingSeekRef.current != null) setResumePrompt(null);
        else if (data.last_position_ms > 5000) setResumePrompt(data.last_position_ms);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"));
  }, [lessonId]);

  // 换课时要重新对账：离线库是按课时记账的
  useEffect(() => {
    setOffline(offlineRecord(lessonId));
    setOfflineNote(null);
  }, [lessonId]);

  // 桌面三栏的「导航」列要列出同课程的所有课时；手机上不多打这一次接口
  useEffect(() => {
    if (!isWide || !lesson) return;
    if (courseNav?.courseId === lesson.course_id) return;
    let alive = true;
    const courseId = lesson.course_id;
    getCourse(courseId)
      .then((c) => alive && setCourseNav({ courseId, items: c.lessons }))
      .catch(() => {
        /* 导航列拿不到就退回两栏，不打断播放 */
      });
    return () => {
      alive = false;
    };
  }, [isWide, lesson, courseNav]);

  const videoMedia = lesson ? pickVideoMedia(lesson) : undefined;
  const audioMedia = lesson ? pickAudioMedia(lesson) : undefined;
  const src =
    mode === "video"
      ? (videoMedia ? playUrl(videoMedia) : audioMedia ? playUrl(audioMedia) : "")
      : (audioMedia ? playUrl(audioMedia) : videoMedia ? playUrl(videoMedia) : "");

  const sentences: Sentence[] = lesson?.sentences ?? [];
  const progressMap = useMemo(() => {
    const m = new Map<number, number>();
    lesson?.sentence_progress.forEach((p) => m.set(p.sentence_id, p.mastery));
    return m;
  }, [lesson]);
  const stateMap = useMemo(() => {
    const m = new Map<number, SentenceState>();
    lesson?.sentence_progress.forEach((p) => m.set(p.sentence_id, p.passed ? "passed" : "touched"));
    return m;
  }, [lesson]);
  const passedCount = sentences.filter((s) => stateMap.get(s.id) === "passed").length;

  const activeIdx = useMemo(() => {
    if (sentences.length === 0) return -1;
    const idx = sentenceIndexAt(sentences, timeMs);
    if (idx >= 0) return idx;
    // in a gap: upcoming sentence if within 2s, else previous
    for (let i = 0; i < sentences.length; i++) {
      if (timeMs < sentences[i].start_ms) {
        return sentences[i].start_ms - timeMs < 2000 ? i : Math.max(0, i - 1);
      }
    }
    return sentences.length - 1;
  }, [sentences, timeMs]);

  const reportListening = useCallback(
    (idx: number) => {
      const s = sentences[idx];
      if (!s) return;
      reportSentenceProgress({
        sentence_id: s.id,
        lesson_id: lessonId,
        activity: "listening",
        duration_ms: Math.max(0, s.end_ms - s.start_ms),
      }).catch(() => undefined);
    },
    [sentences, lessonId]
  );

  // ---- playback position polling: subtitles, loop, listening report ----
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      const el = mediaRef.current;
      if (!el) return;
      const t = el.currentTime * 1000;

      // 精听判定（单句循环 / A-B 复读 / 逐句自动）统一走纯函数，便于离线跑判定表
      let targetSentence = activeIdx >= 0 ? sentences[activeIdx] ?? null : null;
      let targetIdx = activeIdx;
      if (intensive === "loop") {
        if (loopSentenceIdRef.current != null) {
          const pinnedIdx = sentences.findIndex((s) => s.id === loopSentenceIdRef.current);
          if (pinnedIdx >= 0) {
            targetSentence = sentences[pinnedIdx];
            targetIdx = pinnedIdx;
          }
        } else if (targetSentence) {
          loopSentenceIdRef.current = targetSentence.id;
        }
      }

      const { action, parkedId } = intensiveAction({
        tMs: t,
        mode: intensive,
        sentence: targetSentence,
        ab: abRegion,
        parkedId: autoParkedRef.current,
      });
      autoParkedRef.current = parkedId;

      if (action.kind === "seek") {
        el.currentTime = action.toMs / 1000;
        setTimeMs(action.toMs);
        if (action.markWatch) watchRef.current = { idx: targetIdx, reported: false };
        return;
      }

      if (action.kind === "park") {
        el.pause();
        el.currentTime = action.atMs / 1000;
        reportListening(activeIdx);
        watchRef.current = null;
        if (activeIdx + 1 < sentences.length) {
          const next = activeIdx + 1;
          autoTimerRef.current = window.setTimeout(() => {
            autoTimerRef.current = null;
            seekToSentence(next);
            mediaRef.current?.play().catch(() => undefined);
          }, gapSec * 1000);
        }
        return;
      }

      setTimeMs(t);

      // full-sentence listening report
      const exact = sentenceIndexAt(sentences, t);
      const w = watchRef.current;
      if (exact >= 0) {
        if (!w || w.idx !== exact) {
          // finished previous sentence naturally → report it
          if (w && !w.reported && t >= sentences[w.idx].end_ms - 300) {
            reportListening(w.idx);
          }
          watchRef.current = { idx: exact, reported: false };
        }
      } else if (w && !w.reported) {
        const s = sentences[w.idx];
        if (t >= s.end_ms || t < s.start_ms - 1000) {
          reportListening(w.idx);
          w.reported = true;
        }
      }

      // throttled lesson progress (every 10s)
      const now = Date.now();
      if (now - lastProgressReportRef.current > 10000) {
        lastProgressReportRef.current = now;
        reportLessonProgress(lessonId, { position_ms: Math.round(t) }).catch(() => undefined);
      }
    }, 120);
    return () => window.clearInterval(timer);
  }, [playing, intensive, abRegion, gapSec, activeIdx, sentences, lessonId, reportListening]);

  // 切走逐句模式或离开本页，别把排好队的自动跳句留在定时器里
  useEffect(() => {
    if (intensive !== "auto") clearAuto();
    return () => clearAuto();
  }, [intensive]);

  // —— 句表：固定行高 → 可以只渲染视口里的十几行（228+ 句不再卡顿）——
  const showZhInList = !blind && subtitleMode === "zh" && sentences.some((s) => s.text_zh);
  // 行高必须是算出来的（虚拟滚动按 index × rowH 定位，靠量测会把当前句推出视口）：
  // 外框下间距 2 + 卡内上下 16 + 状态行 20 + 英文两行 58.4 + 中文一行 22 + 精听入口
  // （方案 A 句表排版：英文 .sentence-en 17px/1.6，两行 = 17×1.6×2 + 上间距 4 = 58.4；
  //   中文 .sentence-zh 13px/20px，一行 = 20 + 上间距 2 = 22。改 index.css 字号必须同步改这里）
  const rowH = 2 + 16 + 20 + 58.4 + (showZhInList ? 22 : 0) + 6 + (isMobile ? 48 : 40);
  const OVERSCAN = 6;
  const [listScroll, setListScroll] = useState(0);
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const [listHeight, setListHeight] = useState(0);

  useEffect(() => {
    if (!listEl) return;
    const ro = new ResizeObserver(() => setListHeight(listEl.clientHeight));
    ro.observe(listEl);
    setListHeight(listEl.clientHeight);
    return () => ro.disconnect();
  }, [listEl]);

  function centerOnIndex(idx: number) {
    const el = listEl;
    if (!el || idx < 0) return;
    const top = Math.max(0, idx * rowH - (el.clientHeight - rowH) / 2);
    // 自己发起的滚动不能算「用户手动滚动」，否则 smooth 滚动中途会把跟随关掉
    selfScrollUntilRef.current = performance.now() + 500;
    el.scrollTo({ top, behavior: motionReduced() ? "auto" : "smooth" });
  }

  useEffect(() => {
    activeIdxRef.current = activeIdx;
    if (activeIdx < 0) return;
    if (followingRef.current) centerOnIndex(activeIdx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIdx, rowH]);

  useEffect(() => {
    const t = followTimerRef.current;
    return () => {
      if (t != null) window.clearTimeout(t);
    };
  }, []);

  function onListScroll() {
    const el = listEl;
    if (!el) return;
    setListScroll(el.scrollTop);
    if (performance.now() < selfScrollUntilRef.current) return;
    followingRef.current = false;
    if (followTimerRef.current != null) window.clearTimeout(followTimerRef.current);
    followTimerRef.current = window.setTimeout(() => {
      followingRef.current = true;
      centerOnIndex(activeIdxRef.current);
    }, 3000);
  }

  const winRange = useMemo(() => {
    const view = listHeight > 0 ? listHeight : 520;
    const first = Math.max(0, Math.floor(listScroll / rowH) - OVERSCAN);
    const last = Math.min(sentences.length, first + Math.ceil(view / rowH) + OVERSCAN * 2);
    return { first, last, padTop: first * rowH, padBottom: Math.max(0, (sentences.length - last) * rowH) };
  }, [listScroll, listHeight, rowH, sentences.length]);

  // apply rate/volume
  useEffect(() => {
    if (mediaRef.current) mediaRef.current.playbackRate = rate;
  }, [rate, src]);
  useEffect(() => {
    if (mediaRef.current) mediaRef.current.volume = volume;
  }, [volume]);

  function togglePlay() {
    const el = mediaRef.current;
    if (!el) return;
    clearAuto();
    if (el.paused) {
      el.play().catch(() => undefined);
      if (!reportedLearningRef.current && lesson && lesson.state === "new") {
        reportedLearningRef.current = true;
        reportLessonProgress(lessonId, { state: "learning" }).catch(() => undefined);
      }
    } else {
      el.pause();
      reportLessonProgress(lessonId, { position_ms: Math.round(el.currentTime * 1000) }).catch(
        () => undefined
      );
    }
  }

  /** Word selection inside the subtitle overlay opens the vocabulary card. */
  function onSelectSubtitle() {
    const sel = window.getSelection()?.toString().trim() ?? "";
    setSelWord(sel && sel.length <= 60 && !sel.includes("\n") ? sel : null);
  }

  function seekToSentence(idx: number) {
    const el = mediaRef.current;
    const s = sentences[idx];
    if (!el || !s) return;
    clearAuto();
    loopSentenceIdRef.current = s.id;
    el.currentTime = Math.max(0, s.start_ms / 1000 - 0.02);
    setTimeMs(s.start_ms);
    watchRef.current = null;
  }

  function stepSentence(delta: number) {
    let target = activeIdx + delta;
    if (target < 0) target = 0;
    if (target >= sentences.length) target = sentences.length - 1;
    seekToSentence(target);
  }

  /** 四种精听控制互斥；再点当前项回到连续播放（升级计划 3.3）。 */
  function pickIntensive(next: IntensiveMode) {
    if (next === "loop") {
      const cur = activeIdx >= 0 ? sentences[activeIdx] : undefined;
      if (cur) loopSentenceIdRef.current = cur.id;
    } else {
      loopSentenceIdRef.current = null;
    }
    if (next === "ab" && (abRegion === null || abRegion.b === null)) {
      const el = mediaRef.current;
      setAb({ lessonId, a: Math.round((el?.currentTime ?? 0) * 1000), b: null });
      setIntensive("ab");
      return;
    }
    setIntensive(next === intensive ? "none" : next);
  }

  /** 一次点击落一个点：无区段→A，有 A 无 B→B，已完整→重新起 A。 */
  function markAbPoint() {
    const el = mediaRef.current;
    if (!el) return;
    const t = Math.round(el.currentTime * 1000);
    if (abRegion === null || abRegion.b !== null) {
      setAb({ lessonId, a: t, b: null });
      return;
    }
    if (t <= abRegion.a) {
      setAb({ ...abRegion, a: t });
      return;
    }
    setAb({ ...abRegion, b: t });
    el.currentTime = abRegion.a / 1000;
  }

  function replaySentence() {
    if (activeIdx < 0) return;
    seekToSentence(activeIdx);
    const el = mediaRef.current;
    if (el?.paused) el.play().catch(() => undefined);
  }

  /** Enter = 把当前句交给跟读页（升级计划 5.6 的快捷键口径）。 */
  function startTraining() {
    const sentence = activeIdx >= 0 ? sentences[activeIdx] : undefined;
    if (sentence) navigate(`/lesson/${lessonId}/train/${sentence.id}`);
  }

  /** 整课原音进离线库：断网后精听、跟读评分、通勤连播都还能跑。 */
  async function startOfflineDownload() {
    setOfflineNote(null);
    await requestPersistentStorage();
    const token: CancelToken = { cancelled: false };
    offlineCancel.current = token;
    setOfflineProgress({ done: 0, total: sentences.length, bytes: 0 });
    try {
      const saved = await downloadLessonOffline(lessonId, setOfflineProgress, token);
      if (saved) setOffline(saved);
    } catch (e) {
      setOfflineNote(e instanceof Error ? e.message : "下载中断");
    } finally {
      offlineCancel.current = null;
      setOfflineProgress(null);
    }
  }

  async function clearOfflineDownload() {
    if (offlineCancel.current) {
      offlineCancel.current.cancelled = true;
      return;
    }
    await removeOfflineLesson(lessonId);
    setOffline(null);
  }

  function onLoadedMetadata() {
    const el = mediaRef.current;
    if (!el) return;
    el.playbackRate = rate;
    el.volume = volume;
    if (pendingSeekRef.current != null) {
      el.currentTime = pendingSeekRef.current / 1000;
      setTimeMs(pendingSeekRef.current);
      pendingSeekRef.current = null;
    }
  }

  function switchMode(next: PlayerMode) {
    const el = mediaRef.current;
    if (el) pendingSeekRef.current = Math.round(el.currentTime * 1000);
    setMode(next);
  }

  function onEnded() {
    const w = watchRef.current;
    if (w && !w.reported) reportListening(w.idx);
    watchRef.current = null;
    reportLessonProgress(lessonId, { state: "completed" }).catch(() => undefined);
  }

  useHotkeys(
    {
      " ": togglePlay,
      ArrowLeft: () => stepSentence(-1),
      ArrowRight: () => stepSentence(1),
      r: replaySentence,
      R: replaySentence,
      Enter: startTraining,
      "?": () => setHelpOpen(true),
    },
    !error && !!lesson
  );

  if (error)
    return (
      <div className="grid min-h-screen place-items-center text-sm text-rose-400">{error}</div>
    );
  if (!lesson)
    return (
      <div className="grid min-h-screen place-items-center p-8"><Skeleton rows={4} className="w-full max-w-md" /></div>
    );

  const activeSentence = activeIdx >= 0 ? sentences[activeIdx] : null;

  /* —— 5.5：控件按断点重组，同一份 JSX 只会在「常驻条」或「拇指区/抽屉」里挂一处 —— */

  const transport = (
    <>
      <button className="btn-ghost min-h-12 !px-3 !py-1.5" onClick={() => stepSentence(-1)} title="上一句" aria-label="上一句">
        ⏮
      </button>
      <button
        className="btn-primary !h-12 !w-12 !rounded-full !px-0"
        onClick={togglePlay}
        title={playing ? "暂停" : "播放"}
        aria-label={playing ? "暂停" : "播放"}
      >
        {playing ? "❚❚" : "▶"}
      </button>
      <button className="btn-ghost min-h-12 !px-3 !py-1.5" onClick={() => stepSentence(1)} title="下一句" aria-label="下一句">
        ⏭
      </button>
    </>
  );

  const timeReadout = (
    <span className="ml-1 font-mono text-xs text-ink-2 tabular-nums">
      {fmtMs(timeMs)} / {fmtMs((mediaRef.current?.duration || 0) * 1000)}
    </span>
  );

  const intensiveGroup = (
    <>
      {/* 精听控制：连续 / 单句循环 / A-B 复读 / 逐句自动 */}
      <div className="flex overflow-hidden rounded-lg border border-ink-1/15">
        {INTENSIVE_MODES.map((m) => (
          <button
            key={m}
            className={`min-h-10 max-lg:min-h-12 px-2 py-1.5 text-xs transition ${
              intensive === m ? "bg-mint text-white" : "text-ink-2 hover:bg-ink-1/5"
            }`}
            onClick={() => pickIntensive(m)}
            title={INTENSIVE_HINT[m]}
          >
            {INTENSIVE_LABEL[m]}
          </button>
        ))}
      </div>
      {intensive === "auto" && (
        <div className="flex overflow-hidden rounded-lg border border-ink-1/15">
          {GAPS.map((g) => (
            <button
              key={g}
              className={`h-8 px-2.5 text-xs transition ${
                gapSec === g ? "bg-primary-fill text-white" : "text-ink-2 hover:bg-ink-1/5"
              }`}
              onClick={() => setGapSec(g)}
              title="句间停顿"
            >
              停 {g}s
            </button>
          ))}
        </div>
      )}
      {intensive === "ab" && (
        <div className="flex items-center gap-2">
          <button
            className="btn-ghost h-8 !px-2.5 !py-0 text-xs"
            onClick={markAbPoint}
            title="在当前播放位置落点"
          >
            {abRegion === null || abRegion.b !== null ? "设 A" : "设 B"}
          </button>
          <span className="font-mono text-[10px] text-mint">
            A {abRegion ? fmtMs(abRegion.a) : "—"} · B{" "}
            {abRegion && abRegion.b !== null ? fmtMs(abRegion.b) : "—"}
          </span>
        </div>
      )}
    </>
  );

  const secondaryGroup = (
    <>
      {/* speed */}
      <div className="flex overflow-hidden rounded-lg border border-ink-1/15">
        {RATES.map((r) => (
          <button
            key={r}
            className={`h-8 px-2.5 text-xs transition ${
              rate === r ? "bg-primary-fill text-white" : "text-ink-2 hover:bg-ink-1/5"
            }`}
            onClick={() => setRate(r)}
          >
            {r}x
          </button>
        ))}
      </div>
      {/* volume */}
      <label className="flex items-center gap-2 text-[10px] text-ink-2">
        音量
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          className="w-20 accent-glow"
          title="音量"
        />
      </label>
      {/* subtitle mode */}
      <div className="flex overflow-hidden rounded-lg border border-ink-1/15">
        {(
          [
            ["en", "EN"],
            ["zh", "中"],
            ["off", "关"],
          ] as [SubtitleMode, string][]
        ).map(([m, label]) => (
          <button
            key={m}
            className={`h-8 px-2.5 text-xs transition ${
              subtitleMode === m ? "bg-primary-fill text-white" : "text-ink-2 hover:bg-ink-1/5"
            }`}
            onClick={() => setSubtitleMode(m)}
          >
            {label}
          </button>
        ))}
      </div>
      {/* 字幕字号三档，选完写进 localStorage（升级计划 5.6） */}
      <div
        className="flex overflow-hidden rounded-lg border border-ink-1/15"
        role="group"
        aria-label="字幕字号"
      >
        {SUBTITLE_SIZES.map(([v, label]) => (
          <button
            key={v}
            type="button"
            aria-pressed={subSize === v}
            title={`字幕字号 ${v}`}
            className={`h-8 px-2.5 text-xs transition ${
              subSize === v ? "bg-primary-fill text-white" : "text-ink-2 hover:bg-ink-1/5"
            }`}
            onClick={() => setSubSize(v)}
          >
            {label}
          </button>
        ))}
      </div>
      {/* 盲听：一键隐藏字幕与句表文本 */}
      <button
        className={`btn-ghost h-8 !px-2.5 !py-0 text-xs ${
          blind ? "!border-amber2/60 !text-amber2" : ""
        }`}
        onClick={() => setBlind(!blind)}
        title="盲听模式：先听，别读字幕"
      >
        {blind ? "盲听 ON" : "盲听 OFF"}
      </button>
      {/* player mode */}
      {videoMedia && audioMedia && (
        <button
          className="btn-ghost h-8 !px-2.5 !py-0 text-xs"
          onClick={() => switchMode(mode === "video" ? "audio" : "video")}
          title="切换视频/纯音频"
        >
          {mode === "video" ? "🎧 纯音频" : "🎬 视频"}
        </button>
      )}
    </>
  );

  const seekBar = (
    <input
      type="range"
      aria-label="播放进度"
      min={0}
      max={Math.max(1, (mediaRef.current?.duration || 0) * 1000)}
      step={500}
      value={Math.min(timeMs, (mediaRef.current?.duration || 0) * 1000)}
      onChange={(e) => {
        const el = mediaRef.current;
        const t = Number(e.target.value);
        if (el) el.currentTime = t / 1000;
        setTimeMs(t);
        clearAuto();
        watchRef.current = null;
      }}
      className="w-full accent-glow"
    />
  );

  /* 手机上的次级动作收进「⚙ 播放设置」抽屉，拇指区只留播放与跟读 */
  const lessonActions = (
    <div className="grid grid-cols-2 gap-2">
      <Link to={`/lesson/${lessonId}/dictation`} className="btn-ghost min-h-12 text-sm">
        🔤 听写本课
      </Link>
      <Link to={`/lesson/${lessonId}/shadowing`} className="btn-ghost min-h-12 text-sm">
        🎧 影子跟读
      </Link>
      <button
        className="btn-ghost min-h-12 text-sm"
        onClick={() =>
          void (offlineCancel.current ? clearOfflineDownload() : startOfflineDownload())
        }
      >
        {offlineProgress ? "取消下载" : offline ? "重新下载" : "⬇ 离线本课"}
      </button>
      <div className="grid grid-cols-2 gap-2">
        {lesson.prev_lesson_id ? (
          <Link to={`/lesson/${lesson.prev_lesson_id}`} className="btn-ghost min-h-12 text-sm">
            上一课
          </Link>
        ) : (
          <span className="btn-ghost min-h-12 text-sm opacity-40">上一课</span>
        )}
        {lesson.next_lesson_id ? (
          <Link to={`/lesson/${lesson.next_lesson_id}`} className="btn-primary min-h-12 text-sm">
            下一课
          </Link>
        ) : (
          <span className="btn-ghost min-h-12 text-sm opacity-40">下一课</span>
        )}
      </div>
    </div>
  );

  const sentenceListBody = (
    <>
      <div className="flex items-center justify-between px-4 py-3">
        <h2 className="text-xs font-bold uppercase tracking-widest text-ink-2">
          句子 · {sentences.length}
          {blind && <span className="ml-2 normal-case tracking-normal text-amber2">盲听中</span>}
        </h2>
        <span
          className="flex items-center gap-1.5 text-[10px] text-ink-2"
          title="点击跳句 · 悬停进入精听"
        >
          <StatusDot state="passed" /> 过关 {passedCount} · <StatusDot state="touched" /> 学过
        </span>
      </div>
      <div
        ref={setListEl}
        onScroll={onListScroll}
        data-rowh={rowH}
        data-first={winRange.first}
        data-last={winRange.last}
        className={`min-h-0 flex-1 overflow-y-auto px-2 pb-6 ${
          isWide ? "lg:max-h-[calc(100vh-140px)]" : ""
        }`}
      >
        {sentences.length === 0 && (
          <div className="px-4 py-8 text-center">
            <p className="text-xs text-ink-2">本课还没有字幕句子（媒体可能没有内嵌字幕轨）</p>
            <Link to="/path" className="mt-3 inline-block text-xs font-medium text-glow hover:text-glow-soft">
              换一课继续 →
            </Link>
          </div>
        )}
        {/* 固定行高 + 只渲染视口内（含前后 6 行缓冲）——228 句的课不再一次性挂 228 个节点 */}
        {winRange.padTop > 0 && <div aria-hidden style={{ height: winRange.padTop }} />}
        {sentences.slice(winRange.first, winRange.last).map((s, k) => {
          const i = winRange.first + k;
          const isActive = i === activeIdx;
          return (
            <div
              key={s.id}
              data-sid={i}
              style={{ height: rowH }}
              className="box-border overflow-hidden pb-0.5"
            >
              <div
                className={`group flex h-full flex-col rounded-xl px-3 py-2 transition ${
                  isActive ? "sentence-active" : "hover:bg-ink-1/5"
                }`}
              >
                <button className="block w-full text-left" onClick={() => seekToSentence(i)}>
                  <div className="flex h-5 items-center gap-2">
                    <span className="font-mono text-[10px] text-ink-2">{fmtMs(s.start_ms)}</span>
                    <StatusDot state={stateMap.get(s.id) ?? "new"} />
                    <MasteryDots mastery={progressMap.get(s.id) ?? 0} />
                    {isActive && <span className="ml-auto text-[10px] text-glow">● 播放中</span>}
                  </div>
                  <p
                    className={`sentence-en mt-1 line-clamp-2 ${
                      isActive ? "font-semibold text-ink-hi" : "text-ink-1"
                    }`}
                  >
                    {blind ? BLIND_MASK : s.text_en}
                  </p>
                  {showZhInList && s.text_zh && (
                    <p className="sentence-zh mt-0.5 line-clamp-1 text-ink-2">{s.text_zh}</p>
                  )}
                </button>
                {/* 触屏没有 hover，精听入口在 <lg 常显（升级计划 5.5） */}
                <Link
                  to={`/lesson/${lessonId}/train/${s.id}`}
                  className={`mt-1.5 inline-flex shrink-0 items-center text-[11px] font-medium text-glow opacity-100 lg:opacity-0 lg:transition lg:group-hover:opacity-100 lg:group-focus-within:opacity-100 ${
                    isMobile ? "min-h-12" : "min-h-10"
                  }`}
                >
                  精听训练 →
                </Link>
              </div>
            </div>
          );
        })}
        {winRange.padBottom > 0 && <div aria-hidden style={{ height: winRange.padBottom }} />}
      </div>
    </>
  );

  const courseRail = (
    <nav
      aria-label="课程课时导航"
      className="hidden min-h-0 w-52 shrink-0 flex-col border-r border-ink-1/10 bg-night-950/40 lg:flex"
    >
      <div
        className="truncate px-4 py-3 text-xs font-bold uppercase tracking-widest text-ink-2"
        title={lesson.course_title}
      >
        {lesson.course_title}
      </div>
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-6">
        {courseNav === null ? (
          <Skeleton rows={6} className="px-2" />
        ) : courseNav.items.length === 0 ? (
          <p className="px-3 py-6 text-xs text-ink-2">本课暂时没有其它课时</p>
        ) : (
          courseNav.items.map((l) => (
            <Link
              key={l.id}
              to={`/lesson/${l.id}`}
              className={`block rounded-lg px-3 py-2 transition ${
                l.id === lessonId ? "bg-glow/15 text-ink-hi" : "text-ink-1 hover:bg-ink-1/5"
              }`}
            >
              <span className="block truncate text-xs font-medium">
                {l.order}. {l.title}
              </span>
              <span className="mt-0.5 block text-[10px] text-ink-2">
                过关 {l.passed_count}/{l.sentence_count}
              </span>
            </Link>
          ))
        )}
      </div>
    </nav>
  );

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden">
      {/* top bar：手机上只留返回与快捷键，其余动作进拇指区和抽屉（5.5） */}
      <header className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-ink-1/10 bg-night-900/90 px-3 py-2.5 backdrop-blur md:gap-3 md:px-4">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            to={`/course/${lesson.course_id}`}
            className="shrink-0 rounded-lg border border-ink-1/15 px-2.5 py-1 text-xs text-ink-2 transition hover:text-ink-hi"
          >
            ← 课程
          </Link>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-bold text-ink-hi">{lesson.title}</h1>
            <p className="truncate text-[10px] text-ink-2">
              {lesson.level_name} · {lesson.course_title} ·{" "}
              <span className={STATE_COLOR[lesson.state] ? "text-ink-2" : ""}>
                {STATE_LABEL[lesson.state] ?? lesson.state}
              </span>
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {isMobile && (
            <button
              className="btn-ghost !px-2.5 !py-1.5 text-xs"
              aria-label="播放设置"
              aria-expanded={settingsOpen}
              onClick={() => setSettingsOpen(true)}
            >
              ⚙
            </button>
          )}
          {isTablet && (
            <button
              className="btn-ghost !px-2.5 !py-1.5 text-xs"
              aria-expanded={listOpen}
              onClick={() => setListOpen(true)}
            >
              📜 句表
            </button>
          )}
          {!isMobile && <ShortcutHint onClick={() => setHelpOpen(true)} />}
          {/* 手机上这一整排进「⚙ 播放设置」抽屉，拇指区只留播放/跟读/句表 */}
          {!isMobile && (
            <>
              {lesson.prev_lesson_id && (
                <Link to={`/lesson/${lesson.prev_lesson_id}`} className="btn-ghost !px-2.5 !py-1 text-xs">
                  上一课
                </Link>
              )}
              {offlineProgress && (
                <span className="chip bg-glow/15 text-glow-soft">
                  ⬇ {offlineProgress.done}/{offlineProgress.total} · {formatBytes(offlineProgress.bytes)}
                </span>
              )}
              {!offlineProgress && offline && (
                <span className="chip bg-mint/15 text-mint">
                  离线 {offline.sentences} 句 · {formatBytes(offline.bytes)}
                  <button
                    onClick={() => void clearOfflineDownload()}
                    className="ml-1.5 text-mint/70 hover:text-ink-hi"
                    title="删除本课离线音频"
                  >
                    ✕
                  </button>
                </span>
              )}
              {offlineNote && <span className="chip bg-amber2/15 text-amber2">{offlineNote}</span>}
              <button
                onClick={() => void (offlineCancel.current ? clearOfflineDownload() : startOfflineDownload())}
                className="btn-ghost !px-2.5 !py-1 text-xs"
                title="只缓存句子原音（不含视频画面），断网后精听、跟读评分、通勤连播照旧"
              >
                {offlineProgress ? "取消下载" : offline ? "重新下载" : "⬇ 离线本课"}
              </button>
              <Link to={`/lesson/${lessonId}/dictation`} className="btn-ghost !px-2.5 !py-1 text-xs">
                听写
              </Link>
              <Link to={`/lesson/${lessonId}/shadowing`} className="btn-ghost !px-2.5 !py-1 text-xs">
                影子跟读
              </Link>
              {lesson.next_lesson_id && (
                <Link to={`/lesson/${lesson.next_lesson_id}`} className="btn-primary !px-2.5 !py-1 text-xs">
                  下一课
                </Link>
              )}
            </>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* 桌面宽屏三栏：仅 ≥1280px 常驻左侧剧集栏，iPad 横屏把宽度让给视频与句表 */}
        {isDesktop && courseRail}
        {/* player area */}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-night-950">
          <div className="relative flex min-h-0 flex-1 items-center justify-center bg-black">
            <video
              ref={mediaRef}
              src={src}
              className={`block w-full bg-black object-contain ${
                isMobile ? "max-h-[42dvh]" : "aspect-video max-h-[calc(100dvh-235px)]"
              } ${mode === "audio" ? "invisible" : ""}`}
              onLoadedMetadata={onLoadedMetadata}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={onEnded}
              onSeeked={() => {
                const el = mediaRef.current;
                if (el) {
                  setTimeMs(el.currentTime * 1000);
                  watchRef.current = null;
                }
              }}
              playsInline
            />

            {/* audio-mode visual */}
            {mode === "audio" && (
              <div className="absolute inset-0 grid place-items-center">
                <div className="flex h-24 items-end gap-1.5">
                  {Array.from({ length: 24 }).map((_, i) => (
                    <span
                      key={i}
                      className={`w-1.5 rounded-full bg-glow/60 ${playing ? "wave-bar" : ""}`}
                      style={{
                        height: `${20 + ((i * 37) % 70)}px`,
                        animationDelay: `${(i % 8) * 0.12}s`,
                        animationDuration: `${0.8 + (i % 5) * 0.15}s`,
                      }}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* subtitle overlay（盲听时只留提示，不露文本） */}
            {blind ? (
              <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center">
                <span className="chip bg-night-950/70 text-[11px] text-amber2">
                  🙈 盲听中 · 字幕与句表已隐藏
                </span>
              </div>
            ) : (
              subtitleMode !== "off" && (
                <div className="pointer-events-none absolute inset-x-0 bottom-4 flex flex-col items-center gap-1 px-8 text-center">
                  {activeSentence ? (
                    <>
                      <div
                        className="subtitle-fade pointer-events-auto max-w-3xl cursor-text select-text rounded-xl bg-black/70 px-4 py-1.5 font-semibold leading-snug text-white backdrop-blur-sm"
                        style={{ fontSize: `var(--subtitle-${subSize})` }}
                        onMouseUp={onSelectSubtitle}
                        title="点单词查词，拖选短语可加入生词本"
                      >
                        <WordText
                          words={activeSentence.text_en
                            .split(/\s+/)
                            .filter(Boolean)
                            .map((t) => ({ text: t }))}
                          onWord={(_i, w) => {
                            const word = w.text.replace(/^[^A-Za-z']+|[^A-Za-z']+$/g, "");
                            if (word) setCardWord(word);
                          }}
                          className="!leading-snug"
                        />
                      </div>
                      {subtitleMode === "zh" && activeSentence.text_zh && (
                        <div
                          className="subtitle-fade max-w-3xl text-ink-1"
                          style={{ fontSize: `var(--subtitle-${subSize})` }}
                        >
                          {activeSentence.text_zh}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="subtitle-fade text-lg text-ink-2">· · ·</div>
                  )}
                </div>
              )
            )}

            {/* resume prompt */}
            {resumePrompt != null && (
              <div className="absolute inset-0 grid place-items-center bg-night-950/80 backdrop-blur-sm">
                <div className="card mx-4 max-w-sm p-6 text-center">
                  <p className="text-sm text-ink-2">上次学到</p>
                  <p className="mt-1 text-3xl font-black text-ink-hi">{fmtMs(resumePrompt)}</p>
                  <div className="mt-5 flex justify-center gap-3">
                    <button
                      className="btn-ghost"
                      onClick={() => {
                        pendingSeekRef.current = null;
                        setResumePrompt(null);
                      }}
                    >
                      从头开始
                    </button>
                    <button
                      className="btn-primary"
                      onClick={() => {
                        pendingSeekRef.current = resumePrompt;
                        const el = mediaRef.current;
                        if (el && el.readyState >= 1) {
                          el.currentTime = resumePrompt / 1000;
                          setTimeMs(resumePrompt);
                        }
                        setResumePrompt(null);
                      }}
                    >
                      继续播放
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 今日 5 句闭环任务引导条：与浅色主题统一，单行紧凑 */}
          {inMission && (
            <div className="shrink-0 border-t border-glow/20 bg-primary-soft/60 px-4 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="chip bg-glow/15 text-[11px] font-bold text-glow-soft">
                    任务 · 单句循环
                  </span>
                  <div className="flex items-center gap-1">
                    {missionIds.map((mid, idx) => {
                      const sIdx = sentences.findIndex((s) => s.id === mid);
                      const isCur = activeSentence?.id === mid;
                      return (
                        <button
                          key={mid}
                          type="button"
                          disabled={sIdx < 0}
                          onClick={() => {
                            if (sIdx >= 0) {
                              setIntensive("loop");
                              seekToSentence(sIdx);
                            }
                          }}
                          className={`h-7 min-w-[2rem] rounded-lg px-2 font-mono text-xs font-bold transition ${
                            isCur
                              ? "bg-primary-fill text-white shadow-sm"
                              : "border border-ink-1/10 bg-night-900 text-ink-2 hover:text-ink-hi"
                          }`}
                        >
                          #{idx + 1}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {activeSentence && (
                    <>
                      <Link
                        to={`/lesson/${lessonId}/train/${activeSentence.id}`}
                        className="btn-primary h-7 !px-3 !py-0 inline-flex items-center text-xs"
                      >
                        跟读本句
                      </Link>
                      <Link
                        to={`/lesson/${lessonId}/dictation/${activeSentence.id}`}
                        className="btn-ghost h-7 !px-3 !py-0 inline-flex items-center text-xs"
                      >
                        静音练
                      </Link>
                    </>
                  )}
                  {(() => {
                    const curPos = activeSentence ? missionIds.indexOf(activeSentence.id) : -1;
                    const nextMid = curPos >= 0 && curPos + 1 < missionIds.length ? missionIds[curPos + 1] : null;
                    const nextIdx = nextMid != null ? sentences.findIndex((s) => s.id === nextMid) : -1;
                    return nextIdx >= 0 ? (
                      <button
                        type="button"
                        className="btn-ghost h-7 !px-3 !py-0 text-xs"
                        onClick={() => {
                          setIntensive("loop");
                          seekToSentence(nextIdx);
                        }}
                      >
                        下一句 →
                      </button>
                    ) : (
                      <Link to="/" className="btn-ghost h-7 !px-3 !py-0 inline-flex items-center text-xs">
                        返回今日
                      </Link>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}

          {/* 控件区：≥768 常驻在画面下方，手机上收进底部拇指区（升级计划 5.5） */}
          {!isMobile && (
            <div className="shrink-0 border-t border-ink-1/10 bg-night-900 px-4 py-2.5">
              {seekBar}
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {transport}
                  {intensiveGroup}
                  {timeReadout}
                </div>
                <div className="flex flex-wrap items-center gap-2">{secondaryGroup}</div>
              </div>
            </div>
          )}
          {isMobile && (
            <div className="shrink-0 border-t border-ink-1/15 bg-night-900/95 px-3 pb-[max(0.625rem,env(safe-area-inset-bottom))] pt-2">
              {seekBar}
              <div className="mt-2 flex items-center gap-2">
                {transport}
                <button
                  className="btn-primary min-h-12 flex-1 text-sm"
                  onClick={startTraining}
                  disabled={!activeSentence}
                  title="带着当前句去精听训练"
                >
                  🎯 跟读这一句
                </button>
                <button
                  className="btn-ghost min-h-12 !px-3"
                  aria-label="句子列表"
                  aria-expanded={listOpen}
                  onClick={() => setListOpen(true)}
                >
                  📜
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 句表：≥1024 常驻第三栏，窄屏收成抽屉 */}
        {isWide && (
          <aside className="flex w-full min-h-0 shrink-0 flex-col border-t border-ink-1/10 bg-night-900/60 lg:w-80 xl:w-96 lg:border-l lg:border-t-0">
            {sentenceListBody}
          </aside>
        )}
      </div>

      {!isWide && (
        <Sheet
          open={listOpen}
          onClose={() => setListOpen(false)}
          title="句子列表"
          side={isMobile ? "bottom" : "right"}
        >
          {sentenceListBody}
        </Sheet>
      )}

      {isMobile && (
        <Sheet open={settingsOpen} onClose={() => setSettingsOpen(false)} title="播放设置">
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">{intensiveGroup}</div>
            <div className="flex flex-wrap items-center gap-3">{secondaryGroup}</div>
            {lessonActions}
          </div>
        </Sheet>
      )}

      {selWord && !cardWord && (
        <div className="pointer-events-auto fixed bottom-24 left-1/2 z-40 -translate-x-1/2">
          <button className="btn-mint !px-3 !py-1.5 text-xs" onClick={() => setCardWord(selWord)}>
            + 把「{selWord}」加入生词本
          </button>
        </div>
      )}

      <ShortcutHelp
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        title="播放器快捷键"
        shortcuts={PLAYER_SHORTCUTS}
      />

      {cardWord && (
        <WordCard
          word={cardWord}
          sentence={activeSentence ?? null}
          lessonId={lessonId}
          onClose={() => {
            setCardWord(null);
            setSelWord(null);
            window.getSelection()?.removeAllRanges();
          }}
          onSaved={(msg) => toast(msg, { kind: "success" })}
        />
      )}

    </div>
  );
}
