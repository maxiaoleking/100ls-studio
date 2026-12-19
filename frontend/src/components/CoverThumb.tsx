import { useEffect, useState } from "react";
import { fetchLessonCoverBlobUrl } from "../api/client";

/**
 * 课时封面帧（升级计划 5.2）：图由后端 ffmpeg 现取，接口要带 JWT，所以只能走 blob。
 * 取不到就留在渐变底上 —— 封面是装饰，不能因为一帧没抽出来就把整块撑破。
 */
export default function CoverThumb({
  lessonId,
  posMs = 0,
  className = "",
  label,
}: {
  lessonId: number;
  posMs?: number;
  className?: string;
  label?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let created = "";
    setUrl(null);
    fetchLessonCoverBlobUrl(lessonId, posMs)
      .then((next) => {
        if (!alive) {
          URL.revokeObjectURL(next);
          return;
        }
        created = next;
        setUrl(next);
      })
      .catch(() => {
        /* 404 / 离线时留渐变底 */
      });
    return () => {
      alive = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [lessonId, posMs]);

  return (
    <div
      className={`relative shrink-0 overflow-hidden rounded-lg border border-ink-1/15 bg-gradient-to-br from-primary-soft to-night-700 ${className}`}
      aria-label={label}
      role={label ? "img" : undefined}
    >
      {url ? (
        <img src={url} alt="" className="h-full w-full object-cover" loading="lazy" />
      ) : (
        <span className="absolute inset-0 grid place-items-center text-base opacity-40" aria-hidden>
          🎬
        </span>
      )}
    </div>
  );
}
