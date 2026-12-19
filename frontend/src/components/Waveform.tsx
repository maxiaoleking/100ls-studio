import { useEffect, useRef, useState } from "react";

/**
 * Decode an audio blob/url into N peak buckets and render them as bars.
 * `progress` (0..1) colors the played portion; `onSeek(fraction)` enables click-to-seek.
 * `levels` skips decoding entirely and paints the caller's rolling buffer instead —
 * that is how the recording pages show the live mic trace (升级计划 5.2 跟读页③).
 */
export default function Waveform({
  src,
  levels = null,
  bars = 64,
  progress = 0,
  onSeek,
  height = 56,
  className = "",
}: {
  src?: string | null;
  levels?: number[] | null;
  bars?: number;
  progress?: number;
  onSeek?: (fraction: number) => void;
  height?: number;
  className?: string;
}) {
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [error, setError] = useState(false);
  const ctxRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPeaks(null);
    setError(false);
    if (!src || levels) return;

    (async () => {
      try {
        const res = await fetch(src);
        const buf = await res.arrayBuffer();
        const Ctx =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctx) throw new Error("no AudioContext");
        const ctx = ctxRef.current ?? new Ctx();
        ctxRef.current = ctx;
        const audio = await ctx.decodeAudioData(buf);
        if (cancelled) return;
        const data = audio.getChannelData(0);
        const block = Math.floor(data.length / bars) || 1;
        const out: number[] = [];
        let max = 0;
        for (let i = 0; i < bars; i++) {
          let peak = 0;
          const start = i * block;
          const end = Math.min(start + block, data.length);
          for (let j = start; j < end; j++) {
            const v = Math.abs(data[j]);
            if (v > peak) peak = v;
          }
          out.push(peak);
          if (peak > max) max = peak;
        }
        // normalize to 0..1 with a floor so silence is still visible
        setPeaks(out.map((p) => (max > 0 ? Math.max(0.06, p / max) : 0.06)));
      } catch {
        if (!cancelled) setError(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [src, bars]);

  useEffect(
    () => () => {
      if (ctxRef.current && ctxRef.current.state !== "closed") {
        ctxRef.current.close().catch(() => undefined);
      }
      ctxRef.current = null;
    },
    []
  );

  const live = levels !== null;
  if (!live && !src) return null;

  if (error)
    return (
      <div
        className={`flex items-center justify-center rounded-xl border border-ink-1/10 bg-ink-1/[0.02] text-[11px] text-ink-2 ${className}`}
        style={{ height }}
      >
        波形不可用（浏览器无法解码该录音）
      </div>
    );

  // 实时轨迹：右侧是最新一帧，缓冲区没填满时左侧留一条基线
  const shown = live
    ? Array.from({ length: bars }, (_, i) => {
        const v = levels![levels!.length - bars + i];
        return v === undefined ? 0.04 : Math.max(0.04, Math.min(1, v));
      })
    : peaks;

  if (!shown)
    return (
      <div
        className={`flex items-center justify-center rounded-xl border border-ink-1/10 bg-ink-1/[0.02] text-[11px] text-ink-2 ${className}`}
        style={{ height }}
      >
        解析波形中…
      </div>
    );

  const played = Math.max(0, Math.min(1, progress));

  return (
    <div
      className={`flex items-center gap-px overflow-hidden rounded-xl border border-ink-1/10 bg-ink-1/[0.02] px-2 ${
        onSeek ? "cursor-pointer" : ""
      } ${className}`}
      style={{ height }}
      onClick={
        onSeek
          ? (e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              onSeek(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
            }
          : undefined
      }
      title={onSeek ? "点击跳转到该位置" : undefined}
    >
      {shown.map((p, i) => {
        const frac = shown.length > 1 ? i / (shown.length - 1) : 0;
        const isPlayed = live || frac <= played;
        return (
          <span
            key={i}
            className={`flex-1 rounded-sm transition-colors ${isPlayed ? "bg-mint" : "bg-glow/40"}`}
            style={{ height: `${p * 100}%`, minWidth: 1 }}
          />
        );
      })}
    </div>
  );
}
