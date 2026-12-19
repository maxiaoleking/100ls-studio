import { useCallback, useEffect, useRef, useState } from "react";
import Skeleton from "../components/Skeleton";
import Modal from "../components/Modal";
import { toast } from "../components/Toast";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  addReviewItem,
  createPattern,
  createPhrase,
  createVocabulary,
  deletePattern,
  deletePhrase,
  deleteVocabulary,
  exportAllData,
  exportVocabulary,
  getKnowledgeCounts,
  getPatterns,
  getPhrases,
  getVocabulary,
  removeReviewItem,
  updatePattern,
  updatePhrase,
  updateVocabulary,
} from "../api";
import { fetchFrameBlobUrl } from "../api/client";
import type { KnowledgeCounts, Phrase, ReviewState, SentencePattern, Vocabulary } from "../types";
import MasteryDots from "../components/MasteryDots";
import EmptyState from "../components/EmptyState";
import { fmtSeconds, timeAgo } from "../utils/format";

type Tab = "vocabulary" | "phrase" | "pattern";

const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: "vocabulary", label: "单词", icon: "📖" },
  { key: "phrase", label: "短语", icon: "🔗" },
  { key: "pattern", label: "句型", icon: "🧩" },
];

const REVIEW_TYPE: Record<Tab, string> = {
  vocabulary: "vocabulary",
  phrase: "phrase",
  pattern: "pattern",
};

type ExportKey = "csv" | "anki" | "json";

const EXPORTS: { key: ExportKey; label: string; hint: string }[] = [
  { key: "csv", label: "生词本 CSV", hint: "Excel / Numbers 双击打开不乱码" },
  { key: "anki", label: "Anki 导入文件", hint: "TSV 自带字段名，2.1.55+ 直接映射" },
  { key: "json", label: "全部学习数据 JSON", hint: "进度 / 评分 / 复习卡 / XP 流水" },
];

const STATE_CHIP: Record<string, string> = {
  new: "bg-ink-1/10 text-ink-2",
  learning: "bg-amber2/15 text-amber2",
  familiar: "bg-glow/15 text-glow-soft",
  mastered: "bg-mint/15 text-mint",
};
const STATE_LABEL: Record<string, string> = {
  new: "未复习",
  learning: "学习中",
  familiar: "熟悉",
  mastered: "已掌握",
};

const EMPTY_HINT: Record<Tab, { icon: string; title: string; hint: ReactNode }> = {
  vocabulary: {
    icon: "📖",
    title: "还没有收藏单词",
    hint: (
      <>
        不用手打 —— 在播放器里划住任意英文单词，点弹出的「加入生词本」就会自动带上音标、释义和原片上下文。
      </>
    ),
  },
  phrase: {
    icon: "🔗",
    title: "还没有收藏短语",
    hint: <>划词时一次选中两三个词（例如 look forward to），存进来的就是短语。</>,
  },
  pattern: {
    icon: "🧩",
    title: "还没有记录句型",
    hint: <>句型适合手动整理：把一课里反复出现的表达抄成一张卡，复习时按整句输出。</>,
  },
};

function ReviewBadge({ review }: { review?: ReviewState | null }) {
  if (!review?.in_review)
    return <span className="chip bg-ink-1/5 text-ink-2">未加入复习</span>;
  return (
    <span className="inline-flex items-center gap-2">
      <span className={`chip ${STATE_CHIP[review.state] ?? STATE_CHIP.new}`}>
        {STATE_LABEL[review.state] ?? review.state}
      </span>
      <MasteryDots mastery={Math.round(review.mastery_score * 5)} />
      <span className="text-[11px] text-ink-2">×{review.review_count}</span>
    </span>
  );
}

interface FormState {
  word: string;
  phonetic: string;
  meaning_zh: string;
  example: string;
  text: string;
  pattern: string;
  examples: string; // newline-separated
}
const EMPTY_FORM: FormState = {
  word: "", phonetic: "", meaning_zh: "", example: "", text: "", pattern: "", examples: "",
};

