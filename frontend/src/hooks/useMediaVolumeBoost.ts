import { useCallback, useEffect, useRef, type RefObject } from "react";

/** Movie/TV dialogue sits ~10 LU under the learner's own mic; the sync tab plays the
 *  raw mix, so the boost is applied in the browser instead of on the server. */
export const BOOST_DB = 12;

interface Chain {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  head: GainNode;
  /** Which tail the source is currently wired to: the boost chain or the speakers. */
  routed: "boost" | "bypass";
}

/** Bounded soft-clip: keeps the boosted signal from turning into digital crackle. */
function softClipCurve() {
  const n = 2049;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(1.2 * x);
  }
  return curve;
}

/**
 * Route an element's audio through a gain stage. Returns a warning string when the
 * boost could not be engaged (caller should then fall back to the native output);
 * returns null on success, including the plain "boost off" case.
 *
 * Must be called from a user gesture: the AudioContext cannot resume otherwise.
 */
export function useMediaVolumeBoost(elRef: RefObject<HTMLMediaElement>) {
  const chainRef = useRef<Chain | null>(null);
  const boostingRef = useRef(false);

  const build = (el: HTMLMediaElement): Chain | null => {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      const ctx = new Ctor();
      const source = ctx.createMediaElementSource(el);
      const gain = ctx.createGain();
      gain.gain.value = Math.pow(10, BOOST_DB / 20);
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 6;
      comp.ratio.value = 12;
      comp.attack.value = 0.003;
      comp.release.value = 0.25;
      const shaper = ctx.createWaveShaper();
      shaper.curve = softClipCurve();
      shaper.oversample = "4x";
      gain.connect(comp);
      comp.connect(shaper);
      shaper.connect(ctx.destination);
      // createMediaElementSource steals the element's output, so it must always be wired
      // somewhere — straight to the destination until the boost is engaged.
      source.connect(ctx.destination);
      const chain: Chain = { ctx, source, head: gain, routed: "bypass" };
      chainRef.current = chain;
      return chain;
    } catch {
      return null;
    }
  };

  const ensure = useCallback(
    async (on: boolean): Promise<string | null> => {
      const chain = chainRef.current;
      if (!on) {
        if (chain && chain.routed !== "bypass") {
          chain.source.disconnect();
          chain.source.connect(chain.ctx.destination);
          chain.routed = "bypass";
        }
        boostingRef.current = false;
        return null;
      }
      const el = elRef.current;
      if (!el) return "播放器还没准备好";
      const target = chain ?? build(el);
      if (!target) {
        boostingRef.current = false;
        return "这台设备不支持音量增强，已用原声";
      }
      if (target.routed !== "boost") {
        target.source.disconnect();
        target.source.connect(target.head);
        target.routed = "boost";
      }
      if (target.ctx.state !== "running") {
        try {
          await target.ctx.resume();
        } catch {
          /* fall through to the state check */
        }
      }
      if (target.ctx.state !== "running") {
        target.source.disconnect();
        target.source.connect(target.ctx.destination);
        target.routed = "bypass";
        boostingRef.current = false;
        return "音量增强没能启动，已用原声";
      }
      boostingRef.current = true;
      return null;
    },
    [elRef]
  );

  useEffect(() => {
    return () => {
      const chain = chainRef.current;
      if (chain) {
        chain.source.disconnect();
        chain.ctx.close().catch(() => undefined);
        chainRef.current = null;
      }
      boostingRef.current = false;
    };
  }, []);

  return { ensure, boostingRef };
}
