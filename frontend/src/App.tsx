import { Navigate, Route, Routes } from "react-router-dom";
import { useAuthStore } from "./store/auth";
import Layout from "./components/Layout";
import { Toaster } from "./components/Toast";
import Login from "./pages/Login";
import Onboarding from "./pages/Onboarding";
import Dashboard from "./pages/Dashboard";
import Path from "./pages/Path";
import CoursePage from "./pages/CoursePage";
import Lesson from "./pages/Lesson";
import SentenceTraining from "./pages/SentenceTraining";
import Shadowing from "./pages/Shadowing";
import Dictation from "./pages/Dictation";
import Review from "./pages/Review";
import Commute from "./pages/Commute";
import Progress from "./pages/Progress";
import Knowledge from "./pages/Knowledge";
import type { ReactElement } from "react";

function RequireAuth({ children }: { children: ReactElement }) {
  const token = useAuthStore((s) => s.token);
  if (!token) return <Navigate to="/login" replace />;
  return children;
}

/** 只有服务端明确回了 onboarded_at:null 的新账号才走引导，老会话不受影响。 */
function RequireOnboarded({ children }: { children: ReactElement }) {
  const user = useAuthStore((s) => s.user);
  const skipped = useAuthStore((s) => s.onboardingSkipped);
  if (user?.onboarded_at === null && !skipped) return <Navigate to="/onboarding" replace />;
  return children;
}

export default function App() {
  return (
    <>
      <Routes>
      <Route path="/login" element={<Login />} />

      <Route
        path="/onboarding"
        element={
          <RequireAuth>
            <Onboarding />
          </RequireAuth>
        }
      />

      {/* immersive full-screen learning pages */}
      <Route
        path="/lesson/:id"
        element={
          <RequireAuth>
            <Lesson />
          </RequireAuth>
        }
      />
      <Route
        path="/lesson/:id/train/:sentenceId"
        element={
          <RequireAuth>
            <SentenceTraining />
          </RequireAuth>
        }
      />
      <Route
        path="/lesson/:id/shadowing"
        element={
          <RequireAuth>
            <Shadowing />
          </RequireAuth>
        }
      />
      <Route
        path="/lesson/:id/dictation"
        element={
          <RequireAuth>
            <Dictation />
          </RequireAuth>
        }
      />
      <Route
        path="/lesson/:id/dictation/:sentenceId"
        element={
          <RequireAuth>
            <Dictation />
          </RequireAuth>
        }
      />

      <Route
        element={
          <RequireAuth>
            <RequireOnboarded>
              <Layout />
            </RequireOnboarded>
          </RequireAuth>
        }
      >
        <Route path="/" element={<Dashboard />} />
        <Route path="/path" element={<Path />} />
        <Route path="/course/:id" element={<CoursePage />} />
        <Route path="/review" element={<Review />} />
        <Route path="/commute" element={<Commute />} />
        <Route path="/knowledge" element={<Knowledge />} />
        <Route path="/progress" element={<Progress />} />
        <Route path="/league" element={<Navigate to="/" replace />} />
        <Route path="/typing" element={<Navigate to="/" replace />} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      {/* 全屏播放页不在 Layout 里，所以轻提示挂根节点 */}
      <Toaster />
    </>
  );
}
