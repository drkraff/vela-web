import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Mic, Sparkles } from "lucide-react";
import { useVelaStore } from "../store/use-vela-store";

export function AuthScreen() {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const login = useVelaStore((s) => s.login);
  const register = useVelaStore((s) => s.register);
  const enterDemoMode = useVelaStore((s) => s.enterDemoMode);
  const navigate = useNavigate();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!identifier.trim() || !password) {
      setError("Enter your email or phone and password.");
      return;
    }
    setLoading(true);
    try {
      if (mode === "login") {
        await login(identifier, password);
        const profile = useVelaStore.getState().contractor;
        navigate(profile?.onboardingCompleted ? "/" : "/setup", { replace: true });
      } else {
        await register(identifier, password, displayName);
        navigate("/setup", { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in.");
    } finally {
      setLoading(false);
    }
  }

  async function handleDemo() {
    setLoading(true);
    try {
      await enterDemoMode();
      navigate("/", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start the preview.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="vela-shell flex min-h-dvh flex-col justify-between bg-vela-bg px-5 pb-8 safe-top safe-bottom">
      <div className="pt-10">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-vela-card border border-vela-border">
            <Mic className="h-6 w-6 text-vela-accent" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">Vela</h1>
            <p className="text-sm text-vela-muted">Voice-to-quote on the job site</p>
          </div>
        </div>

        <div className="mb-6 flex rounded-full bg-vela-surface p-1 border border-vela-border">
          <button
            type="button"
            onClick={() => {
              setMode("login");
              setError(null);
            }}
            className={`flex-1 rounded-full py-2.5 text-sm font-semibold transition-colors ${
              mode === "login" ? "bg-white text-black" : "text-vela-muted"
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("register");
              setError(null);
            }}
            className={`flex-1 rounded-full py-2.5 text-sm font-semibold transition-colors ${
              mode === "register" ? "bg-white text-black" : "text-vela-muted"
            }`}
          >
            Create account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === "register" && (
            <div>
              <label className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-vela-muted">
                Business or your name (optional)
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Alvarez Plumbing"
                className="w-full rounded-2xl border border-vela-border bg-vela-card px-4 py-3.5 text-base text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
              />
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-vela-muted">
              Phone or email
            </label>
            <input
              type="text"
              autoComplete="username"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="name@example.com or +1 555 010 9900"
              className="w-full rounded-2xl border border-vela-border bg-vela-card px-4 py-3.5 text-base text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-vela-muted">
              Password
            </label>
            <input
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === "register" ? "At least 8 characters" : "Your password"}
              className="w-full rounded-2xl border border-vela-border bg-vela-card px-4 py-3.5 text-base text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-2xl border border-vela-danger/40 bg-vela-dangerSoft px-4 py-3 text-sm text-vela-danger">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="mt-2 flex min-h-[54px] w-full items-center justify-center rounded-2xl bg-vela-accent text-base font-semibold text-black transition-opacity active:opacity-90 disabled:opacity-50"
          >
            {loading ? "Please wait…" : mode === "login" ? "Sign in" : "Continue"}
          </button>
        </form>
      </div>

      <div className="mt-8 border-t border-vela-border pt-6">
        <button
          type="button"
          onClick={handleDemo}
          disabled={loading}
          className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-2xl border border-vela-borderStrong bg-vela-card text-sm font-medium text-white active:bg-vela-elevated"
        >
          <Sparkles className="h-4 w-4 text-vela-accent" />
          Try interactive preview (example data)
        </button>
        <p className="mt-2.5 text-center text-xs text-vela-dim">
          Explore the full quoting flow on your phone without signing in.
        </p>
      </div>
    </div>
  );
}
