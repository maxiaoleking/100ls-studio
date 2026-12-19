import { useEffect, useRef, useState } from "react";
import Waveform from "./Waveform";
import { LIVE_TICK_MS, pushLevel } from "../utils/liveLevels";

/**
 * Live recording trace: pushes the mic level from useRecorder into a scrolling
 * Waveform every LIVE_TICK_MS. Silence still scrolls, so the user can tell the
 * mic is running but not picking anything up.
 */
export default function LiveWaveform({
  level,
  running,
  bars = 48,
  height = 56,
  className = "",
}: {
  level: number;
  running: boolean;
  bars?: number;
  height?: number;
  className?: string;
}) {
  const [levels, setLevels] = useState<number[]>(() => new Array(bars).fill(0));
  const levelRef = useRef(0);
  levelRef.current = level;

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      setLevels((prev) => pushLevel(prev, bars, levelRef.current));
    }, LIVE_TICK_MS);
    return () => window.clearInterval(timer);
  }, [running, bars]);

  if (!running) return null;

  return (
    <div className={`w-full ${className}`}>
      <Waveform levels={levels} bars={bars} height={height} />
      <p className="mt-1 text-center text-[10px] text-ink-2">
        实时电平 · 波形一直是平的就说明没拾到声音
      </p>
    </div>
  );
}
