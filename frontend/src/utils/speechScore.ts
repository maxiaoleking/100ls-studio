/**
 * Offline shadowing scorer.
 *
 * Compares the learner's recording against the sentence reference audio entirely
 * in-browser (no cloud ASR): mono-16k resample → per-frame acoustic features →
 * DTW alignment → coverage / timing / pause / pronunciation sub-scores plus
 * localized problem regions on the reference timeline.
 */

export const REF_RATE = 16000;
const WIN = 400; // 25 ms
const HOP = 160; // 10 ms
const FFT = 512;
const BANDS = 6;
const DIMS = 3 + BANDS; // logRms, zcr, centroid, band energies

export type IssueKind = "rush" | "lag" | "pause" | "missing" | "pron";

export interface ScoreIssue {
  kind: IssueKind;
  startMs: number;
  endMs: number;
  text: string;
}

export interface ScoreResult {
  score: number;
  coverage: number;
  timing: number;
  pause: number;
  pron: number;
  refDurationMs: number;
  userDurationMs: number;
  rateRatio: number;
  issues: ScoreIssue[];
  /** downsampled DTW path as [refFraction, userFraction] for visualization */
  path: [number, number][];
}

export function mono16k(buf: AudioBuffer): Float32Array {
  const chs = buf.numberOfChannels;
  const srcRate = buf.sampleRate;
  const n = Math.floor((buf.length / srcRate) * REF_RATE);
  const out = new Float32Array(n);
  const chans: Float32Array[] = [];
  for (let c = 0; c < chs; c++) chans.push(buf.getChannelData(c));
  for (let i = 0; i < n; i++) {
    const pos = (i / REF_RATE) * srcRate;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    let sum = 0;
    for (let c = 0; c < chs; c++) {
      const a = chans[c][i0] ?? 0;
      const b = chans[c][Math.min(chans[c].length - 1, i0 + 1)] ?? 0;
      sum += a + (b - a) * frac;
    }
    out[i] = sum / chs;
  }
  return out;
}

function fftMag(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

const BAND_EDGES: number[] = (() => {
  const lo = 100;
  const hi = 7600;
  const edges: number[] = [];
  for (let i = 0; i <= BANDS; i++) edges.push(lo * Math.pow(hi / lo, i / BANDS));
  return edges;
})();

interface Features {
  frames: Float32Array; // nFrames x DIMS
  n: number;
  rms: Float32Array;
  voiced: boolean[];
}

function extract(x: Float32Array): Features {
  const nF = Math.max(1, Math.floor((x.length - WIN) / HOP));
  const frames = new Float32Array(nF * DIMS);
  const rms = new Float32Array(nF);
  const re = new Float32Array(FFT);
  const im = new Float32Array(FFT);
  for (let f = 0; f < nF; f++) {
    const off = f * HOP;
    let energy = 0;
    let zc = 0;
    for (let i = 0; i < WIN; i++) {
      const s = x[off + i] * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (WIN - 1)));
      energy += s * s;
      if (i > 0 && Math.sign(s) !== Math.sign(x[off + i - 1])) zc++;
      re[i] = s;
      im[i] = 0;
    }
    for (let i = WIN; i < FFT; i++) {
      re[i] = 0;
      im[i] = 0;
    }
    const r = Math.sqrt(energy / WIN);
    rms[f] = r;
    fftMag(re, im);
    const bandE = new Float32Array(BANDS);
    let centNum = 0;
    let centDen = 0;
    const binHz = REF_RATE / FFT;
    for (let b = 0; b < FFT / 2; b++) {
      const mag = Math.hypot(re[b], im[b]);
      const hz = b * binHz;
      centNum += hz * mag;
      centDen += mag;
      for (let k = 0; k < BANDS; k++) {
        if (hz >= BAND_EDGES[k] && hz < BAND_EDGES[k + 1]) {
          bandE[k] += mag * mag;
          break;
        }
      }
    }
    const base = f * DIMS;
    frames[base] = Math.log(r + 1e-6);
    frames[base + 1] = zc / WIN;
    frames[base + 2] = centDen > 0 ? centNum / centDen / 1000 : 0;
    for (let k = 0; k < BANDS; k++) frames[base + 3 + k] = Math.log(bandE[k] + 1e-9);
  }
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  const thr = Math.max(1e-3, p95 * 0.15);
  const voiced = Array.from(rms, (v) => v > thr);
  return { frames, n: nF, rms, voiced };
}

function normalize(feats: Features, mean: Float32Array, std: Float32Array): void {
  for (let f = 0; f < feats.n; f++) {
    for (let d = 0; d < DIMS; d++) {
      feats.frames[f * DIMS + d] = (feats.frames[f * DIMS + d] - mean[d]) / std[d];
    }
  }
}

