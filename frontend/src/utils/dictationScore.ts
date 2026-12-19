/** Offline dictation scoring: normalize, align by LCS, grade word by word. */

export type WordStatus = "ok" | "near" | "wrong" | "missing";

export interface GradedWord {
  raw: string; // reference spelling, case kept as in the subtitle
  status: WordStatus; // ok 绿 / near 小写错 黄 / wrong 红 / missing 灰下划线
  typed: string; // what landed in this slot; "" when the word was skipped
}

export interface GradedAttempt {
  raw: string;
  extra: boolean; // nothing in the reference matched this token
}

export interface DictationResult {
  score: number; // 0-100 weighted grade
  accuracy: number; // 0-100 share of words spelled exactly right
  total: number;
  matched: number;
  near: number;
  wrong: number;
  missing: number;
  extra: number;
  firstErrorIndex: number; // words.length when perfect
  words: GradedWord[];
  attempt: GradedAttempt[];
  hints: string[]; // punctuation / case notes: never cost points
}

const DIACRITICS = /[\u0300-\u036f]/g;
// Contractions are graded leniently: "dont" == "don't". Other punctuation splits.
const APOSTROPHES = /['’]/g;
const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;
// Hyphens and apostrophes are never reported: both are inside word tokens, so
// writing "re-re-re" or "re re re" grades the same.
const MARKS = /[,.;:!?()“”‘'«»…]/g;
const MARK_NAMES: Record<string, string> = {
  ",": "逗号 ,",
  ".": "句号 .",
  ";": "分号 ;",
  ":": "冒号 :",
  "!": "感叹号 !",
  "?": "问号 ?",
  "“": "前引号 “",
  "”": "后引号 ”",
  "‘": "单引号 ‘",
  "«": "«»",
  "»": "«»",
  "(": "括号 (",
  ")": "括号 )",
  "…": "省略号 …",
};

function normalize(raw: string): string {
  return raw.normalize("NFD").replace(DIACRITICS, "").replace(APOSTROPHES, "").toLowerCase();
}

// Only flag a capitalisation slip when the letters line up one-to-one: dropping the
// apostrophe in "I've" is a punctuation miss, not a case mistake.
function caseOnly(reference: string, written: string): boolean {
  return (
    reference !== written &&
    reference.length === written.length &&
    reference.toLowerCase() === written.toLowerCase()
  );
}

function scan(text: string): string[] {
  return text.match(WORD) ?? [];
}

/** True when the two words differ by exactly one insert / delete / replace. */
function isTypo(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  if (i === short.length) return true; // the tail is one letter long or missing
  if (short.length === long.length) return short.slice(i + 1) === long.slice(i + 1);
  return short.slice(i) === long.slice(i + 1);
}

/** Matched index pairs of the longest common subsequence (ascending in both). */
function lcsPairs(a: string[], b: string[]): Array<[number, number]> {
  const m = a.length;
  const n = b.length;
  const table: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

function markCounts(text: string): Map<string, number> {
  const out = new Map<string, number>();
  // drop the word tokens first so the apostrophe inside "don't" isn't read as a quote
  for (const mark of text.replace(WORD, " ").match(MARKS) ?? []) {
    out.set(mark, (out.get(mark) ?? 0) + 1);
  }
  return out;
}

function punctuationHints(reference: string, answer: string): string[] {
  const written = markCounts(answer);
  const wanted = markCounts(reference);
  const notes: string[] = [];
  wanted.forEach((count, mark) => {
    const diff = (written.get(mark) ?? 0) - count;
    const name = MARK_NAMES[mark] ?? mark;
    if (diff < 0) notes.push(`漏了 ${-diff} 个${name}`);
    else if (diff > 0) notes.push(`多写了 ${diff} 个${name}`);
  });
  written.forEach((count, mark) => {
    if (!wanted.has(mark)) notes.push(`多了 ${count} 个${MARK_NAMES[mark] ?? mark}`);
  });
  return notes;
}

export function scoreDictation(answer: string, reference: string): DictationResult {
  const refRaw = scan(reference);
  const ansRaw = scan(answer);
  const words = refRaw.map(normalize);
  const typed = ansRaw.map(normalize);
  const pairs = lcsPairs(words, typed);

  const status: WordStatus[] = words.map(() => "missing");
  const slot: string[] = words.map(() => "");
  const attemptExtra: boolean[] = ansRaw.map(() => true);
  pairs.forEach(([ri, aj]) => {
    status[ri] = "ok";
    slot[ri] = ansRaw[aj];
    attemptExtra[aj] = false;
  });

  // Inside each unmatched run, pair reference and attempt tokens front to back:
  // those read as typos, only the leftovers are skipped words.
  let lastRef = -1;
  let lastAtt = -1;
  for (const [ri, aj] of [...pairs, [words.length, ansRaw.length] as [number, number]]) {
    const shared = Math.min(ri - lastRef - 1, aj - lastAtt - 1);
    for (let k = 0; k < shared; k++) {
      const r = lastRef + 1 + k;
      const a = lastAtt + 1 + k;
      status[r] = isTypo(words[r], typed[a]) ? "near" : "wrong";
      slot[r] = ansRaw[a];
      attemptExtra[a] = false;
    }
    if (ri < words.length) {
      lastRef = ri;
      lastAtt = aj;
    }
  }

  const graded: GradedWord[] = refRaw.map((raw, i) => ({ raw, status: status[i], typed: slot[i] }));
  const counts = { ok: 0, near: 0, wrong: 0, missing: 0 };
  status.forEach((s) => (counts[s] += 1));
  const extras = attemptExtra.filter(Boolean).length;

  // 小错扣四分之一、错词减半、漏词不给分、多写倒扣
  const weighted =
    (100 * (counts.ok + 0.75 * counts.near + 0.5 * counts.wrong - 0.5 * extras)) / Math.max(words.length, 1);
  const firstErrorIndex = status.findIndex((s) => s !== "ok");

  const caseNotes: string[] = [];
  pairs.forEach(([ri, aj]) => {
    if (caseOnly(refRaw[ri], ansRaw[aj]) && caseNotes.length < 3) {
      caseNotes.push(`第 ${ri + 1} 词应写「${refRaw[ri]}」`);
    }
  });

  const hints = [
    ...punctuationHints(reference, answer).map((h) => `标点：${h}`),
    ...(caseNotes.length ? [`大小写：${caseNotes.join("、")}`] : []),
  ];

  return {
    score: Math.max(0, Math.min(100, Math.round(weighted))),
    accuracy: Math.round((100 * counts.ok) / Math.max(words.length, 1)),
    total: words.length,
    matched: counts.ok,
    near: counts.near,
    wrong: counts.wrong,
    missing: counts.missing,
    extra: extras,
    firstErrorIndex: firstErrorIndex === -1 ? words.length : firstErrorIndex,
    words: graded,
    attempt: ansRaw.map((raw, i) => ({ raw, extra: attemptExtra[i] })),
    hints,
  };
}

export function mistakeWords(result: DictationResult): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  result.words.forEach((w) => {
    if (w.status === "ok") return;
    const key = normalize(w.raw);
    if (key.length < 2 || seen.has(key)) return;
    seen.add(key);
    out.push(w.raw);
  });
  return out;
}
