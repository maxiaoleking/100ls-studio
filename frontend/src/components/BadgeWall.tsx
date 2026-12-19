import type { Badge, Badges } from "../types";
import { timeAgo } from "../utils/format";

/** 未点亮的徽章显示"还差多少"，单位跟着规则表走，前端不再硬编码。 */
function progressText(b: Badge): string {
  const shown = Number.isInteger(b.value) ? b.value : b.value.toFixed(1);
  return `${shown} / ${b.target} ${b.unit}`;
}

function BadgeTile({ badge, fresh }: { badge: Badge; fresh: boolean }) {
  const base = badge.earned
    ? "border-mint/30 bg-mint/10"
    : "border-ink-1/10 bg-ink-1/5 opacity-70";
  return (
    <div
      className={`rounded-xl border p-3 ${base} ${fresh ? "badge-pop" : ""}`}
      aria-label={
        badge.earned
          ? `${badge.label}：已点亮，${badge.detail}`
          : `${badge.label}：未点亮，${badge.detail}，当前 ${progressText(badge)}`
      }
    >
      <div className="flex items-center gap-2">
        <span className="text-lg" aria-hidden>
          {badge.icon}
        </span>
        <span className="flex-1 text-xs font-bold text-ink-1">{badge.label}</span>
        {fresh && <span className="chip bg-mint/20 text-mint">新</span>}
      </div>
      <p className="mt-1 text-[11px] leading-snug text-ink-2">{badge.detail}</p>
      {badge.earned ? (
        <p className="mt-1 text-[11px] text-mint">
          {badge.earned_at ? `${timeAgo(badge.earned_at)}点亮` : "已点亮"}
        </p>
      ) : (
        <>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink-1/5">
            <div
              className="h-full rounded-full bg-glow"
              style={{ width: `${Math.min((badge.value / badge.target) * 100, 100)}%` }}
            />
          </div>
          <p className="mt-1 text-[10px] tabular-nums text-ink-2">{progressText(badge)}</p>
        </>
      )}
    </div>
  );
}

export default function BadgeWall({ data }: { data: Badges }) {
  const fresh = new Set(data.newly_unlocked.map((b) => b.key));
  return (
    <section className="card p-5">
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-bold text-ink-hi">成就徽章</h2>
        <span className="text-[11px] text-ink-2">
          已点亮 {data.earned_count}/{data.total_count} · 达成后不回收
        </span>
      </div>

      {data.newly_unlocked.length > 0 && (
        <div className="badge-pop mb-4 rounded-xl border border-mint/30 bg-mint/10 px-3 py-2 text-xs text-mint">
          🏅 刚刚点亮：{data.newly_unlocked.map((b) => b.label).join("、")}
        </div>
      )}

      <div className="space-y-4">
        {data.groups.map((group) => (
          <div key={group.key}>
            <p className="mb-2 text-[11px] uppercase tracking-widest text-ink-2">
              {group.label}
            </p>
            <div className="grid gap-2.5 sm:grid-cols-2 md:grid-cols-3">
              {group.badges.map((b) => (
                <BadgeTile key={b.key} badge={b} fresh={fresh.has(b.key)} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
