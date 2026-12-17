import { useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthScreen } from "./screens/AuthScreen";
import { BuildingQuoteScreen } from "./screens/BuildingQuoteScreen";
import { CatalogScreen } from "./screens/CatalogScreen";
import { DraftQuoteScreen } from "./screens/DraftQuoteScreen";
import { OnboardingScreen } from "./screens/OnboardingScreen";
import { QuoteDetailScreen } from "./screens/QuoteDetailScreen";
import { QuotesScreen } from "./screens/QuotesScreen";
import { SendQuoteScreen } from "./screens/SendQuoteScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { VoiceRecordScreen } from "./screens/VoiceRecordScreen";
import { useVelaStore } from "./store/use-vela-store";

function GlobalToast() {
  const toast = useVelaStore((s) => s.toast);
  const setToast = useVelaStore((s) => s.setToast);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(t);
  }, [toast, setToast]);

  if (!toast) return null;
  return (
    <div className="pointer-events-none fixed top-4 left-0 right-0 z-50 flex justify-center px-4 safe-top">
      <div className="rounded-full border border-vela-borderStrong bg-vela-elevated px-4 py-2 text-xs font-semibold text-white shadow-xl">
        {toast}
      </div>
    </div>
  );
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const authenticated = useVelaStore((s) => s.authenticated);
  if (!authenticated) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export function App() {
  const booted = useVelaStore((s) => s.booted);
  const authenticated = useVelaStore((s) => s.authenticated);
  const boot = useVelaStore((s) => s.boot);

  useEffect(() => {
    void boot();
  }, [boot]);

  if (!booted) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-vela-bg text-sm text-vela-muted">
        Loading Vela…
      </div>
    );
  }

  return (
    <BrowserRouter>
      <GlobalToast />
      <Routes>
        <Route
          path="/login"
          element={authenticated ? <Navigate to="/" replace /> : <AuthScreen />}
        />
        <Route
          path="/setup"
          element={
            <RequireAuth>
              <OnboardingScreen />
            </RequireAuth>
          }
        />
        <Route
          path="/"
          element={
            <RequireAuth>
              <QuotesScreen />
            </RequireAuth>
          }
        />
        <Route
          path="/my-catalog"
          element={
            <RequireAuth>
              <CatalogScreen />
            </RequireAuth>
          }
        />
        <Route
          path="/record"
          element={
            <RequireAuth>
              <VoiceRecordScreen />
            </RequireAuth>
          }
        />
        <Route
          path="/building/:id"
          element={
            <RequireAuth>
              <BuildingQuoteScreen />
            </RequireAuth>
          }
        />
        <Route
          path="/draft/:id"
          element={
            <RequireAuth>
              <DraftQuoteScreen />
            </RequireAuth>
          }
        />
        <Route
          path="/send/:id"
          element={
            <RequireAuth>
              <SendQuoteScreen />
            </RequireAuth>
          }
        />
        <Route
          path="/view/:id"
          element={
            <RequireAuth>
              <QuoteDetailScreen />
            </RequireAuth>
          }
        />
        <Route
          path="/settings"
          element={
            <RequireAuth>
              <SettingsScreen />
            </RequireAuth>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
