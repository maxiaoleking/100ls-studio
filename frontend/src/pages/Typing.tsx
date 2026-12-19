import { useRef, useState } from "react";
import { getVocabulary } from "../api";
import { toast } from "../components/Toast";
import { injectFusionStyle, syncVocabularyToTypeWords } from "../utils/typewords";

/**
 * 打字背单词（TypeWords 融合页）
 *
 * TypeWords 仍以独立静态站运行在同源 /tw/（静态站改道 /tw/，/typewords/ 已 301 到聪聪学堂单词本），但从这里进入时它被装进
 * 100LS 的外壳（侧栏/顶栏/底部导航都在），不再整页跳走。页面做三件融合的事：
 * 1. 注入 100LS 主色，视觉与本站一致；
 * 2. 「同步生词本」把跟读收藏的词写成 TypeWords 的一本自定义词库；
 * 3. 同步后自动刷新练习区，新词库立刻可选。
 */
export default function Typing() {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [frameKey, setFrameKey] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const reloadFrame = () => setFrameKey((k) => k + 1);

  const onSync = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const vocab = await getVocabulary();
      if (!vocab.length) {
        toast("生词本还是空的，先去课程里收藏几个词再来同步", { kind: "warn" });
        return;
      }
      const r = await syncVocabularyToTypeWords(vocab);
      toast(
        r.created
          ? `已建「100LS生词本」词库并同步 ${r.total} 个词，正在刷新练习区`
          : `已更新「100LS生词本」，共 ${r.total} 个词，正在刷新练习区`,
        { kind: "success" }
      );
      reloadFrame();
    } catch (e) {
      toast(e instanceof Error ? e.message : "同步失败，请稍后再试", { kind: "error" });
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl">
      <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-black tracking-wide text-ink-hi">⌨️ 打字背单词</h1>
          <p className="mt-1 text-xs leading-relaxed text-ink-2">
            跟读时收藏进生词本的词，点「同步生词本」后会出现在下方词库列表的「100LS生词本」里，
            用跟写 → 听写 → 默写练到肌肉记忆。内置的四六级/考研/雅思词库也能直接练。
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={onSync} disabled={syncing}>
            {syncing ? "同步中…" : "↻ 同步生词本"}
          </button>
          <button className="btn-ghost !px-3 !py-1.5 text-xs" onClick={reloadFrame}>
            刷新练习区
          </button>
          <a
            className="btn-ghost !px-3 !py-1.5 text-xs"
            href="/tw/"
            target="_blank"
            rel="noreferrer"
          >
            全屏打开 ↗
          </a>
        </div>
      </header>

      <div className="overflow-hidden rounded-2xl border border-ink-1/10 bg-white shadow-sm">
        <iframe
          key={frameKey}
          ref={frameRef}
          src="/tw/"
          title="TypeWords 打字背单词"
          className="block h-[calc(100dvh-16rem)] w-full border-0 md:h-[calc(100dvh-12rem)]"
          onLoad={() => injectFusionStyle(frameRef.current)}
        />
      </div>

      <p className="mt-3 text-[11px] leading-relaxed text-ink-2">
        提示：打字练习吃键盘，电脑上效果最好；练习进度保存在本机浏览器里，换设备不互通。
        同步会刷新练习区，正在练的那一组请先练完再点同步。
      </p>
    </div>
  );
}
