import { useVelaStore } from "./use-vela-store";

const POLL_MS = 1_500;

type Watch = {
  key: string;
  timer?: ReturnType<typeof setTimeout>;
  request?: AbortController;
  delay: number;
};

export function startVoicePolling() {
  const watches = new Map<string, Watch>();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  async function check(id: string, watch: Watch) {
    if (watch.request || watches.get(id) !== watch) return;
    clearTimeout(watch.timer);
    const request = new AbortController();
    watch.request = request;
    const timeout = setTimeout(() => request.abort(), 20_000);
    try {
      const result = await useVelaStore.getState().pollVoiceJob(id, request.signal);
      if (result === "inactive" && watches.get(id) === watch) watches.delete(id);
      if (result !== "retry") watch.delay = POLL_MS;
      else watch.delay = Math.min(watch.delay * 2, 30_000);
    } catch {
      watch.delay = Math.min(watch.delay * 2, 30_000);
    } finally {
      clearTimeout(timeout);
      watch.request = undefined;
      if (watches.get(id) === watch) {
        watch.timer = setTimeout(() => void check(id, watch), watch.delay);
      }
    }
  }

  function reconcile(wake = false) {
    const { booted, authenticated, contractor, demoMode, isOnline, quotes, syncQueue, syncing } = useVelaStore.getState();
    const pending = new Map<string, string>();
    clearTimeout(retryTimer);
    if (booted && authenticated && contractor && !demoMode && isOnline && !document.hidden) {
      if (!syncing) {
        const next = Math.min(...syncQueue.filter(item => item.entityType === "voice_upload" &&
          item.status === "pending" && item.attempts > 0).map(item => item.nextRetryAt));
        if (Number.isFinite(next)) {
          retryTimer = setTimeout(() => void useVelaStore.getState().processSyncQueue("voice"), Math.max(0, next - Date.now()));
        }
      }
      const blocked = new Set(syncQueue.filter(item =>
        item.entityType === "voice_upload" || item.entityType === "quote_update" || item.entityType === "quote_delete",
      ).map(item => item.entityLocalId));
      for (const quote of quotes) {
        if (quote.status !== "ai_processing" || !quote.serverId || blocked.has(quote.localId)) continue;
        pending.set(quote.localId, [contractor.id, quote.serverId, quote.voiceJobId].join(":"));
      }
    }
    for (const [id, watch] of watches) {
      if (pending.get(id) === watch.key) continue;
      watches.delete(id);
      clearTimeout(watch.timer);
      watch.request?.abort();
    }
    for (const [id, key] of pending) {
      let watch = watches.get(id);
      if (!watch) {
        watch = { key, delay: POLL_MS };
        watches.set(id, watch);
      } else if (!wake) continue;
      void check(id, watch);
    }
  }

  const wake = () => reconcile(true);
  const unsubscribe = useVelaStore.subscribe(() => reconcile());
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("pageshow", wake);
  reconcile();
  return () => {
    unsubscribe();
    clearTimeout(retryTimer);
    document.removeEventListener("visibilitychange", wake);
    window.removeEventListener("pageshow", wake);
    for (const watch of watches.values()) {
      clearTimeout(watch.timer);
      watch.request?.abort();
    }
    watches.clear();
  };
}