function stats(feats: Features): { mean: Float32Array; std: Float32Array } {
  const mean = new Float32Array(DIMS);
  const std = new Float32Array(DIMS);
  for (let f = 0; f < feats.n; f++)
    for (let d = 0; d < DIMS; d++) mean[d] += feats.frames[f * DIMS + d];
  for (let d = 0; d < DIMS; d++) mean[d] /= Math.max(1, feats.n);
  for (let f = 0; f < feats.n; f++)
    for (let d = 0; d < DIMS; d++) {
      const v = feats.frames[f * DIMS + d] - mean[d];
      std[d] += v * v;
    }
  for (let d = 0; d < DIMS; d++) std[d] = Math.max(1e-3, Math.sqrt(std[d] / Math.max(1, feats.n)));
  return { mean, std };
}

function dtwPath(a: Features, b: Features): [number, number][] {
  const N = a.n;
  const M = b.n;
  const INF = 1e9;
  const band = Math.max(20, Math.floor(0.4 * Math.max(N, M)));
  const cost = new Float32Array(N * M).fill(INF);
  const dist = (i: number, j: number): number => {
    let s = 0;
    for (let d = 0; d < DIMS; d++) {
      const v = a.frames[i * DIMS + d] - b.frames[j * DIMS + d];
      s += v * v;
    }
    return Math.sqrt(s);
  };
  for (let i = 0; i < N; i++) {
    const center = Math.floor((i / N) * M);
    const lo = Math.max(0, center - band);
    const hi = Math.min(M - 1, center + band);
    for (let j = lo; j <= hi; j++) {
      const c = dist(i, j);
      const p1 = i > 0 && j > 0 ? cost[(i - 1) * M + j - 1] : i === 0 && j === 0 ? 0 : INF;
      const p2 = i > 0 ? cost[(i - 1) * M + j] : INF;
      const p3 = j > 0 ? cost[i * M + j - 1] : INF;
      cost[i * M + j] = c + Math.min(p1, p2, p3);
    }
  }
  const path: [number, number][] = [];
  let i = N - 1;
  let j = M - 1;
  while (i > 0 || j > 0) {
    path.push([i, j]);
    if (i === 0) j--;
    else if (j === 0) i--;
    else {
      const d = cost[(i - 1) * M + j - 1];
      const u = cost[(i - 1) * M + j];
      const l = cost[i * M + j - 1];
      if (d <= u && d <= l) {
        i--;
        j--;
      } else if (u <= l) i--;
      else j--;
    }
  }
  path.push([0, 0]);
  path.reverse();
  return path;
}

function runs(flags: boolean[], minLen: number): [number, number][] {
  const out: [number, number][] = [];
  let s = -1;
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] && s < 0) s = i;
    if ((!flags[i] || i === flags.length - 1) && s >= 0) {
      const e = flags[i] ? i + 1 : i;
      if (e - s >= minLen) out.push([s, e]);
      s = -1;
    }
  }
  return out;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Mean log-amplitude over voiced frames: the buffer's own speaking level. */
function levelOffset(feats: Features): number {
  let sum = 0;
  let n = 0;
  for (let f = 0; f < feats.n; f++) {
    if (!feats.voiced[f]) continue;
    sum += feats.frames[f * DIMS];
    n++;
  }
  return n ? sum / n : 0;
}

/** Strip absolute level so a boosted reference wav scores like a quiet one. */
function removeLevel(feats: Features, off: number): void {
  if (!off) return;
  for (let f = 0; f < feats.n; f++) {
    const base = f * DIMS;
    feats.frames[base] -= off;
    for (let d = 3; d < DIMS; d++) feats.frames[base + d] -= 2 * off;
  }
}

