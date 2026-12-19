import { useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import MotionToggle from "./MotionToggle";
import Sheet from "./Sheet";
import { useAuthStore } from "../store/auth";

/** 核心四入口：今日任务 / 课程 / 复习 / 生词句库（P0 精简，已下线段位联赛与 TypeWords iframe） */
const PRIMARY = [
  { to: "/", label: "今日", icon: "◈", end: true },
  { to: "/path", label: "课程", icon: "📚", end: false },
  { to: "/review", label: "复习", icon: "↻", end: false },
  { to: "/knowledge", label: "生词库", icon: "📖", end: false },
];

const SECONDARY = [
  { to: "/commute", label: "通勤连播", icon: "🎧", end: false },
  { to: "/progress", label: "成长数据", icon: "📈", end: false },
];

const SIDE_ALL = [...PRIMARY, ...SECONDARY];

export default function Layout() {
  const user = useAuthStore((s) => s.user);
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const navigate = useNavigate();
  const [mineOpen, setMineOpen] = useState(false);
  const name = user?.display_name || user?.username || "学习者";

  const logout = () => {
    clearAuth();
    navigate("/login");
  };

  return (
    <div className="min-h-screen">
      {/* 桌面/平板侧栏（≥768） */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-56 flex-col border-r border-ink-1/10 bg-night-900/70 backdrop-blur md:flex">
        <div className="flex items-center gap-2 px-6 py-6">
          <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-glow to-mint text-lg font-black text-white">
            100
          </span>
          <div>
            <div className="text-sm font-bold tracking-wide text-ink-hi">100LS</div>
            <div className="text-[10px] uppercase tracking-widest text-ink-2">
              Listen · Speak
            </div>
          </div>
        </div>
        <nav className="flex-1 space-y-1 px-3">
          {SIDE_ALL.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  isActive
                    ? "bg-gradient-to-r from-glow/20 via-glow/10 to-mint/10 text-glow-soft shadow-[inset_0_0_0_1px_rgba(83,58,253,0.3)]"
                    : "text-ink-2 hover:bg-ink-1/5 hover:text-ink-1"
                }`
              }
            >
              <span className="text-base">{n.icon}</span>
              {n.label}
            </NavLink>
          ))}
        </nav>

        <div className="border-t border-ink-1/10 p-4">
          <div className="mb-2 truncate text-xs text-ink-2">{name}</div>
          <div className="mb-2">
            <MotionToggle />
          </div>
          <button
            onClick={logout}
            className="w-full rounded-lg border border-ink-1/10 py-1.5 text-xs text-ink-2 transition hover:border-ink-1/25 hover:text-ink-hi"
          >
            退出登录
          </button>
        </div>
      </aside>

      {/* 手机顶栏（<768） */}
      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-ink-1/10 bg-night-950/90 px-4 py-3 backdrop-blur md:hidden">
        <div className="flex items-center gap-2">
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-gradient-to-br from-glow to-mint text-xs font-black text-white">
            100
          </span>
          <span className="text-sm font-bold text-ink-hi">100LS</span>
        </div>
        <button
          type="button"
          onClick={() => setMineOpen(true)}
          className="rounded-lg border border-ink-1/10 px-2.5 py-1 text-xs text-ink-2"
        >
          更多 ☰
        </button>
      </header>

      <main className="px-4 pb-24 pt-5 md:ml-56 md:px-8 md:pb-10 md:pt-8">
        <Outlet />
      </main>

      {/* 手机底栏（<768） */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-ink-1/10 bg-night-950/95 backdrop-blur md:hidden">
        {PRIMARY.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            end={n.end}
            className={({ isActive }) =>
              `flex flex-col items-center gap-0.5 py-2.5 text-[11px] font-medium ${
                isActive ? "text-glow-soft" : "text-ink-2"
              }`
            }
          >
            <span className="text-base leading-none">{n.icon}</span>
            <span>{n.label}</span>
          </NavLink>
        ))}
      </nav>

      <Sheet open={mineOpen} onClose={() => setMineOpen(false)} title={name}>
        <div className="space-y-2 pb-4">
          {SECONDARY.map((m) => (
            <NavLink
              key={m.to}
              to={m.to}
              onClick={() => setMineOpen(false)}
              className="flex items-center gap-3 rounded-xl border border-ink-1/10 px-4 py-3 text-sm text-ink-1"
            >
              <span>{m.icon}</span>
              <span>{m.label}</span>
            </NavLink>
          ))}
          <div className="pt-2">
            <MotionToggle />
          </div>
          <button
            type="button"
            onClick={logout}
            className="w-full rounded-xl border border-rose-400/30 py-2.5 text-sm text-rose-400"
          >
            退出登录
          </button>
        </div>
      </Sheet>
    </div>
  );
}
