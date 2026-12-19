import { useEffect, useMemo, useRef, useState } from "react";

interface WordToken {
  leading: string;
  core: string;
  trailing: string;
}

function splitSentence(text: string): WordToken[] {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((raw) => {
      const m = raw.match(/^([^A-Za-z0-9']*)([A-Za-z0-9']+)([^A-Za-z0-9']*)$/);
      if (!m) return { leading: "", core: raw, trailing: "" };
      return { leading: m[1], core: m[2], trailing: m[3] };
    })
    .filter((t) => t.core.length > 0);
}

function normWord(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9']/g, "");
}

export default function EarthwormTrainer({
  sentenceText,
  onPlay,
  onComplete,
  onNext,
}: {
  sentenceText: string;
  onPlay: () => void;
  onComplete: (scorePct: number) => void;
  onNext?: () => void;
}) {
  const tokens = useMemo(() => splitSentence(sentenceText), [sentenceText]);
  const [curIdx, setCurIdx] = useState(0);
  const [typed, setTyped] = useState("");
  const [wrongFlash, setWrongFlash] = useState(false);
  const [hintLevel, setHintLevel] = useState<0 | 1 | 2>(0); // 0=hidden, 1=first letter, 2=full word
  const [mistakes, setMistakes] = useState(0);
  const [peeks, setPeeks] = useState(0);
  const [done, setDone] = useState(false);
  const [finalScore, setFinalScore] = useState(100);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setCurIdx(0);
    setTyped("");
    setWrongFlash(false);
    setHintLevel(0);
    setMistakes(0);
    setPeeks(0);
    setDone(false);
    setFinalScore(100);
    window.setTimeout(() => inputRef.current?.focus(), 60);
  }, [sentenceText]);

  const current = tokens[curIdx];

  function finish(nextMistakes: number, nextPeeks: number) {
    const total = Math.max(tokens.length, 1);
    const penalty = nextMistakes * 8 + nextPeeks * 15;
    const score = Math.max(40, Math.min(100, Math.round(100 - (penalty / total))));
    setFinalScore(score);
    setDone(true);
    onComplete(score);
  }

  function submitCurrentWord(rawVal: string) {
    if (!current || done) return;
    const target = normWord(current.core);
    const got = normWord(rawVal);
    if (!got) return;

    if (got === target) {
      setTyped("");
      setHintLevel(0);
      setWrongFlash(false);
      if (curIdx + 1 >= tokens.length) {
        finish(mistakes, peeks);
      } else {
        setCurIdx((i) => i + 1);
      }
    } else {
      setMistakes((m) => m + 1);
      setWrongFlash(true);
      window.setTimeout(() => setWrongFlash(false), 320);
    }
  }

  function handleChange(val: string) {
    if (done) return;
    if (val.endsWith(" ")) {
      submitCurrentWord(val.trim());
      return;
    }
    setTyped(val);
    if (wrongFlash) setWrongFlash(false);
  }

  function handleHint(level: 1 | 2) {
    if (done || !current) return;
    if (hintLevel < level) {
      setHintLevel(level);
      setPeeks((p) => p + (level === 2 ? 1 : 0));
    }
    inputRef.current?.focus();
  }

  if (tokens.length === 0) return null;

  return (
    <div className="card mt-4 space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-2">
        <span>逐词拼打 · 输入单词后按空格或回车</span>
        <span className="font-mono">
          {Math.min(curIdx + (done ? 0 : 1), tokens.length)} / {tokens.length} 词
          {mistakes > 0 ? ` · 错 ${mistakes}` : ""}
        </span>
      </div>

      {/* 单词下划线槽位 */}
      <div
        className="flex flex-wrap items-baseline justify-center gap-x-2.5 gap-y-4 rounded-xl border border-ink-1/10 bg-night-900/40 px-4 py-6"
        onClick={() => inputRef.current?.focus()}
      >
        {tokens.map((tok, i) => {
          const solved = done || i < curIdx;
          const active = !done && i === curIdx;
          let slotText = "";
          if (solved) {
            slotText = tok.core;
          } else if (active && hintLevel === 2) {
            slotText = tok.core;
          } else if (active && hintLevel === 1) {
            slotText = tok.core.slice(0, 1) + "_".repeat(Math.max(1, tok.core.length - 1));
          } else {
            slotText = "";
          }
          const minWidthCh = Math.max(3, tok.core.length + 0.5);

          return (
            <span key={`${i}-${tok.core}`} className="inline-flex items-baseline text-lg md:text-xl">
              {tok.leading && <span className="text-ink-2">{tok.leading}</span>}
              <span
                className={`inline-block min-h-[1.75rem] border-b-2 px-1 text-center font-mono font-bold transition ${
                  solved
                    ? "border-mint/60 text-mint"
                    : active
                      ? wrongFlash
                        ? "border-rose-500 text-rose-500 animate-pulse"
                        : "border-glow text-ink-hi"
                      : "border-ink-1/25 text-ink-2"
                }`}
                style={{ minWidth: `${minWidthCh}ch` }}
              >
                {active && typed ? typed : slotText || " "}
              </span>
              {tok.trailing && <span className="text-ink-2">{tok.trailing}</span>}
            </span>
          );
        })}
      </div>

      {/* 输入框（兼容 Mac 键盘 & iPad 软键盘） */}
      {!done ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <input
              ref={inputRef}
              type="text"
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(e) => handleChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitCurrentWord(typed);
                } else if (e.key === "Tab") {
                  e.preventDefault();
                  onPlay();
                }
              }}
              placeholder={current ? `输入第 ${curIdx + 1} 个词（空格确认 / Tab 重听）` : ""}
              className={`input flex-1 font-mono text-base ${wrongFlash ? "!border-rose-500" : ""}`}
            />
            <button
              type="button"
              className="btn-primary h-10 !px-4 text-xs"
              onClick={() => submitCurrentWord(typed)}
            >
              确认
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={onPlay}>
                ↺ 重听 (Tab)
              </button>
              <button
                type="button"
                className="btn-ghost !px-3 !py-1.5 text-xs"
                onClick={() => handleHint(1)}
              >
                首字母提示
              </button>
              <button
                type="button"
                className="btn-ghost !px-3 !py-1.5 text-xs"
                onClick={() => handleHint(2)}
              >
                偷看本词
              </button>
            </div>
            <span className="text-[11px] text-ink-2">进度实时同步 Mac / iPad</span>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-mint/30 bg-mint/10 px-4 py-3">
          <div className="text-sm font-bold text-mint">
            本句拼打完成 · 得分 {finalScore}（已同步至学习记录与北极星统计）
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn-ghost !px-3 !py-1.5 text-xs"
              onClick={() => {
                setCurIdx(0);
                setTyped("");
                setMistakes(0);
                setPeeks(0);
                setHintLevel(0);
                setDone(false);
              }}
            >
              再练一遍
            </button>
            {onNext && (
              <button type="button" className="btn-primary !px-3 !py-1.5 text-xs" onClick={onNext}>
                下一句 →
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
