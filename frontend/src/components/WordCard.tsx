import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import Modal from "./Modal";
import { createVocabulary, explainWithAi, lookupDictionary } from "../api";
import { ApiError } from "../api/client";
import type { DictHit } from "../types";
import { fmtMs } from "../utils/format";

interface Props {
  /** the selected word / short phrase */
  word: string;
  /** where it was selected, so the card can jump back to the原片 moment */
  sentence?: { id: number; text_en: string; start_ms: number } | null;
  lessonId?: number | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}

/**
 * Selection-driven vocabulary card: the offline dictionary fills 音标/释义 so
 * adding a word is a two-click job, and the sentence context is stored with it.
 */
export default function WordCard({ word, sentence, lessonId, onClose, onSaved }: Props) {
  const [hit, setHit] = useState<DictHit | null>(null);
  const [phonetic, setPhonetic] = useState("");
  const [meaning, setMeaning] = useState("");
  const [alsoReview, setAlsoReview] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState<'grammar' | 'tech_context' | null>(null);
  const [aiText, setAiText] = useState<string | null>(null);
  const [aiTitle, setAiTitle] = useState<string>('');
  const edited = useRef(false);

  useEffect(() => {
    let alive = true;
    setHit(null);
    setError(null);
    lookupDictionary(word)
      .then((d) => {
        if (!alive) return;
        setHit(d);
        if (!edited.current) {
          setPhonetic(d.phonetic);
          setMeaning(d.meaning_zh);
        }
      })
      .catch(() => {
        if (alive) setHit(null);
      });
    return () => {
      alive = false;
    };
  }, [word]);

  async function askAi(mode: "grammar" | "tech_context") {
    setAiLoading(mode);
    setAiText(null);
    setAiTitle(mode === "grammar" ? "AI 句法拆解" : "AI 技术语境");
    try {
      const targetText = mode === "grammar" ? (sentence?.text_en || word) : word;
      const res = await explainWithAi({
        text: targetText,
        mode,
        context: sentence?.text_en ?? "",
      });
      setAiText(res.explanation);
    } catch (e) {
      setAiText(e instanceof Error ? `请求失败：${e.message}` : "AI 解释请求失败");
    } finally {
      setAiLoading(null);
    }
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await createVocabulary({
        word,
        phonetic,
        meaning_zh: meaning,
        example: sentence?.text_en ?? "",
        lesson_id: lessonId ?? null,
        sentence_id: sentence?.id ?? null,
        timestamp_sec: sentence ? Math.round(sentence.start_ms / 1000) : 0,
        auto_review: alsoReview,
      });
      onSaved(alsoReview ? `「${word}」已加入生词本与复习 ✓` : `「${word}」已加入生词本 ✓`);
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        onSaved(`「${word}」已在生词本`);
        onClose();
        return;
      }
      setError(e instanceof Error ? e.message : "加入生词本失败");
      setSaving(false);
    }
  }

  return (
    <Modal open onClose={onClose} dismissible={!saving} title={<span className="font-mono">{word}</span>}>
      <div>
        <div className="mb-1 flex items-baseline gap-3">
          <h2 className="sr-only">{word}</h2>
          {hit?.phonetic && <span className="text-sm text-ink-2">/{hit.phonetic}/</span>}
          {hit && hit.source !== "exact" && (
            <span className="rounded-full bg-glow/15 px-2 py-0.5 text-[10px] text-mint">
              {hit.source === "lemma" ? `原形 ${hit.lemma || hit.word}` : "词典未收录"}
            </span>
          )}
        </div>

        <p className="mb-3 whitespace-pre-line text-sm leading-relaxed text-ink-1">
          {hit?.meaning_zh || (hit ? "（词典无释义，可手动补充）" : "正在查词典…")}
        </p>

        <div className="mb-4 flex items-center gap-2">
          <button
            type="button"
            className="btn-primary flex-1 text-sm"
            disabled={saving}
            onClick={save}
          >
            {saving ? "保存中…" : alsoReview ? "⚡ 一键收藏并加入 FSRS 复习" : "加入生词本"}
          </button>
        </div>

        <div className="mb-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-ghost !px-3 !py-1.5 text-xs"
            disabled={aiLoading !== null}
            onClick={() => askAi("grammar")}
          >
            {aiLoading === "grammar" ? "拆解中…" : "✨ AI 句法拆解"}
          </button>
          <button
            type="button"
            className="btn-ghost !px-3 !py-1.5 text-xs"
            disabled={aiLoading !== null}
            onClick={() => askAi("tech_context")}
          >
            {aiLoading === "tech_context" ? "解释中…" : "🧠 AI 技术语境"}
          </button>
        </div>

        {(aiLoading || aiText) && (
          <div className="mb-4 rounded-xl border border-glow/25 bg-primary-soft/40 p-3 text-xs leading-relaxed text-ink-1">
            <div className="mb-1 font-bold text-glow-soft">{aiTitle || "AI 解释"}</div>
            <p className="whitespace-pre-line">{aiLoading ? "正在调用 AI 模型 生成解释…" : aiText}</p>
          </div>
        )}

        {hit && hit.forms.length > 0 && (
          <p className="mb-3 text-xs text-ink-2">
            {hit.forms.map((f) => `${f.label} ${f.word}`).join(" · ")}
          </p>
        )}

        {sentence && (
          <div className="mb-4 space-y-1 rounded-xl border border-night-600 bg-night-900/60 p-3">
            <p className="text-xs italic leading-relaxed text-ink-2">{sentence.text_en}</p>
            <Link
              className="text-[11px] text-mint hover:underline"
              to={`/lesson/${lessonId}?t=${Math.round(sentence.start_ms / 1000)}&sentence=${sentence.id}`}
            >
              ↩ 跳回原片 {fmtMs(sentence.start_ms)}
            </Link>
          </div>
        )}

        <div className="space-y-3">
          <div>
            <label className="label" htmlFor="wc-phonetic">音标</label>
            <input
              id="wc-phonetic"
              className="input"
              value={phonetic}
              placeholder="/…/"
              onChange={(e) => {
                edited.current = true;
                setPhonetic(e.target.value);
              }}
            />
          </div>
          <div>
            <label className="label" htmlFor="wc-meaning">中文释义</label>
            <textarea
              id="wc-meaning"
              className="input min-h-[3.5rem]"
              value={meaning}
              placeholder="（可稍后在生词本补充）"
              onChange={(e) => {
                edited.current = true;
                setMeaning(e.target.value);
              }}
            />
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink-1">
            <input
              type="checkbox"
              className="h-4 w-4 accent-mint"
              checked={alsoReview}
              onChange={(e) => setAlsoReview(e.target.checked)}
            />
            同时加入复习队列
          </label>
        </div>

        {error && <p className="mt-3 text-xs text-rose-400">{error}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-ghost" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn-primary" disabled={saving} onClick={save}>
            {saving ? "保存中…" : "加入生词本"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
