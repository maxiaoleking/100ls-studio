import { useEffect, useState } from "react";
import Skeleton from "../components/Skeleton";
import { Link, useParams } from "react-router-dom";
import { getCourse } from "../api";
import type { Course } from "../types";
import EmptyState from "../components/EmptyState";
import { fmtMs, STATE_COLOR, STATE_LABEL } from "../utils/format";

export default function CoursePage() {
  const { id } = useParams<{ id: string }>();
  const [course, setCourse] = useState<Course | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    getCourse(Number(id))
      .then(setCourse)
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"));
  }, [id]);

  if (error)
    return <div className="p-8 text-center text-sm text-rose-400">{error}</div>;
  if (!course)
    return <div className="p-8"><Skeleton rows={5} /></div>;

  const done = course.lessons.filter((l) => l.state === "completed").length;
  const totalSentences = course.lessons.reduce((a, l) => a + l.sentence_count, 0);
  const passedSentences = course.lessons.reduce((a, l) => a + l.passed_count, 0);
  const pct =
    totalSentences > 0
      ? (passedSentences / totalSentences) * 100
      : course.lessons.length
        ? (done / course.lessons.length) * 100
        : 0;

  return (
    <div className="mx-auto max-w-3xl">
      <Link to="/path" className="text-xs text-ink-2 transition hover:text-glow">
        ← 学习路径
      </Link>
      <header className="mt-3 mb-6">
        <p className="text-xs uppercase tracking-widest text-glow">{course.level_name}</p>
        <h1 className="mt-1 text-2xl font-bold text-ink-hi">{course.title}</h1>
        {course.description && (
          <p className="mt-1 text-sm text-ink-2">{course.description}</p>
        )}
        <div className="mt-3 flex items-center gap-3">
          <div className="h-1.5 w-48 overflow-hidden rounded-full bg-ink-1/5">
            <div
              className="h-full rounded-full bg-gradient-to-r from-glow to-mint"
              style={{ width: `${pct}%` }}
            />
          </div>
          <span className="text-xs text-ink-2">
            {totalSentences > 0
              ? `过关 ${passedSentences}/${totalSentences} 句`
              : `${done}/${course.lessons.length} 课完成`}
          </span>
        </div>
      </header>

      <div className="space-y-2">
        {course.lessons.length === 0 && (
          <EmptyState
            icon="📚"
            title="这门课还没有课时"
            hint="素材导入后课时会自动出现在这里。也可以先换一门有内容的课练一句。"
            actionLabel="换一门课"
            to="/path"
          />
        )}
        {course.lessons.map((lesson) => (
          <Link
            key={lesson.id}
            to={`/lesson/${lesson.id}`}
            className="card flex items-center gap-4 p-4 transition hover:border-glow/30"
          >
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-night-700 text-sm font-bold text-glow-soft">
              {String(lesson.order).padStart(2, "0")}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium text-ink-hi">{lesson.title}</div>
              <div className="mt-0.5 flex items-center gap-3 text-[11px] text-ink-2">
                <span>{lesson.sentence_count} 句</span>
                {lesson.passed_count > 0 && (
                  <span className="text-mint">过关 {lesson.passed_count}</span>
                )}
                {lesson.last_position_ms > 0 && lesson.state !== "completed" && (
                  <span>上次播到 {fmtMs(lesson.last_position_ms)}</span>
                )}
                {lesson.primary_media?.kind === "video" && <span>视频</span>}
                {lesson.primary_media?.kind === "audio" && <span>音频</span>}
              </div>
            </div>
            <span className={`chip shrink-0 ${STATE_COLOR[lesson.state] ?? STATE_COLOR.new}`}>
              {STATE_LABEL[lesson.state] ?? lesson.state}
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
