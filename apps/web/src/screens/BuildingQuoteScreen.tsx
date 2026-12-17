import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { AlertTriangle, Check, Loader2, RefreshCw } from "lucide-react";
import { SavedAudioPlayer } from "../components/SavedAudioPlayer";
import { velaDb } from "../db/vela-db";
import { useVelaStore } from "../store/use-vela-store";

export function BuildingQuoteScreen() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const quote = useVelaStore((s) => s.quotes.find((q) => q.localId === id));
  const isOnline = useVelaStore((s) => s.isOnline);
  const pollVoiceJob = useVelaStore((s) => s.pollVoiceJob);
  const retryVoiceUpload = useVelaStore((s) => s.retryVoiceUpload);

  const [durationSec, setDurationSec] = useState<number | null>(null);
  const [elapsedPolls, setElapsedPolls] = useState(0);

  useEffect(() => {
    if (!id) return;
    void velaDb.recordings.get(id).then((rec) => {
      if (rec) setDurationSec(rec.durationSec);
    });
  }, [id]);

  // Poll every 1.5s matching the spec
  useEffect(() => {
    if (!id) return;
    let cancelled = false;

    const timer = window.setInterval(async () => {
      if (cancelled) return;
      const result = await pollVoiceJob(id);
      setElapsedPolls((n) => n + 1);
      if (result === "complete" && !cancelled) {
        navigate(`/draft/${id}`, { replace: true });
      }
    }, 1500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [id, navigate, pollVoiceJob]);

  useEffect(() => {
    if (quote?.status === "draft_local") {
      navigate(`/draft/${quote.localId}`, { replace: true });
    }
  }, [quote?.status, quote?.localId, navigate]);

  const isFailed = quote?.status === "ai_failed";
  const uploaded = Boolean(quote?.serverId || quote?.voiceJobId);
  const step2Done = elapsedPolls >= 3 && uploaded && !isFailed;

  return (
    <div className="vela-shell flex min-h-dvh flex-col justify-between bg-vela-bg px-5 pb-8 safe-top safe-bottom">
      <div className="pt-12">
        <h1 className="text-[26px] font-bold tracking-tight text-white">
          {isFailed ? "Couldn’t finish building" : "Building your quote..."}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-vela-muted">
          {isFailed
            ? quote?.failureStage === "mapping"
              ? "We heard your audio, but had trouble matching the items. You can retry or edit manually."
              : "Something went wrong while transcribing. Your original recording is still safely saved on this phone."
            : !isOnline && !uploaded
              ? "You’re offline. Your recording is saved on this phone and will upload automatically when signal returns."
              : uploaded
                ? "Usually about 20 seconds. You can leave this screen; it keeps going."
                : "Uploading your recording safely… stay on this screen a moment."}
        </p>

        {isFailed ? (
          <div className="mt-8 space-y-3 rounded-card border border-vela-danger/40 bg-vela-dangerSoft p-5">
            <div className="flex items-center gap-2.5 text-vela-danger">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <span className="text-sm font-semibold">Voice processing failed</span>
            </div>
            {id && <SavedAudioPlayer quoteLocalId={id} label="Listen to your recording" />}
            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => id && void retryVoiceUpload(id)}
                className="flex flex-1 min-h-[48px] items-center justify-center gap-2 rounded-xl bg-vela-accent text-sm font-semibold text-black"
              >
                <RefreshCw className="h-4 w-4" />
                Retry recording
              </button>
              <button
                type="button"
                onClick={() => id && navigate(`/draft/${id}`, { replace: true })}
                className="flex flex-1 min-h-[48px] items-center justify-center rounded-xl bg-vela-card text-sm font-semibold text-white border border-vela-border"
              >
                Edit manually
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-8 space-y-5 rounded-card border border-vela-border bg-vela-card p-5">
            {/* Step 1 */}
            <div className="flex items-start gap-3.5">
              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-vela-accent text-black">
                <Check className="h-4 w-4" strokeWidth={2.8} />
              </div>
              <div>
                <div className="text-[15px] font-semibold text-white">Got your recording</div>
                <div className="text-xs text-vela-muted">
                  {durationSec != null ? `${durationSec} seconds` : "Saved on this phone"}
                  {!isOnline && !uploaded ? " · queued offline" : ""}
                </div>
              </div>
            </div>

            {/* Step 2 */}
            <div className="flex items-start gap-3.5">
              <div
                className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                  step2Done
                    ? "bg-vela-accent text-black"
                    : "border-2 border-vela-accent text-vela-accent"
                }`}
              >
                {step2Done ? (
                  <Check className="h-4 w-4" strokeWidth={2.8} />
                ) : (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
              </div>
              <div>
                <div className="text-[15px] font-semibold text-white">Writing the lines</div>
                <div className="text-xs text-vela-muted">From what you said</div>
              </div>
            </div>

            {/* Step 3 */}
            <div className="flex items-start gap-3.5">
              <div
                className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                  step2Done
                    ? "border-2 border-vela-accent text-vela-accent"
                    : "border-2 border-vela-borderStrong text-vela-dim"
                }`}
              >
                {step2Done && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              </div>
              <div>
                <div
                  className={`text-[15px] font-semibold ${
                    step2Done ? "text-white" : "text-vela-dim"
                  }`}
                >
                  Adding your prices
                </div>
                <div className="text-xs text-vela-dim">From your rate card</div>
              </div>
            </div>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => navigate("/", { replace: true })}
        className="flex min-h-[52px] w-full items-center justify-center rounded-2xl border border-vela-border bg-vela-card text-sm font-semibold text-white active:bg-vela-elevated"
      >
        Back to quotes
      </button>
    </div>
  );
}