export async function scoreAttempt(refBuf: AudioBuffer, userBuf: AudioBuffer): Promise<ScoreResult> {
  const ref = extract(mono16k(refBuf));
  const user = extract(mono16k(userBuf));
  removeLevel(ref, levelOffset(ref));
  removeLevel(user, levelOffset(user));
  const { mean, std } = stats(ref);
  normalize(ref, mean, std);
  normalize(user, mean, std);
  const path = dtwPath(ref, user);

  const userAtRef = new Int32Array(ref.n);
  {
    let p = 0;
    for (let i = 0; i < ref.n; i++) {
      while (p < path.length - 1 && path[p][0] < i) p++;
      userAtRef[i] = path[p][1];
    }
  }

  let refVoiced = 0;
  let matchedVoiced = 0;
  let rateLogSum = 0;
  let rateLogN = 0;
  let pronSum = 0;
  let pronN = 0;
  for (let i = 0; i < ref.n; i++) {
    if (!ref.voiced[i]) continue;
    refVoiced++;
    const j = userAtRef[i];
    if (user.voiced[j]) {
      matchedVoiced++;
      for (let d = 3; d < DIMS; d++) {
        const v = ref.frames[i * DIMS + d] - user.frames[j * DIMS + d];
        pronSum += v * v;
      }
      pronN++;
    }
  }
  // local rate over a 25-frame window along the path
  const win = 25;
  const rateAt = new Float32Array(ref.n).fill(1);
  for (let i = 0; i + win < ref.n; i += 5) {
    const dj = userAtRef[i + win] - userAtRef[i];
    const r = dj / win;
    if (r > 0.05) {
      for (let k = i; k < i + win && k < ref.n; k++) rateAt[k] = r;
      rateLogSum += Math.abs(Math.log(r));
      rateLogN++;
    }
  }
  const coverage = refVoiced ? matchedVoiced / refVoiced : 0;
  const timing = coverage < 0.3 ? 0 : clamp01(1 - (rateLogN ? rateLogSum / rateLogN : 0) / 0.5);
  const pronMean = pronN ? Math.sqrt(pronSum / pronN / BANDS) : 2;
  const pron = clamp01(1 - pronMean / 2.0);

  // extra pauses: unvoiced gaps BETWEEN the user's voiced runs that exceed a natural gap
  const voicedRuns = runs(user.voiced, 10);
  const issues: ScoreIssue[] = [];
  let extraPauseMs = 0;
  const refMs = (f: number) => (f * HOP * 1000) / REF_RATE;
  const userMs = (f: number) => (f * HOP * 1000) / REF_RATE;
  const refIndexOfUser = new Int32Array(user.n).fill(-1);
  for (let i = 0; i < ref.n; i++) {
    if (refIndexOfUser[userAtRef[i]] < 0) refIndexOfUser[userAtRef[i]] = i;
  }
  for (let g = 0; g + 1 < voicedRuns.length; g++) {
    const gapFrames = voicedRuns[g + 1][0] - voicedRuns[g][1];
    const gapMs = userMs(gapFrames);
    if (gapMs > 500) {
      extraPauseMs += gapMs - 300;
      const uf = voicedRuns[g][1];
      const ri = refIndexOfUser[uf] >= 0 ? refIndexOfUser[uf] : Math.floor((uf / user.n) * ref.n);
      issues.push({
        kind: "pause",
        startMs: refMs(Math.max(0, ri - 3)),
        endMs: refMs(Math.min(ref.n - 1, ri + 5)),
        text: `此处多停顿 ${Math.round(gapMs)}ms（原文连贯）`,
      });
    }
  }
  const pause = clamp01(1 - extraPauseMs / Math.max(1000, refMs(ref.n)) / 0.35);

  // missing: ref voiced runs where user is silent
  const missingFlags = ref.voiced.map((v, i) => v && !user.voiced[userAtRef[i]]);
  for (const [s, e] of runs(missingFlags, 30)) {
    issues.push({
      kind: "missing",
      startMs: refMs(s),
      endMs: refMs(e),
      text: `这段几乎没出声（漏读或音量太弱）`,
    });
  }
  // rush / lag from local rate
  const rushFlags = Array.from(rateAt, (r, i) => ref.voiced[i] && r < 0.85);
  const lagFlags = Array.from(rateAt, (r, i) => ref.voiced[i] && r > 1.2);
  for (const [s, e] of runs(rushFlags, 30))
    issues.push({ kind: "rush", startMs: refMs(s), endMs: refMs(e), text: "这里明显比原文快（抢读）" });
  for (const [s, e] of runs(lagFlags, 30))
    issues.push({ kind: "lag", startMs: refMs(s), endMs: refMs(e), text: "这里明显比原文慢（拖拍）" });
  // pronunciation deviation runs on voiced-voiced frames
  const pronFlags = new Array<boolean>(ref.n).fill(false);
  for (let i = 0; i < ref.n; i++) {
    if (!ref.voiced[i]) continue;
    const j = userAtRef[i];
    if (!user.voiced[j]) continue;
    let s = 0;
    for (let d = 3; d < DIMS; d++) {
      const v = ref.frames[i * DIMS + d] - user.frames[j * DIMS + d];
      s += v * v;
    }
    pronFlags[i] = Math.sqrt(s / BANDS) > 1.8;
  }
  for (const [s, e] of runs(pronFlags, 25))
    issues.push({ kind: "pron", startMs: refMs(s), endMs: refMs(e), text: "这段发音/音色与原文差异大" });

  issues.sort((a, b) => a.startMs - b.startMs);
  const score = Math.round(
    100 * (0.3 * coverage + 0.3 * timing + 0.2 * pause + 0.2 * pron)
  );
  const userVoicedFrames = user.voiced.filter(Boolean).length;
  const refVoicedFrames = Math.max(1, refVoiced);
  const rateRatio = userVoicedFrames / refVoicedFrames;
  const step = Math.max(1, Math.floor(path.length / 60));
  const viz: [number, number][] = [];
  for (let p = 0; p < path.length; p += step) viz.push([path[p][0] / ref.n, path[p][1] / user.n]);
  return {
    score,
    coverage,
    timing,
    pause,
    pron,
    refDurationMs: refMs(ref.n),
    userDurationMs: userMs(user.n),
    rateRatio,
    issues,
    path: viz,
  };
}

/** Approximate per-word time spans by distributing words over the reference span. */
export function wordSpans(text: string, refMsTotal: number): { word: string; start: number; end: number }[] {
  const words = text.split(/\s+/).filter(Boolean);
  const totalChars = words.reduce((a, w) => a + w.length, 0) || 1;
  let cur = 0;
  return words.map((w) => {
    const dur = (w.length / totalChars) * refMsTotal;
    const span = { word: w, start: cur, end: cur + dur };
    cur += dur;
    return span;
  });
}
