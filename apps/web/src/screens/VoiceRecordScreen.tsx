import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Pause, Play, Square, X } from "lucide-react";
import { useVelaStore } from "../store/use-vela-store";

const BAR_COUNT = 28;
const BAR_INDICES = Array.from({ length: BAR_COUNT }, (_, i) => i);

function pickBestAudioMime(): string {
  if (typeof MediaRecorder === "undefined") return "audio/webm";
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return "";
}

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function VoiceRecordScreen() {
  const navigate = useNavigate();
  const demoMode = useVelaStore((s) => s.demoMode);
  const saveVoiceRecordingAndQueue = useVelaStore((s) => s.saveVoiceRecordingAndQueue);
  const beginCapture = useVelaStore((s) => s.beginVoiceCapture);
  const setToast = useVelaStore((s) => s.setToast);
  useEffect(beginCapture, [beginCapture]);

  const [state, setState] = useState<"starting" | "recording" | "paused" | "denied" | "saving">(
    "starting",
  );
  const [seconds, setSeconds] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const barRefs = useRef<Array<HTMLDivElement | null>>([]);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeRef = useRef<string>("audio/webm");
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const secondsRef = useRef(0);
  const cancelledRef = useRef(false);

  function cleanupAudio() {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (timerRef.current) window.clearInterval(timerRef.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
      void audioCtxRef.current.close().catch(() => {});
    }
  }

  useEffect(() => {
    let active = true;
    cancelledRef.current = false;

    async function startRecording() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("Microphone recording requires HTTPS on your phone browser.");
        }
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!active || cancelledRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;

        const mime = pickBestAudioMime();
        mimeRef.current = mime || "audio/webm";
        const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
        recorderRef.current = recorder;
        chunksRef.current = [];

        recorder.ondataavailable = (ev) => {
          if (active && ev.data.size > 0) chunksRef.current.push(ev.data);
        };

        recorder.onstop = async () => {
          if (!active || cancelledRef.current) return;
          cleanupAudio();
          setState("saving");
          const actualMime = recorder.mimeType || mimeRef.current || "audio/webm";
          const blob = new Blob(chunksRef.current, { type: actualMime });
          try {
            const quote = await saveVoiceRecordingAndQueue(blob, actualMime, secondsRef.current);
            if (active && !cancelledRef.current) {
              navigate(`/building/${quote.localId}`, { replace: true });
            }
          } catch {
            if (active && !cancelledRef.current) {
              setToast("Recording could not be saved. Check your account and device storage.");
              navigate("/", { replace: true });
            }
          }
        };

        // Live waveform visualizer
        try {
          const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          source.connect(analyser);
          analyserRef.current = analyser;

          const data = new Uint8Array(analyser.frequencyBinCount);
          let lastPaint = 0;
          const tick = (now: number) => {
            if (!active) return;
            if (now - lastPaint >= 33) {
              lastPaint = now;
              if (recorderRef.current?.state === "recording" && analyserRef.current) {
                analyserRef.current.getByteFrequencyData(data);
                for (let i = 0; i < BAR_COUNT; i++) {
                  const el = barRefs.current[i];
                  if (!el) continue;
                  const idx = Math.floor((i / BAR_COUNT) * data.length);
                  const v = (data[idx] ?? 0) / 255;
                  const centerWeight = 1 - Math.abs(i - BAR_COUNT / 2) / (BAR_COUNT / 1.7);
                  const level = Math.max(0.12, Math.min(1, v * (0.45 + centerWeight * 0.9)));
                  el.style.transform = `scaleY(${level.toFixed(3)})`;
                  el.style.opacity = String((0.65 + level * 0.35).toFixed(2));
                }
              }
            }
            rafRef.current = requestAnimationFrame(tick);
          };
          rafRef.current = requestAnimationFrame(tick);
        } catch {
          // AudioContext optional
        }

        recorder.start(250);
        setState("recording");
        timerRef.current = window.setInterval(() => {
          if (recorderRef.current?.state === "recording") {
            secondsRef.current += 1;
            setSeconds(secondsRef.current);
          }
        }, 1000);
      } catch (err) {
        if (!active) return;
        setState("denied");
        setErrorMsg(
          err instanceof Error
            ? err.message
            : "Microphone access was denied. Enable mic access in your browser settings.",
        );
      }
    }

    void startRecording();
    return () => {
      active = false;
      cancelledRef.current = true;
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      cleanupAudio();
    };
  }, [navigate, saveVoiceRecordingAndQueue, setToast]);

  function handleStop() {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      setState("saving");
      recorderRef.current.stop();
    } else if (demoMode) {
      // Allow finishing a simulated recording in demo mode even without a hardware mic
      const dummy = new Blob(["demo"], { type: "audio/webm" });
      setState("saving");
      void saveVoiceRecordingAndQueue(dummy, "audio/webm", Math.max(5, secondsRef.current)).then(
        (quote) => {
          if (!cancelledRef.current) {
            navigate(`/building/${quote.localId}`, { replace: true });
          }
        },
      );
    }
  }

  function handlePauseResume() {
    const rec = recorderRef.current;
    if (!rec) return;
    if (rec.state === "recording" && typeof rec.pause === "function") {
      rec.pause();
      setState("paused");
    } else if (rec.state === "paused" && typeof rec.resume === "function") {
      rec.resume();
      setState("recording");
    }
  }

  function handleCancel() {
    cancelledRef.current = true;
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
    cleanupAudio();
    navigate("/", { replace: true });
  }

  return (
    <div className="vela-shell flex min-h-dvh flex-col justify-between bg-vela-bg px-5 pb-8 safe-top safe-bottom">
      {/* Top bar */}
      <header className="flex items-center justify-between pt-2">
        <button
          type="button"
          onClick={handleCancel}
          aria-label="Close recorder"
          className="flex h-11 w-11 items-center justify-center rounded-full bg-vela-card border border-vela-border text-white"
        >
          <X className="h-5 w-5" />
        </button>

        <span className="rounded-full border border-vela-border bg-vela-card px-3.5 py-1.5 text-xs font-medium text-vela-muted">
          Saved on this phone
        </span>
      </header>

      {/* Center recording canvas */}
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <h1 className="text-[24px] font-bold tracking-tight text-white">Describe the job</h1>
        <p className="mt-2 max-w-[280px] text-sm leading-relaxed text-vela-muted">
          Say the room, the work and the quantities.
        </p>
        <p className="mt-2 max-w-[300px] text-xs italic text-vela-dim">
          &ldquo;Kitchen: replace the faucet, two shutoff valves...&rdquo;
        </p>

        {state === "denied" ? (
          <div className="mt-8 w-full rounded-card border border-vela-danger/40 bg-vela-dangerSoft p-5 text-left">
            <p className="text-sm font-semibold text-white">Microphone unavailable</p>
            <p className="mt-1 text-xs text-vela-muted">{errorMsg}</p>
            <div className="mt-4 flex gap-2.5">
              {demoMode && (
                <button
                  type="button"
                  onClick={handleStop}
                  className="flex-1 rounded-xl bg-vela-accent py-2.5 text-xs font-semibold text-black"
                >
                  Simulate demo voice quote
                </button>
              )}
              <button
                type="button"
                onClick={handleCancel}
                className="flex-1 rounded-xl bg-vela-elevated py-2.5 text-xs font-semibold text-white"
              >
                Back to quotes
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Live Waveform (GPU-composited scaleY via refs — 0 React re-renders/sec) */}
            <div
              className={`my-10 flex h-16 w-full max-w-[300px] items-center justify-center gap-[5px] transition-opacity ${
                state === "paused" ? "opacity-35" : "opacity-100"
              }`}
            >
              {BAR_INDICES.map((idx) => (
                <div
                  key={idx}
                  ref={(el) => {
                    barRefs.current[idx] = el;
                  }}
                  style={{ transform: "scaleY(0.18)" }}
                  className="h-full w-[4px] origin-center rounded-full bg-gradient-to-t from-vela-accent to-vela-warning will-change-transform"
                />
              ))}
            </div>

            {/* Timer */}
            <div className="text-[48px] font-bold tracking-tight text-white tabular-nums">
              {formatTimer(seconds)}
            </div>

            {/* Big orange stop button */}
            <div className="mt-8 flex flex-col items-center">
              <button
                type="button"
                disabled={state === "saving"}
                onClick={handleStop}
                aria-label="Finish recording"
                className="flex h-[88px] w-[88px] items-center justify-center rounded-full bg-vela-accent text-black shadow-[0_0_40px_rgba(255,107,44,0.35)] active:scale-95 transition-transform disabled:opacity-60"
              >
                <Square className="h-7 w-7 fill-black" />
              </button>
              <span className="mt-3 text-xs font-medium text-vela-muted">
                {state === "saving" ? "Saving recording…" : "Tap to finish"}
              </span>
            </div>
          </>
        )}
      </div>

      {/* Bottom Pause / Cancel controls */}
      <div className="grid grid-cols-2 gap-3 pt-4">
        <button
          type="button"
          disabled={state === "denied" || state === "saving"}
          onClick={handlePauseResume}
          className="flex min-h-[50px] items-center justify-center gap-2 rounded-2xl border border-vela-border bg-vela-card text-sm font-semibold text-white disabled:opacity-40"
        >
          {state === "paused" ? (
            <>
              <Play className="h-4 w-4" /> Resume
            </>
          ) : (
            <>
              <Pause className="h-4 w-4" /> Pause
            </>
          )}
        </button>

        <button
          type="button"
          onClick={handleCancel}
          className="flex min-h-[50px] items-center justify-center rounded-2xl border border-vela-border bg-vela-card text-sm font-semibold text-vela-danger"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
