import { useEffect, useState } from "react";
import Skeleton from "../components/Skeleton";
import { Link } from "react-router-dom";
import { getLevels, getSummary } from "../api";
import type { CourseBrief, Level, Summary } from "../types";
import CoverThumb from "../components/CoverThumb";
import { fmtDurationMs } from "../utils/format";
import { starsFor, starsLabel } from "../utils/stars";

/** 路径页顶部的 100 天计划条（升级计划 5.2 ⑤）：只报真实打卡天数，不替用户编计划。 */
function PlanBar({ summary }: { summary: Summary | null }) {
  if (!summary) return null;
  const days = Math.min(summary.learning_days, 100);
  const pct = Math.round((days / 100) * 100);
  return (
    <section className="card mb-6 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-sm font-bold text-ink-hi">我的 100 天计划</h2>
        <span className="text-xs tabular-nums text-ink-2">
          第 {days} / 100 天 · 过关 {summary.sentences_passed} 句 · {pct}%
        </span>
      </div>
      <div
        className="mt-3 h-2.5 overflow-hidden rounded-full bg-ink-1/5"
        role="progressbar"
        aria-valuenow={days}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="100 天计划进度"
      >
        <div
          className="h-full rounded-full bg-gradient-to-r from-glow to-mint transition-all"
          style={{ width: `${Math.max(pct, days > 0 ? 2 : 0)}%` }}
        />
      </div>
      <p className="mt-2 text-[11px] leading-snug text-ink-2">
        {days === 0
          ? "还没开卡。今天练够一次就记第 1 天，漏学 1 天由冻结卡替你。"
          : days >= 100
            ? "100 天已满，接下来的每一天都是加练。"
            : `还差 ${100 - days} 天满 100 天 · 漏一天连胜会掉，除非有冻结卡`}
      </p>
    </section>
  );
}

