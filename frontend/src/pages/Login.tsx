import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { login, register } from "../api";
import { useAuthStore } from "../store/auth";

type Mode = "login" | "register";

export default function Login() {
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const setAuth = useAuthStore((s) => s.setAuth);
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? "/";

  const isRegister = mode === "register";

  function switchMode(next: Mode) {
    if (next === mode) return;
    setMode(next);
    setError(null);
    setPassword("");
    setConfirm("");
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    setError(null);
    const name = username.trim();
    if (!name) {
      setError("请输入用户名");
      return;
    }
    if (isRegister) {
      if (name.length < 2) {
        setError("用户名至少 2 个字符");
        return;
      }
      if (password.length < 6) {
        setError("密码至少 6 位");
        return;
      }
      if (password !== confirm) {
        setError("两次输入的密码不一致");
        return;
      }
    } else if (!password) {
      setError("请输入密码");
      return;
    }
    setLoading(true);
    try {
      const res = isRegister ? await register(name, password, displayName) : await login(name, password);
      setAuth(res.access_token, res.user);
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : isRegister ? "注册失败" : "登录失败");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative grid min-h-screen place-items-center overflow-hidden px-4">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 left-1/2 h-[28rem] w-[28rem] -translate-x-1/2 rounded-full bg-primary-soft blur-3xl"
      />
      <div
        aria-hidden="true"
        className="aurora-drift pointer-events-none absolute -bottom-48 -right-24 h-96 w-96 rounded-full bg-mint/10 blur-3xl"
      />
      <div className="relative w-full max-w-sm">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-2xl bg-gradient-to-br from-glow to-mint text-xl font-black text-white shadow-glow">
            100
          </div>
          <h1 className="text-grad text-2xl font-bold tracking-wide">100LS</h1>
          <p className="mt-1 text-sm text-ink-2">100 次 Listen &amp; Speak，练出英语嘴</p>
        </div>

        <div className="mb-4 grid grid-cols-2 gap-1 rounded-xl border border-ink-1/15 bg-ink-1/5 p-1">
          {(["login", "register"] as Mode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => switchMode(m)}
              className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                mode === m ? "bg-mint text-white" : "text-ink-2 hover:text-ink-hi"
              }`}
            >
              {m === "login" ? "登录" : "注册"}
            </button>
          ))}
        </div>

        <form onSubmit={onSubmit} className="card space-y-4 p-6 shadow-pop">
          <div>
            <label className="label" htmlFor="username">用户名</label>
            <input
              id="username"
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              autoFocus
              required
            />
          </div>
          {isRegister && (
            <div>
              <label className="label" htmlFor="displayName">昵称（可选）</label>
              <input
                id="displayName"
                className="input"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                maxLength={64}
                placeholder={username.trim() || "留空则用用户名"}
              />
            </div>
          )}
          <div>
            <label className="label" htmlFor="password">密码</label>
            <input
              id="password"
              type="password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={isRegister ? "new-password" : "current-password"}
              required
            />
          </div>
          {isRegister && (
            <div>
              <label className="label" htmlFor="confirm">确认密码</label>
              <input
                id="confirm"
                type="password"
                className="input"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                autoComplete="new-password"
                required
              />
            </div>
          )}
          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
          <button type="submit" className="btn-primary w-full py-2.5">
            {loading ? "请稍候…" : isRegister ? "注册并开始学习" : "开始学习"}
          </button>
        </form>
      </div>
    </div>
  );
}
