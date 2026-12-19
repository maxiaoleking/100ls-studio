import { useSyncExternalStore } from "react";

/** PWA 外壳状态（升级计划 3.4）：SW 是否接管、有没有新版本、能不能提示安装。 */
export interface PwaState {
  /** 非安全上下文（http + 非 localhost）下浏览器直接禁掉 SW，所以这里要如实反映 */
  secure: boolean;
  registered: boolean;
  updateReady: boolean;
  installable: boolean;
}

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}

const HINT_KEY = "ls100.pwa.installHintSeen";
let state: PwaState = {
  secure: window.isSecureContext && "serviceWorker" in navigator,
  registered: false,
  updateReady: false,
  installable: false,
};
let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();

function set(patch: Partial<PwaState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePwa(): PwaState {
  return useSyncExternalStore(subscribe, () => state);
}

export function installHintSeen(): boolean {
  return window.localStorage.getItem(HINT_KEY) === "1";
}

export function markInstallHintSeen() {
  window.localStorage.setItem(HINT_KEY, "1");
}

/** 一次性安装引导：用户关掉或装完就不再出现（升级计划增长章：学满 3 天才提示一次）。 */
export function shouldShowInstallHint(learningDays: number): boolean {
  return state.installable && learningDays >= 3 && !installHintSeen();
}

export async function promptInstall(): Promise<boolean> {
  if (!deferred) return false;
  await deferred.prompt();
  const choice = await deferred.userChoice;
  deferred = null;
  set({ installable: false });
  markInstallHintSeen();
  return choice.outcome === "accepted";
}

/** 发版后新 SW 会停在 waiting 状态，等用户点「刷新」再接管，避免半路换 bundle。 */
export function reloadWithUpdate() {
  navigator.serviceWorker?.getRegistration().then((reg) => {
    reg?.waiting?.postMessage("skip");
    window.location.reload();
  });
}

export function registerServiceWorker() {
  if (!state.secure) return;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferred = event as InstallPromptEvent;
    set({ installable: true });
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    set({ installable: false });
    markInstallHintSeen();
  });

  navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .then((registration) => {
      set({ registered: true });
      registration.addEventListener("updatefound", () => {
        const next = registration.installing;
        if (!next) return;
        next.addEventListener("statechange", () => {
          if (next.state === "installed" && navigator.serviceWorker.controller) {
            set({ updateReady: true });
          }
        });
      });
    })
    .catch(() => set({ registered: false }));
}
