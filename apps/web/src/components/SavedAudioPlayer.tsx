import { useEffect, useState } from "react";
import { Volume2 } from "lucide-react";
import { velaDb } from "../db/vela-db";

export function SavedAudioPlayer({
  quoteLocalId,
  label = "Saved voice recording",
}: {
  quoteLocalId: string;
  label?: string;
}) {
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    void velaDb.recordings.get(quoteLocalId).then((rec) => {
      if (!active || !rec?.blob) return;
      createdUrl = URL.createObjectURL(rec.blob);
      setAudioUrl(createdUrl);
      setDurationSec(rec.durationSec ?? null);
    });

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [quoteLocalId]);

  if (!audioUrl) return null;

  return (
    <div className="rounded-2xl border border-vela-border bg-vela-card p-3.5">
      <div className="mb-2 flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-semibold text-white">
          <Volume2 className="h-3.5 w-3.5 text-vela-accent" />
          {label}
        </span>
        {durationSec != null && (
          <span className="text-vela-muted tabular-nums">{durationSec}s</span>
        )}
      </div>
      <audio controls preload="metadata" src={audioUrl} className="h-9 w-full" />
    </div>
  );
}
