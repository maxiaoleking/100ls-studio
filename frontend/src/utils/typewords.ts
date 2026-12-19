import type { Vocabulary } from "../types";

/**
 * 100LS × TypeWords 数据桥（同源直连版）
 *
 * TypeWords 与 100LS 同源部署在 /tw/（静态站改道 /tw/，/typewords/ 已 301 到聪聪学堂），它把全部学习数据存为一条
 * IndexedDB 记录：DB "keyval-store" / store "keyval" / key "typing-word-dict"，
 * 值是 JSON 字符串 { val: BaseState, version }，其中 val.word.bookList 是词库列表，
 * 自定义词库以 custom:true 标记（见 TypeWords app/core/stores/base.ts、hooks/dict.ts）。
 *
 * 本模块把 100LS 生词本转换成 TypeWords 的 Word 结构，写入/更新名为
 * 「100LS生词本」的自定义词库。只动这一本词库，其余词库与进度原样保留。
 * 注意：写入后必须让 TypeWords 页面重新加载，否则它内存里的旧状态
 * 在下一次自动保存时会把本次写入覆盖掉 —— 调用方负责刷新 iframe。
 */

const DB_NAME = "keyval-store";
const STORE_NAME = "keyval";
const DICT_KEY = "typing-word-dict";
export const LS100_DICT_ID = "custom-dict-100ls";
export const LS100_DICT_NAME = "100LS生词本";

type AnyRecord = Record<string, any>;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("打开 TypeWords 数据库失败"));
  });
}

async function idbGet(key: string): Promise<unknown> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const r = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error ?? new Error("读取失败"));
    });
  } finally {
    db.close();
  }
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("写入失败"));
    });
  } finally {
    db.close();
  }
}

/** TypeWords 首次打开时才会初始化这条数据；等它出现（最多约 20 秒）。 */
export async function waitForTypeWordsData(timeoutMs = 20000): Promise<string> {
  const start = Date.now();
  for (;;) {
    const raw = await idbGet(DICT_KEY);
    if (typeof raw === "string" && raw.length > 0) return raw;
    if (Date.now() - start > timeoutMs) {
      throw new Error("练习数据还没初始化完成，请等下方页面加载完再点同步");
    }
    await new Promise((r) => setTimeout(r, 800));
  }
}

function toTwWord(v: Vocabulary): AnyRecord {
  return {
    custom: true,
    id: `ls100-${v.id}`,
    word: v.word,
    phonetic0: v.phonetic || "",
    phonetic1: v.phonetic || "",
    trans: v.meaning_zh ? [{ pos: "", cn: v.meaning_zh }] : [],
    sentences: v.example ? [{ c: v.example, cn: "" }] : [],
    phrases: [],
    synos: [],
    relWords: { root: "", rels: [] },
    etymology: [],
  };
}

function defaultDict(words: AnyRecord[]): AnyRecord {
  return {
    id: LS100_DICT_ID,
    name: LS100_DICT_NAME,
    description: "来自 100LS 跟读收藏的生词，在 100LS 的打字页点「同步生词本」更新",
    url: "",
    length: words.length,
    category: "",
    tags: [],
    translateLanguage: "zh_CN",
    type: "word",
    language: "en",
    lastLearnIndex: 0,
    perDayStudyNumber: 20,
    custom: true,
    system: false,
    sourceId: "",
    complete: false,
    createdBy: "100LS",
    enName: "ls100-vocab",
    category_id: null,
    is_default: false,
    update: false,
    cover: "",
    sync: false,
    words,
    articles: [],
    statistics: [],
  };
}

export interface SyncResult {
  total: number;
  created: boolean;
}

/** 把生词本写入 TypeWords 的「100LS生词本」词库（同名覆盖更新，不动其它词库）。 */
export async function syncVocabularyToTypeWords(vocab: Vocabulary[]): Promise<SyncResult> {
  const seen = new Set<string>();
  const words: AnyRecord[] = [];
  for (const v of vocab) {
    const w = (v.word || "").trim();
    if (!w || seen.has(w.toLowerCase())) continue;
    seen.add(w.toLowerCase());
    words.push(toTwWord({ ...v, word: w }));
  }

  const raw = await waitForTypeWordsData();
  const saveData: AnyRecord = JSON.parse(raw);
  const state: AnyRecord = saveData.val ?? {};
  const wordState: AnyRecord = state.word ?? {};
  const bookList: AnyRecord[] = Array.isArray(wordState.bookList) ? wordState.bookList : [];

  const idx = bookList.findIndex((d) => d && (d.id === LS100_DICT_ID || d.name === LS100_DICT_NAME));
  let created = false;
  if (idx >= 0) {
    const old = bookList[idx];
    const next: AnyRecord = { ...old, words, length: words.length, custom: true, type: "word" };
    if (typeof next.lastLearnIndex === "number" && next.lastLearnIndex >= words.length) {
      next.lastLearnIndex = 0;
      next.complete = words.length === 0;
    }
    bookList[idx] = next;
  } else {
    bookList.push(defaultDict(words));
    created = true;
  }
  wordState.bookList = bookList;
  state.word = wordState;
  saveData.val = state;
  saveData.updated_at = new Date().toISOString();
  await idbSet(DICT_KEY, JSON.stringify(saveData));
  return { total: words.length, created };
}

/**
 * 视觉融合：把 100LS 的主色注入 TypeWords iframe，让选中态、链接、
 * 激活卡片与 100LS 同色。色值不写死，直接读本站 tokens.css 的
 * --color-primary / --color-primary-soft，本站改主色时这边自动跟随。
 * iframe 每次内部导航后都要重新注入，由页面组件在 onLoad 里调用。
 */
export function injectFusionStyle(frame: HTMLIFrameElement | null): void {
  try {
    const doc = frame?.contentDocument;
    if (!doc || doc.getElementById("ls100-fusion-style")) return;
    const cs = getComputedStyle(document.documentElement);
    const primary = cs.getPropertyValue("--color-primary").trim();
    const soft = cs.getPropertyValue("--color-primary-soft").trim();
    if (!primary) return;
    const style = doc.createElement("style");
    style.id = "ls100-fusion-style";
    style.textContent = `
      html {
        --color-select-bg: ${primary} !important;
        --color-link: ${primary} !important;
        ${soft ? `--color-card-active: ${soft} !important; --bg-book: ${soft} !important;` : ""}
      }
    `;
    doc.head.appendChild(style);
  } catch {
    /* 跨源或未加载完成时静默跳过，不影响使用 */
  }
}
