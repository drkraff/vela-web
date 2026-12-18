import { RotateCcw, X } from "lucide-react";
import type { DraftCheckpoint } from "../domain/recovery";

export interface ResumeDraftBannerProps {
  checkpoint: DraftCheckpoint;
  onResume: () => void;
  onDismiss: () => void;
}

function formatCheckpointAge(updatedAt: number): string {
  const diffMs = Math.max(0, Date.now() - updatedAt);
  const diffMinutes = Math.floor(diffMs / 60_000);
  if (diffMinutes < 1) return "Just now";
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  return `${diffHours}h ago`;
}

export function ResumeDraftBanner({
  checkpoint,
  onResume,
  onDismiss,
}: ResumeDraftBannerProps) {
  const displayTitle = checkpoint.title.trim() || "Untitled draft";
  const ageLabel = formatCheckpointAge(checkpoint.updatedAt);

  return (
    <div
      role="status"
      aria-live="polite"
      className="mx-5 mb-4 rounded-card border border-vela-border bg-vela-card p-3.5"
    >
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-vela-accentSoft text-vela-accent">
          <RotateCcw className="h-4 w-4" />
        </div>

        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-white">Resume unfinished draft?</p>
          <p className="mt-0.5 truncate text-[12px] leading-snug text-vela-muted">
            {displayTitle} · {ageLabel}
          </p>

          <button
            type="button"
            onClick={onResume}
            className="mt-2.5 inline-flex min-h-[34px] items-center gap-1.5 rounded-xl bg-vela-accent px-3.5 text-xs font-semibold text-black hover:bg-vela-accentHover active:opacity-90"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Resume
          </button>
        </div>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss unfinished draft banner"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-vela-dim hover:bg-vela-elevated hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
