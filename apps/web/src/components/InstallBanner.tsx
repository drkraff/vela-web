import { useEffect, useState } from "react";
import { Download, Share, X } from "lucide-react";

const DISMISS_KEY = "vela_install_banner_dismissed_v1";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let cachedInstallPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<() => void>();

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    cachedInstallPrompt = event as BeforeInstallPromptEvent;
    promptListeners.forEach((cb) => cb());
  });
  window.addEventListener("appinstalled", () => {
    cachedInstallPrompt = null;
    promptListeners.forEach((cb) => cb());
  });
}

export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    window.matchMedia?.("(display-mode: standalone)").matches === true
  );
}

function isIosSafariBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  // Exclude Chrome/Firefox/Edge on iOS where Safari's Share -> Add to Home Screen differs
  const isOtherIosBrowser = /CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  return isIos && !isOtherIosBrowser;
}

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

export function InstallBanner() {
  const [standalone, setStandalone] = useState<boolean>(() => isStandalonePwa());
  const [dismissed, setDismissed] = useState<boolean>(() => readDismissed());
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(
    () => cachedInstallPrompt,
  );
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    const syncPrompt = () => setInstallPrompt(cachedInstallPrompt);
    promptListeners.add(syncPrompt);

    const media = window.matchMedia?.("(display-mode: standalone)");
    const onModeChange = () => setStandalone(isStandalonePwa());
    media?.addEventListener?.("change", onModeChange);

    return () => {
      promptListeners.delete(syncPrompt);
      media?.removeEventListener?.("change", onModeChange);
    };
  }, []);

  if (standalone || dismissed) {
    return null;
  }

  const showIosTip = !installPrompt && isIosSafariBrowser();
  if (!installPrompt && !showIosTip) {
    return null;
  }

  function handleDismiss() {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // ignore storage errors
    }
  }

  async function handleAndroidInstall() {
    if (!installPrompt) return;
    setInstalling(true);
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice.outcome === "accepted") {
        cachedInstallPrompt = null;
        setInstallPrompt(null);
      }
    } finally {
      setInstalling(false);
    }
  }

  return (
    <div className="mx-5 mb-4 rounded-card border border-vela-accent/35 bg-vela-surface p-3.5">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-vela-accentSoft text-vela-accent">
          {installPrompt ? <Download className="h-4 w-4" /> : <Share className="h-4 w-4" />}
        </div>

        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-white">
            {installPrompt ? "Install Vela on your phone" : "Add Vela to Home Screen"}
          </p>
          <p className="mt-0.5 text-[12px] leading-snug text-vela-muted">
            {installPrompt
              ? "Launches full-screen like a native app with 1-tap offline access."
              : "Tap Share in Safari, then Add to Home Screen for full-screen mode."}
          </p>

          {installPrompt && (
            <button
              type="button"
              disabled={installing}
              onClick={handleAndroidInstall}
              className="mt-2.5 inline-flex min-h-[34px] items-center gap-1.5 rounded-xl bg-vela-accent px-3.5 text-xs font-semibold text-black active:opacity-90 disabled:opacity-60"
            >
              <Download className="h-3.5 w-3.5" />
              {installing ? "Opening…" : "Install Vela"}
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss install tip"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-vela-dim hover:bg-vela-elevated hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
