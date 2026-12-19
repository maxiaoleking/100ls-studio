import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { User } from "../types";

interface AuthState {
  token: string | null;
  user: User | null;
  onboardingSkipped: boolean;
  setAuth: (token: string, user: User) => void;
  patchUser: (patch: Partial<User>) => void;
  skipOnboarding: () => void;
  clearAuth: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      user: null,
      onboardingSkipped: false,
      setAuth: (token, user) => set({ token, user, onboardingSkipped: false }),
      patchUser: (patch) => set((s) => (s.user ? { user: { ...s.user, ...patch } } : {})),
      skipOnboarding: () => set({ onboardingSkipped: true }),
      clearAuth: () => set({ token: null, user: null, onboardingSkipped: false }),
    }),
    { name: "100ls-auth" }
  )
);

export function getToken(): string | null {
  return useAuthStore.getState().token;
}

export function logoutAndRedirect() {
  useAuthStore.getState().clearAuth();
  if (window.location.pathname !== "/login") {
    window.location.href = "/login";
  }
}
