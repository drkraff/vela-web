import { api, ApiError, mapServerQuoteToLocal } from "../api/client";
import { velaDb } from "../db/vela-db";
import { isFrozenStatus, quoteTotalCents } from "../domain/quote-logic";
import type { Quote, SyncQueueItem } from "../types/models";

type VoiceSession = {
  signal: AbortSignal;
  current: () => boolean;
  ownerMatches: () => Promise<boolean>;
};

export async function syncVoiceUpload(item: SyncQueueItem, session: VoiceSession) {
  const id = item.id!;
  const localId = item.entityLocalId;
  const active = async () => await session.ownerMatches() && session.current();
  async function upload() {
    const queued = await velaDb.syncQueue.get(id);
    if (!queued || queued.status !== "pending" || queued.nextRetryAt > Date.now()) return;
    const quote = await velaDb.quotes.get(localId);
    const rec = await velaDb.recordings.get(localId);
    if (!await active()) return;
    if (!quote || !rec || quote.status !== "ai_processing") {
      await velaDb.syncQueue.delete(id);
      return;
    }
    const payload = JSON.parse(queued.payloadJson);
    const previousJobId = typeof payload.previousJobId === "string" ? payload.previousJobId : quote.voiceJobId;
    const pendingId = quote.serverId ?? payload.pendingQuoteId;
    let accepted: { quoteId: string; jobId: string } | undefined;
    if (pendingId && (payload.attempted || queued.attempts > 0)) {
      const { quote: remote } = await api.getQuote(pendingId, session.signal);
      if (remote.id !== pendingId) {
        throw new ApiError(409, "Quote changed. Review before retrying.");
      }
      if (isFrozenStatus(remote.status as Quote["status"]) ||
          (remote.status === "draft_local" && remote.voiceJobId && Array.isArray(remote.lineItems))) {
        const recovered = await velaDb.transaction("rw", [velaDb.kv, velaDb.quotes, velaDb.syncQueue, velaDb.recordings], async () => {
          const latest = await velaDb.quotes.get(localId);
          if (!latest || !await velaDb.syncQueue.get(id) || !await active()) return true;
          return recoverListedUpload(remote, latest);
        });
        if (!recovered) throw new ApiError(409, "Quote changed. Review before retrying.");
        return;
      }
      if (typeof remote.voiceJobId === "string" &&
          (remote.voiceJobId !== previousJobId || remote.status !== "ai_failed")) {
        accepted = { quoteId: pendingId, jobId: remote.voiceJobId };
      } else if (remote.status !== "ai_failed") {
        throw new Error("Waiting for the upload to finish.");
      }
    }
    if (quote.serverId && !payload.attempted) {
      await velaDb.syncQueue.update(id, { payloadJson: JSON.stringify({ ...payload, attempted: true }) });
    }
    if (!await velaDb.syncQueue.get(id) || !await active()) return;
    const uploaded = accepted ?? await api.uploadVoice(rec.blob, rec.mime, {
      quoteServerId: pendingId ?? null, clientKey: quote.clientKey, previousJobId,
    }, session.signal).catch(async error => {
      if (!pendingId && error instanceof ApiError && error.pendingVoiceQuoteId && await active()) {
        await velaDb.syncQueue.update(id, {
          payloadJson: JSON.stringify({ ...payload, attempted: true, pendingQuoteId: error.pendingVoiceQuoteId }),
        });
      }
      throw error;
    });
    if (!uploaded.quoteId || !uploaded.jobId || (pendingId && uploaded.quoteId !== pendingId)) {
      throw new Error("Waiting for upload confirmation.");
    }
    await velaDb.transaction("rw", [velaDb.quotes, velaDb.syncQueue, velaDb.kv], async () => {
      const latest = await velaDb.quotes.get(localId);
      if (!await velaDb.syncQueue.get(id) || !await active()) return;
      if (latest?.status === "ai_processing" && latest.voiceJobId === quote.voiceJobId &&
          latest.serverId === quote.serverId) {
        await velaDb.quotes.update(localId, {
          serverId: uploaded.quoteId, voiceJobId: uploaded.jobId, updatedAt: new Date().toISOString(),
        });
      }
      await velaDb.syncQueue.delete(id);
    });
  }
  if (!navigator.locks) return upload();
  await navigator.locks.request(`vela-upload-${localId}`, { signal: session.signal }, upload);
}

export function mergeVoiceQuote(raw: Record<string, unknown>, local: Quote, entries: SyncQueueItem[]) {
  const remote = mapServerQuoteToLocal(raw, local);
  if (remote.status === "draft_local") remote.totalCents = quoteTotalCents(remote.lineItems);
  if (entries.some(item => item.entityType === "quote_archive")) remote.isArchived = local.isArchived;
  if (entries.some(item => item.entityType === "photo_upload")) {
    const known = new Set(remote.photos.map(photo => photo.clientId));
    remote.photos.push(...local.photos.filter(photo => !photo.uploaded && !known.has(photo.clientId)));
  }
  return remote;
}

export async function recoverListedUpload(raw: Record<string, unknown>, local: Quote) {
  if ((local.serverId && local.serverId !== raw.id) || local.status !== "ai_processing" ||
      local.needsReviewConflict) return false;
  const entries = await velaDb.syncQueue.where({ entityLocalId: local.localId }).toArray();
  const upload = entries.find(item => item.entityType === "voice_upload");
  if (!upload && (!local.serverId || !local.voiceJobId || local.voiceJobId !== raw.voiceJobId)) return false;
  if (entries.some(item => item.entityType === "quote_update" || item.entityType === "quote_delete")) return false;
  const remote = mergeVoiceQuote(raw, local, entries);
  const frozen = isFrozenStatus(remote.status);
  if (!remote.voiceJobId && !frozen) {
    if (remote.status === "ai_processing" && upload?.id) {
      await velaDb.syncQueue.update(upload.id, {
        payloadJson: JSON.stringify({ ...JSON.parse(upload.payloadJson), pendingQuoteId: remote.serverId, attempted: true }),
      });
    }
    return false;
  }
  if (remote.status === "draft_local" && !Array.isArray(raw.lineItems)) return false;
  if (!frozen && remote.status !== "draft_local" && remote.status !== "ai_processing" && remote.status !== "ai_failed") return false;
  if (upload && local.voiceJobId && remote.voiceJobId === local.voiceJobId &&
      (remote.status === "ai_failed" || remote.status === "ai_processing")) return false;
  const ready = remote.status === "draft_local";
  if (remote.status === "ai_processing") remote.localDirty = true;
  await velaDb.quotes.put(remote);
  if (upload?.id) await velaDb.syncQueue.delete(upload.id);
  if (ready || frozen) await velaDb.recordings.delete(local.localId);
  return true;
}
