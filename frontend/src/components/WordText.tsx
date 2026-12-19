import { TONE, type Tone } from "../utils/tone";

/**
 * 词级染色文本（升级计划 5.3）：听写的 ok/near/wrong/missing 与跟读的问题词高亮共用一个渲染口，
 * 颜色只从 `utils/tone.ts` 出，页面里不再各自写一套 class。
 * 每个词都带 `label`（写对 / 偏快 / 漏读…），颜色之外还有一层文字与 aria，色弱用户读得出来。
 */
export interface MarkedWord {
  text: string;
  /** 听写四档，配色与 ScoreBadge 同源 */
  tone?: Tone;
  /** 跟读问题档自带配色时用这个，优先级低于 tone */
  className?: string;
  /** 颜色之外的文字说明 */
  label?: string;
}

export default function WordText({
  words,
  onWord,
  className = "",
}: {
  words: MarkedWord[];
  onWord?: (index: number, word: MarkedWord) => void;
  className?: string;
}) {
  return (
    <p className={`leading-relaxed ${className}`}>
      {words.map((w, i) => {
        const cls = w.tone ? TONE[w.tone].word : (w.className ?? "");
        const label = w.label ?? (w.tone ? TONE[w.tone].label : undefined);
        const aria = label ? `${w.text}：${label}` : undefined;
        const key = `${i}-${w.text}`;
        if (!onWord) {
          return (
            <span key={key} className={cls} title={label} aria-label={aria}>
              {w.text}
              {i < words.length - 1 ? " " : ""}
            </span>
          );
        }
        return (
          <span key={key}>
            <button
              type="button"
              onClick={() => onWord(i, w)}
              className={`inline rounded-sm px-0.5 transition hover:bg-white/20 ${cls}`}
              title={label}
              aria-label={aria}
            >
              {w.text}
            </button>
            {i < words.length - 1 ? " " : ""}
          </span>
        );
      })}
    </p>
  );
}