function CourseRow({ course }: { course: CourseBrief }) {
  const cpct =
    course.sentence_count > 0
      ? Math.round((course.passed_count / course.sentence_count) * 100)
      : course.lesson_count > 0
        ? Math.round((course.completed_count / course.lesson_count) * 100)
        : 0;
  const stars = starsFor(course.passed_count, course.sentence_count);
  return (
    <Link
      to={`/course/${course.id}`}
      className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition hover:bg-ink-1/5"
    >
      {course.cover_lesson_id ? (
        <CoverThumb
          lessonId={course.cover_lesson_id}
          className="h-11 w-[74px]"
          label={`${course.title} 封面`}
        />
      ) : (
        <span className="grid h-11 w-[74px] shrink-0 place-items-center rounded-lg border border-dashed border-ink-1/15 text-[10px] text-ink-2">
          无画面
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-ink-1">{course.title}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-ink-2">
          <span>{course.lesson_count} 课</span>
          <span>· {fmtDurationMs(course.duration_ms)}</span>
          <span>
            ·{" "}
            {course.sentence_count > 0
              ? `过关 ${course.passed_count}/${course.sentence_count} 句`
              : `已完成 ${course.completed_count}`}
          </span>
          {stars > 0 && (
            <span className="text-amber2" title={starsLabel(stars, course.passed_count, course.sentence_count)}>
              {"★".repeat(stars)}
              <span className="sr-only">{starsLabel(stars, course.passed_count, course.sentence_count)}</span>
            </span>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <div className="h-1.5 w-20 overflow-hidden rounded-full bg-ink-1/5">
          <div
            className={`h-full rounded-full ${cpct === 100 ? "bar-grad-done bg-mint" : "bar-grad bg-glow"}`}
            style={{ width: `${cpct}%` }}
          />
        </div>
        <span className="text-glow">→</span>
      </div>
    </Link>
  );
}

export default function Path() {
  const [levels, setLevels] = useState<Level[] | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  useEffect(() => {
    getLevels()
      .then((data) => {
        setLevels(data);
        // auto-expand levels that have courses
        const withCourses = data.filter((l) => l.courses.length > 0).map((l) => l.id);
        setExpanded(new Set(withCourses.length ? withCourses : data.slice(0, 1).map((l) => l.id)));
      })
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"));
    // 计划条与今日页同源，只是这里取天数与过关句数
    getSummary()
      .then(setSummary)
      .catch(() => setSummary(null));
  }, []);

  function toggle(id: number) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  if (error)
    return <div className="p-8 text-center text-sm text-rose-400">{error}</div>;
  if (!levels)
    return <div className="p-8"><Skeleton rows={5} /></div>;

  return (
    <div className="mx-auto max-w-3xl">
      <header className="mb-8">
        <h1 className="text-2xl font-bold text-ink-hi">学习路径</h1>
        <p className="mt-1 text-sm text-ink-2">
          Level 01 → 10，从基础声音到自然英语，一步步来
        </p>
      </header>

      <PlanBar summary={summary} />

      <div className="relative">
        {/* timeline spine */}
        <div className="absolute bottom-4 left-[27px] top-4 w-px bg-gradient-to-b from-glow/50 via-glow/20 to-transparent" />

        <div className="space-y-4">
          {levels.map((level) => {
            const isOpen = expanded.has(level.id);
            const totalLessons = level.courses.reduce((a, c) => a + c.lesson_count, 0);
            const doneLessons = level.courses.reduce((a, c) => a + c.completed_count, 0);
            const totalSentences = level.courses.reduce((a, c) => a + c.sentence_count, 0);
            const passedSentences = level.courses.reduce((a, c) => a + c.passed_count, 0);
            const totalDuration = level.courses.reduce((a, c) => a + c.duration_ms, 0);
            const coverLesson = level.courses.find((c) => c.cover_lesson_id)?.cover_lesson_id ?? null;
            //过关句数 is the honest measure of progress; lessons only cover empty/no-subtitle courses
            const pct =
              totalSentences > 0
                ? Math.round((passedSentences / totalSentences) * 100)
                : totalLessons > 0
                  ? Math.round((doneLessons / totalLessons) * 100)
                  : 0;
            const hasContent = level.courses.length > 0;
            const allDone = totalSentences > 0 && passedSentences >= totalSentences;

            return (
              <div key={level.id} className="relative pl-16">
                {/* node：当前 Level 发光，整级过关换成对勾 */}
                <div
                  className={`absolute left-0 top-2 grid h-14 w-14 place-items-center rounded-2xl border text-center transition ${
                    hasContent
                      ? "border-glow/40 bg-night-800 shadow-glow"
                      : "border-ink-1/15 bg-night-850"
                  }`}
                >
                  {allDone ? (
                    <span className="text-xl font-black text-mint" aria-label="本级全部句子已过关">
                      ✓
                    </span>
                  ) : (
                    <div>
                      <div className="text-[9px] uppercase tracking-wider text-ink-2">Lv</div>
                      <div
                        className={`text-lg font-black leading-none ${
                          hasContent ? "text-glow-soft" : "text-ink-2"
                        }`}
                      >
                        {String(level.order).padStart(2, "0")}
                      </div>
                    </div>
                  )}
                </div>

                <div className="card overflow-hidden">
                  <button
                    className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition hover:bg-ink-1/[0.03]"
                    onClick={() => toggle(level.id)}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {coverLesson && (
                        <CoverThumb
                          lessonId={coverLesson}
                          className="hidden h-14 w-24 sm:block"
                          label={`${level.name} 封面`}
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h2 className="truncate font-bold text-ink-hi">{level.name}</h2>
                          {hasContent && pct > 0 && (
                            <span className="chip bg-mint/15 text-mint">{pct}%</span>
                          )}
                          {!hasContent && (
                            <span className="chip bg-ink-1/5 text-ink-2">
                              {level.eta ? `预计 ${level.eta} 上线` : "内容筹备中"}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-xs text-ink-2">
                          {level.preview || level.description}
                        </p>
                        {totalDuration > 0 && (
                          <p className="mt-0.5 text-[11px] text-ink-2">
                            {totalLessons} 课 · 素材约 {fmtDurationMs(totalDuration)}
                          </p>
                        )}
                        {totalLessons > 0 && (
                          <div className="mt-2 flex items-center gap-2">
                            <div className="h-1 w-32 overflow-hidden rounded-full bg-ink-1/5">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-glow to-mint"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="text-[10px] text-ink-2">
                              {totalSentences > 0
                                ? `过关 ${passedSentences}/${totalSentences} 句`
                                : `${doneLessons}/${totalLessons} 课`}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                    <span
                      className={`text-ink-2 transition-transform ${isOpen ? "rotate-180" : ""}`}
                    >
                      ▾
                    </span>
                  </button>

                  {isOpen && hasContent && (
                    <div className="border-t border-ink-1/10 px-5 py-3">
                      {level.courses.map((course) => (
                        <CourseRow key={course.id} course={course} />
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