export default function Knowledge() {
  const [tab, setTab] = useState<Tab>("vocabulary");
  const [q, setQ] = useState("");
  const [vocab, setVocab] = useState<Vocabulary[]>([]);
  const [phrases, setPhrases] = useState<Phrase[]>([]);
  const [patterns, setPatterns] = useState<SentencePattern[]>([]);
  const [counts, setCounts] = useState<KnowledgeCounts>({ vocabulary: 0, phrase: 0, pattern: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState<ExportKey | null>(null);


  // 菜单开着时点别处就该收起来，不然会盖住列表
  useEffect(() => {
    if (!exportOpen) return;
    const close = () => setExportOpen(false);
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
    };
  }, [exportOpen]);

  async function runExport(key: ExportKey) {
    setExportOpen(false);
    setExporting(key);
    try {
      const filename = key === "json" ? await exportAllData() : await exportVocabulary(key);
      toast(`已导出 ${filename}`, { kind: "success" });
    } catch (e) {
      toast(e instanceof Error ? e.message : "导出失败", { kind: "error" });
    } finally {
      setExporting(null);
    }
  }

  const loadCounts = useCallback(() => {
    getKnowledgeCounts().then(setCounts).catch(() => {});
  }, []);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    const req =
      tab === "vocabulary" ? getVocabulary(q) : tab === "phrase" ? getPhrases(q) : getPatterns(q);
    req
      .then((data) => {
        if (tab === "vocabulary") setVocab(data as Vocabulary[]);
        else if (tab === "phrase") setPhrases(data as Phrase[]);
        else setPatterns(data as SentencePattern[]);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"))
      .finally(() => setLoading(false));
  }, [tab, q]);

  useEffect(load, [load]);
  useEffect(loadCounts, [loadCounts]);

  function openAdd() {
    setEditId(null);
    setForm(EMPTY_FORM);
    setShowForm(true);
  }

  function openEditVocab(v: Vocabulary) {
    setEditId(v.id);
    setForm({ ...EMPTY_FORM, word: v.word, phonetic: v.phonetic, meaning_zh: v.meaning_zh, example: v.example });
    setShowForm(true);
  }
  function openEditPhrase(p: Phrase) {
    setEditId(p.id);
    setForm({ ...EMPTY_FORM, text: p.text, meaning_zh: p.meaning_zh, example: p.example });
    setShowForm(true);
  }
  function openEditPattern(s: SentencePattern) {
    setEditId(s.id);
    setForm({ ...EMPTY_FORM, pattern: s.pattern, meaning_zh: s.meaning_zh, examples: (s.examples ?? []).join("\n") });
    setShowForm(true);
  }

  async function submit() {
    setSaving(true);
    setError(null);
    try {
      if (tab === "vocabulary") {
        const body = { word: form.word, phonetic: form.phonetic, meaning_zh: form.meaning_zh, example: form.example };
        if (editId) await updateVocabulary(editId, body);
        else await createVocabulary(body);
      } else if (tab === "phrase") {
        const body = { text: form.text, meaning_zh: form.meaning_zh, example: form.example };
        if (editId) await updatePhrase(editId, body);
        else await createPhrase(body);
      } else {
        const examples = form.examples.split("\n").map((s) => s.trim()).filter(Boolean);
        const body = { pattern: form.pattern, meaning_zh: form.meaning_zh, examples };
        if (editId) await updatePattern(editId, body);
        else await createPattern(body);
      }
      setShowForm(false);
      setForm(EMPTY_FORM);
      setEditId(null);
      toast(editId ? "已保存 ✓" : "已添加 ✓");
      load();
      loadCounts();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: number) {
    if (!window.confirm("确定删除？该条目的复习记录也会一并移除。")) return;
    try {
      if (tab === "vocabulary") await deleteVocabulary(id);
      else if (tab === "phrase") await deletePhrase(id);
      else await deletePattern(id);
      toast("已删除");
      load();
      loadCounts();
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败");
    }
  }

  async function toggleReview(id: number, review?: ReviewState | null) {
    const type = REVIEW_TYPE[tab];
    try {
      if (review?.in_review) await removeReviewItem(type, id);
      else await addReviewItem(type, id);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <header className="mb-5 flex items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-ink-hi">生词本</h1>
          <p className="mt-1 text-sm text-ink-2">积累单词 · 短语 · 句型，纳入间隔复习</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <div className="relative">
            <button
              className="btn-ghost text-xs"
              aria-haspopup="menu"
              aria-expanded={exportOpen}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setExportOpen((v) => !v)}
            >
              ⬇ 导出
            </button>
            {exportOpen && (
              <div
                role="menu"
                className="absolute right-0 z-20 mt-2 w-60 rounded-xl border border-ink-1/15 bg-night-900 p-1.5 shadow-xl"
              >
                {EXPORTS.map((x) => (
                  <button
                    key={x.key}
                    role="menuitem"
                    disabled={exporting !== null}
                    className="block w-full rounded-lg px-3 py-2 text-left hover:bg-ink-1/5 disabled:opacity-50"
                    onClick={() => void runExport(x.key)}
                  >
                    <span className="block text-sm text-ink-hi">{x.label}</span>
                    <span className="block text-xs text-ink-2">{x.hint}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <button className="btn-primary" onClick={openAdd}>
            + 添加
          </button>
        </div>
      </header>

      {/* tabs */}
      <div className="mb-4 flex gap-2">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => { setTab(t.key); setQ(""); }}
            className={`flex-1 rounded-xl border px-3 py-2 text-sm font-medium transition ${
              tab === t.key
                ? "border-glow/40 bg-glow/15 text-glow-soft"
                : "border-ink-1/10 bg-ink-1/5 text-ink-2 hover:text-ink-1"
            }`}
          >
            <span className="mr-1.5">{t.icon}</span>
            {t.label}
            <span className="ml-1.5 text-xs opacity-60">{counts[t.key]}</span>
          </button>
        ))}
      </div>

      {/* search */}
      <div className="mb-4 flex gap-2">
        <input
          className="input"
          placeholder={tab === "pattern" ? "搜索句型…" : "搜索英文或中文释义…"}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && load()}
        />
        <button className="btn-ghost shrink-0" onClick={load}>搜索</button>
      </div>

      {error && (
        <div className="mb-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">{error}</div>
      )}

      {loading ? (
        <div className="p-10"><Skeleton rows={5} /></div>
      ) : (
        /* 5.4：切 Tab 用 150ms 淡入，key 变更才会重播动画 */
        <div key={tab} className="tab-fade">
          {tab === "vocabulary" ? (
            <VocabList
              items={vocab}
              onAdd={openAdd}
              onEdit={openEditVocab}
              onDelete={remove}
              onToggleReview={toggleReview}
            />
          ) : tab === "phrase" ? (
            <PhraseList
              items={phrases}
              onAdd={openAdd}
              onEdit={openEditPhrase}
              onDelete={remove}
              onToggleReview={toggleReview}
            />
          ) : (
            <PatternList
              items={patterns}
              onAdd={openAdd}
              onEdit={openEditPattern}
              onDelete={remove}
              onToggleReview={toggleReview}
            />
          )}
        </div>
      )}

      {/* add / edit modal */}
      <Modal
        open={showForm}
        onClose={() => !saving && setShowForm(false)}
        dismissible={!saving}
        title={`${editId ? "编辑" : "添加"}${
          tab === "vocabulary" ? "单词" : tab === "phrase" ? "短语" : "句型"
        }`}
        footer={
          <>
            <button type="button" className="btn-ghost" disabled={saving} onClick={() => setShowForm(false)}>
              取消
            </button>
            <button type="button" className="btn-primary" disabled={saving} onClick={submit}>
              {saving ? "保存中…" : "保存"}
            </button>
          </>
        }
      >
        <div className="space-y-3">
          {tab === "vocabulary" && (
            <>
              <div>
                <label className="label" htmlFor="kf-word">单词 *</label>
                <input id="kf-word" className="input" value={form.word} autoFocus
                  onChange={(e) => setForm({ ...form, word: e.target.value })} placeholder="pursuit" />
              </div>
              <div>
                <label className="label" htmlFor="kf-phonetic">音标</label>
                <input id="kf-phonetic" className="input" value={form.phonetic}
                  onChange={(e) => setForm({ ...form, phonetic: e.target.value })} placeholder="/pərˈsuːt/" />
              </div>
            </>
          )}
          {tab === "phrase" && (
            <div>
              <label className="label" htmlFor="kf-text">短语 *</label>
              <input id="kf-text" className="input" value={form.text} autoFocus
                onChange={(e) => setForm({ ...form, text: e.target.value })} placeholder="look forward to" />
            </div>
          )}
          {tab === "pattern" && (
            <div>
              <label className="label" htmlFor="kf-pattern">句型 *</label>
              <input id="kf-pattern" className="input" value={form.pattern} autoFocus
                onChange={(e) => setForm({ ...form, pattern: e.target.value })} placeholder="I don't know how to..." />
            </div>
          )}

          <div>
            <label className="label" htmlFor="kf-meaning">中文释义</label>
            <input id="kf-meaning" className="input" value={form.meaning_zh}
              onChange={(e) => setForm({ ...form, meaning_zh: e.target.value })} placeholder="追求" />
          </div>

          {tab === "pattern" ? (
            <div>
              <label className="label" htmlFor="kf-examples">例句（每行一个）</label>
              <textarea id="kf-examples" className="input min-h-[80px]" value={form.examples}
                onChange={(e) => setForm({ ...form, examples: e.target.value })}
                placeholder={"I don't know how to swim.\nI don't know how to cook."} />
            </div>
          ) : (
            <div>
              <label className="label" htmlFor="kf-example">例句</label>
              <textarea id="kf-example" className="input min-h-[60px]" value={form.example}
                onChange={(e) => setForm({ ...form, example: e.target.value })} placeholder="The pursuit of happiness." />
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}

/* ---------------- list renderers ---------------- */

function Actions({
  review, onEdit, onDelete, onToggleReview,
}: {
  review?: ReviewState | null;
  onEdit: () => void;
  onDelete: () => void;
  onToggleReview: () => void;
}) {
  return (
    <div className="flex shrink-0 gap-1.5">
      <button
        className={`rounded-lg border px-2.5 py-1 text-xs transition ${
          review?.in_review
            ? "border-mint/40 text-mint hover:bg-mint/10"
            : "border-ink-1/15 text-ink-2 hover:bg-ink-1/5 hover:text-ink-1"
        }`}
        onClick={onToggleReview}
      >
        {review?.in_review ? "✓ 复习中" : "+ 复习"}
      </button>
      <button className="rounded-lg border border-ink-1/15 px-2.5 py-1 text-xs text-ink-2 transition hover:bg-ink-1/5 hover:text-ink-1" onClick={onEdit}>编辑</button>
      <button className="rounded-lg border border-rose-500/30 px-2.5 py-1 text-xs text-rose-400/80 transition hover:bg-rose-500/10" onClick={onDelete}>删除</button>
    </div>
  );
}

function Empty({ tab, onAdd }: { tab: Tab; onAdd: () => void }) {
  const hint = EMPTY_HINT[tab];
  return (
    <EmptyState
      icon={hint.icon}
      title={hint.title}
      hint={hint.hint}
      actionLabel={tab === "pattern" ? "+ 手动添加句型" : "去播放器划词收藏"}
      to={tab === "pattern" ? undefined : "/path"}
      onClick={tab === "pattern" ? onAdd : undefined}
      secondary={
        <span className="text-[11px] text-ink-2">
          收藏后可点「+ 复习」纳入间隔复习
        </span>
      }
    />
  );
}

/** 划词来源的条目：跳回原片 + 按需抽取画面（点击才请求，避免列表批量 ffmpeg）。 */
function SourceContext({
  kind,
  item,
}: {
  kind: "vocabulary" | "phrase";
  item: { id: number; lesson_id?: number | null; sentence_id?: number | null; timestamp_sec?: number };
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const held = useRef<string | null>(null);
  held.current = url;
  useEffect(() => () => { if (held.current) URL.revokeObjectURL(held.current); }, []);

  if (!item.lesson_id && !item.sentence_id) return null;
  const sec = item.timestamp_sec ?? 0;
  const params = new URLSearchParams();
  if (item.sentence_id) params.set("sentence", String(item.sentence_id));
  if (sec) params.set("t", String(sec));
  const query = params.toString();
  const to = item.lesson_id ? `/lesson/${item.lesson_id}${query ? `?${query}` : ""}` : null;

  function toggle() {
    if (visible) {
      setVisible(false);
      return;
    }
    if (url) {
      setVisible(true);
      return;
    }
    setState("loading");
    fetchFrameBlobUrl(kind, item.id)
      .then((next) => {
        setUrl(next);
        setVisible(true);
        setState("idle");
      })
      .catch(() => setState("error"));
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {to && (
        <Link
          to={to}
          className="chip bg-glow/15 text-glow-soft hover:bg-glow/25"
        >
          ↩ 跳回原片 {fmtSeconds(sec)}
        </Link>
      )}
      {item.sentence_id && (
        <button
          className="chip border border-ink-1/15 text-ink-2 transition hover:bg-ink-1/5 hover:text-ink-1 disabled:opacity-50"
          onClick={toggle}
          disabled={state === "loading"}
        >
          {state === "loading" ? "取画面中…" : visible ? "隐藏画面" : "🎬 当时画面"}
        </button>
      )}
      {state === "error" && <span className="text-[11px] text-rose-400">画面不可用</span>}
      {visible && url && (
        <img
          src={url}
          alt=""
          className="mt-2 w-full max-w-[260px] rounded-xl border border-ink-1/15 object-cover"
        />
      )}
    </div>
  );
}

function VocabList({ items, onAdd, onEdit, onDelete, onToggleReview }: {
  items: Vocabulary[];
  onAdd: () => void;
  onEdit: (v: Vocabulary) => void;
  onDelete: (id: number) => void;
  onToggleReview: (id: number, r?: ReviewState | null) => void;
}) {
  if (!items.length) return <Empty tab="vocabulary" onAdd={onAdd} />;
  return (
    <div className="space-y-2.5">
      {items.map((v) => (
        <div key={v.id} className="card flex items-start justify-between gap-4 p-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-lg font-bold text-ink-hi">{v.word}</span>
              {v.phonetic && <span className="font-mono text-xs text-glow-soft">{v.phonetic}</span>}
            </div>
            {v.meaning_zh && <p className="mt-1 text-sm text-ink-1">{v.meaning_zh}</p>}
            {v.example && <p className="mt-1.5 text-sm italic text-ink-2">{v.example}</p>}
            <SourceContext kind="vocabulary" item={v} />
            <div className="mt-2 flex items-center gap-3">
              <ReviewBadge review={v.review} />
              <span className="text-[11px] text-ink-2">{timeAgo(v.created_at)}</span>
            </div>
          </div>
          <Actions review={v.review} onEdit={() => onEdit(v)} onDelete={() => onDelete(v.id)} onToggleReview={() => onToggleReview(v.id, v.review)} />
        </div>
      ))}
    </div>
  );
}

function PhraseList({ items, onAdd, onEdit, onDelete, onToggleReview }: {
  items: Phrase[];
  onAdd: () => void;
  onEdit: (p: Phrase) => void;
  onDelete: (id: number) => void;
  onToggleReview: (id: number, r?: ReviewState | null) => void;
}) {
  if (!items.length) return <Empty tab="phrase" onAdd={onAdd} />;
  return (
    <div className="space-y-2.5">
      {items.map((p) => (
        <div key={p.id} className="card flex items-start justify-between gap-4 p-4">
          <div className="min-w-0">
            <span className="text-lg font-bold text-ink-hi">{p.text}</span>
            {p.meaning_zh && <p className="mt-1 text-sm text-ink-1">{p.meaning_zh}</p>}
            {p.example && <p className="mt-1.5 text-sm italic text-ink-2">{p.example}</p>}
            <SourceContext kind="phrase" item={p} />
            <div className="mt-2 flex items-center gap-3">
              <ReviewBadge review={p.review} />
              <span className="text-[11px] text-ink-2">{timeAgo(p.created_at)}</span>
            </div>
          </div>
          <Actions review={p.review} onEdit={() => onEdit(p)} onDelete={() => onDelete(p.id)} onToggleReview={() => onToggleReview(p.id, p.review)} />
        </div>
      ))}
    </div>
  );
}

function PatternList({ items, onAdd, onEdit, onDelete, onToggleReview }: {
  items: SentencePattern[];
  onAdd: () => void;
  onEdit: (s: SentencePattern) => void;
  onDelete: (id: number) => void;
  onToggleReview: (id: number, r?: ReviewState | null) => void;
}) {
  if (!items.length) return <Empty tab="pattern" onAdd={onAdd} />;
  return (
    <div className="space-y-2.5">
      {items.map((s) => (
        <div key={s.id} className="card flex items-start justify-between gap-4 p-4">
          <div className="min-w-0">
            <span className="text-lg font-bold text-ink-hi">{s.pattern}</span>
            {s.meaning_zh && <p className="mt-1 text-sm text-ink-1">{s.meaning_zh}</p>}
            {s.examples?.length > 0 && (
              <ul className="mt-1.5 space-y-0.5">
                {s.examples.map((ex, i) => (
                  <li key={i} className="text-sm italic text-ink-2">· {ex}</li>
                ))}
              </ul>
            )}
            <div className="mt-2 flex items-center gap-3">
              <ReviewBadge review={s.review} />
              <span className="text-[11px] text-ink-2">{timeAgo(s.created_at)}</span>
            </div>
          </div>
          <Actions review={s.review} onEdit={() => onEdit(s)} onDelete={() => onDelete(s.id)} onToggleReview={() => onToggleReview(s.id, s.review)} />
        </div>
      ))}
    </div>
  );
}
