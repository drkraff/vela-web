import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, ApiError, registerUnauthorizedHandler, setStoredTokens } from "../api/client";
import { clearAllLocalData, velaDb } from "../db/vela-db";
import type { ContractorProfile } from "../types/models";
import { useVelaStore } from "./use-vela-store";
import { startVoicePolling } from "./voice-polling";

const state = useVelaStore.getState;
const contractor: ContractorProfile = {
  id: "contractor-a", email: null, phone: null, displayName: "Test Plumbing",
  trade: "plumbing", hourlyRateCents: null, markupPercent: null,
  countryCode: "US", currencyCode: "USD", unitSystem: "imperial", vatPercent: 0,
};
const browser = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
const page = Object.assign(new EventTarget(), { visibilityState: "visible", hidden: false });
const network = { onLine: true };
const audio = new Blob(["synthetic audio"], { type: "audio/webm" });
const deniedFetch = vi.fn(() => Promise.reject(new Error("Unexpected real request")));
let stopPolling: (() => void) | undefined;

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function record() {
  return state().saveVoiceRecordingAndQueue(audio, audio.type, 1);
}

function requestedIds(request: "getVoiceStatus" | "getVoiceDraft" | "getQuote") {
  return vi.mocked(api[request]).mock.calls.map(([id]) => id);
}

function voiceDraft(quoteId: string, name: string, unitPriceCents: number) {
  return {
    quoteId, clientSentence: null, exclusions: null, rooms: [],
    totalCents: 2 * unitPriceCents,
    lineItems: [{ name, quantity: 2, unitPriceCents }],
  };
}

function waitForDraft(localId: string, expected: ReturnType<typeof voiceDraft>) {
  return vi.waitFor(() => {
    expect(state().quotes.find((quote) => quote.localId === localId)).toMatchObject({
      status: "draft_local", totalCents: expected.totalCents, lineItems: expected.lineItems,
    });
  });
}

beforeEach(async () => {
  await clearAllLocalData();
  await velaDb.kv.put({ key: "contractor_profile", value: JSON.stringify(contractor) });
  useVelaStore.setState(useVelaStore.getInitialState(), true);
  useVelaStore.setState({ booted: true, authenticated: true, contractor, isOnline: true });
  network.onLine = true;
  page.visibilityState = "visible";
  page.hidden = false;
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", page);
  vi.stubGlobal("navigator", network);
  vi.stubGlobal("fetch", deniedFetch);
  const tokens = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => tokens.get(key) ?? null,
    setItem: (key: string, value: string) => tokens.set(key, value),
    removeItem: (key: string) => tokens.delete(key),
  });
  deniedFetch.mockClear();
  vi.spyOn(api, "uploadVoice").mockResolvedValue({ quoteId: "quote-a", jobId: "job-a" });
  vi.spyOn(api, "getVoiceStatus").mockResolvedValue({ status: "processing" });
  vi.spyOn(api, "getVoiceDraft").mockResolvedValue(voiceDraft("quote-a", "Valve", 3475));
});

afterEach(() => {
  stopPolling?.();
  stopPolling = undefined;
  registerUnauthorizedHandler(() => {});
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(deniedFetch).not.toHaveBeenCalled();
});

it("completes two uploads out of order without a Building screen or overlapping status requests", async () => {
  const firstStatus = deferred<Awaited<ReturnType<typeof api.getVoiceStatus>>>();
  const firstDraft = voiceDraft("quote-a", "Valve", 3475);
  const secondDraft = voiceDraft("quote-b", "Outlet", 5250);
  vi.mocked(api.uploadVoice).mockResolvedValueOnce({ quoteId: "quote-a", jobId: "job-a" })
    .mockResolvedValueOnce({ quoteId: "quote-b", jobId: "job-b" });
  vi.mocked(api.getVoiceStatus).mockImplementation((id) => id === "job-a"
    ? firstStatus.promise
    : Promise.resolve({ status: "complete", draftId: "quote-b" }));
  vi.mocked(api.getVoiceDraft).mockImplementation(async (id) => id === "quote-a" ? firstDraft : secondDraft);

  stopPolling = startVoicePolling();
  const first = await record();
  await vi.waitFor(() => expect(requestedIds("getVoiceStatus")).toContain("job-a"));
  const second = await record();
  await waitForDraft(second.localId, secondDraft);
  expect((await velaDb.quotes.get(first.localId))?.status).toBe("ai_processing");

  page.dispatchEvent(new Event("visibilitychange"));
  browser.dispatchEvent(new Event("pageshow"));
  await new Promise((resolve) => setTimeout(resolve, 1600));
  expect(requestedIds("getVoiceStatus")).toEqual(["job-a", "job-b"]);

  firstStatus.resolve({ status: "complete", draftId: "quote-a" });
  await waitForDraft(first.localId, firstDraft);
  expect(requestedIds("getVoiceDraft")).toEqual(["quote-b", "quote-a"]);
  expect(api.uploadVoice).toHaveBeenCalledTimes(2);
  expect(await velaDb.recordings.count()).toBe(0);
});

it("restores an offline recording on boot, uploads on reconnect and polls on return to the foreground", async () => {
  network.onLine = false;
  useVelaStore.setState({ isOnline: false });
  const quote = await record();
  await velaDb.kv.put({ key: "contractor_profile", value: JSON.stringify(contractor) });
  setStoredTokens("test-access", "test-refresh");
  useVelaStore.setState({ booted: false, authenticated: false, quotes: [], syncQueue: [], contractor: null });
  stopPolling = startVoicePolling();

  await state().boot();
  expect(state().quotes[0]).toMatchObject({ localId: quote.localId, status: "ai_processing" });
  expect(await velaDb.recordings.get(quote.localId)).toBeDefined();
  expect(api.uploadVoice).not.toHaveBeenCalled();
  expect(api.getVoiceStatus).not.toHaveBeenCalled();

  network.onLine = true;
  browser.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(requestedIds("getVoiceStatus")).toContain("job-a"));
  page.visibilityState = "hidden";
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  vi.mocked(api.getVoiceStatus).mockResolvedValue({ status: "complete", draftId: "quote-a" });
  page.visibilityState = "visible";
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  await waitForDraft(quote.localId, voiceDraft("quote-a", "Valve", 3475));
  expect(api.uploadVoice).toHaveBeenCalledTimes(1);
  expect(await velaDb.syncQueue.count()).toBe(0);
});

it("wakes on pageshow after a transient status failure", async () => {
  vi.mocked(api.getVoiceStatus).mockRejectedValueOnce(new ApiError(503, "Try again"))
    .mockResolvedValue({ status: "complete", draftId: "quote-a" });
  stopPolling = startVoicePolling();
  const quote = await record();
  await vi.waitFor(() => expect(requestedIds("getVoiceStatus")).toEqual(["job-a"]));
  expect(await velaDb.recordings.get(quote.localId)).toBeDefined();
  browser.dispatchEvent(new Event("pageshow"));
  await waitForDraft(quote.localId, voiceDraft("quote-a", "Valve", 3475));
  expect(requestedIds("getVoiceStatus")).toEqual(["job-a", "job-a"]);
  expect(api.uploadVoice).toHaveBeenCalledTimes(1);
});

it("retains audio after job failure and coalesces repeated offline retries", async () => {
  const quote = await record();
  vi.mocked(api.getVoiceStatus).mockResolvedValue({ status: "failed", failureStage: "mapping" });
  await expect(state().pollVoiceJob(quote.localId)).resolves.toBe("failed");
  expect(await velaDb.quotes.get(quote.localId)).toMatchObject({ status: "ai_failed", failureStage: "mapping" });
  expect(await (await velaDb.recordings.get(quote.localId))?.blob.text()).toBe(await audio.text());

  network.onLine = false;
  useVelaStore.setState({ isOnline: false });
  await Promise.all([state().retryVoiceUpload(quote.localId), state().retryVoiceUpload(quote.localId)]);
  expect(await velaDb.syncQueue.toArray()).toMatchObject([{ entityType: "voice_upload", entityLocalId: quote.localId }]);

  network.onLine = true;
  useVelaStore.setState({ isOnline: true });
  await state().processSyncQueue();
  expect(api.uploadVoice).toHaveBeenCalledTimes(2);
  expect(api.uploadVoice).toHaveBeenLastCalledWith(expect.any(Blob), audio.type, {
    quoteServerId: quote.serverId, clientKey: quote.clientKey, previousJobId: quote.voiceJobId,
  }, expect.any(AbortSignal));
  expect(await velaDb.syncQueue.count()).toBe(0);
});

it("recovers an older app's explicit retry using the failed job kept on the recording", async () => {
  const quote = await record();
  const id = await velaDb.syncQueue.add({
    entityType: "voice_upload", entityLocalId: quote.localId, payloadJson: "{}", status: "dead_letter",
    attempts: 1, nextRetryAt: 0, lastError: "Update Vela, then retry this recording in Settings.", createdAt: Date.now(),
  });
  vi.mocked(api.uploadVoice).mockResolvedValueOnce({ quoteId: "quote-a", jobId: "replacement" });
  await state().retrySyncItem(id);
  expect(api.uploadVoice).toHaveBeenLastCalledWith(expect.any(Blob), audio.type, {
    quoteServerId: quote.serverId, clientKey: quote.clientKey, previousJobId: quote.voiceJobId,
  }, expect.any(AbortSignal));
  expect(await velaDb.quotes.get(quote.localId)).toMatchObject({ voiceJobId: "replacement" });
  expect(await velaDb.syncQueue.count()).toBe(0);
});

it("ignores a delayed status from before retry even when the server reuses the job ID", async () => {
  const quote = await record();
  const status = deferred<Awaited<ReturnType<typeof api.getVoiceStatus>>>();
  vi.mocked(api.getVoiceStatus).mockReturnValueOnce(status.promise);
  const poll = state().pollVoiceJob(quote.localId);
  await vi.waitFor(() => expect(requestedIds("getVoiceStatus")).toContain("job-a"));
  await velaDb.quotes.update(quote.localId, { status: "ai_failed", failureStage: "asr" });
  await state().retryVoiceUpload(quote.localId);
  expect(api.uploadVoice).toHaveBeenCalledTimes(2);
  status.resolve({ status: "failed", failureStage: "mapping" });
  await poll;
  expect(await velaDb.quotes.get(quote.localId)).toMatchObject({ status: "ai_processing", voiceJobId: "job-a" });
  expect(await velaDb.recordings.get(quote.localId)).toBeDefined();
});

it("recovers a completed legacy retry even if its acknowledgement was lost", async () => {
  const quote = await record();
  const id = await velaDb.syncQueue.add({
    entityType: "voice_upload", entityLocalId: quote.localId, payloadJson: "{}", status: "dead_letter",
    attempts: 1, nextRetryAt: 0, lastError: "Update Vela, then retry this recording in Settings.", createdAt: Date.now(),
  });
  vi.mocked(api.uploadVoice).mockRejectedValueOnce(new TypeError("Lost response"));
  const get = vi.spyOn(api, "getQuote").mockResolvedValueOnce({ quote: {
    ...voiceDraft("quote-a", "Recovered valve", 3475), id: "quote-a", status: "draft_local", voiceJobId: "replacement",
  } });
  await state().retrySyncItem(id);
  await state().retrySyncItem(id);
  expect(get).toHaveBeenCalledTimes(1);
  expect(await velaDb.syncQueue.count()).toBe(0);
  expect(await velaDb.recordings.count()).toBe(0);
  expect(state().quotes).toMatchObject([{ localId: quote.localId, status: "draft_local", totalCents: 6950 }]);
  expect(api.uploadVoice).toHaveBeenCalledTimes(2);
});

it.each(["edit", "deletion", "logout", "account switch", "same-account sign-in"])("ignores a delayed draft after %s", async (change) => {
  const quote = await record();
  const draft = deferred<Awaited<ReturnType<typeof api.getVoiceDraft>>>();
  vi.mocked(api.getVoiceStatus).mockResolvedValue({ status: "complete", draftId: "quote-a" });
  vi.mocked(api.getVoiceDraft).mockReturnValueOnce(draft.promise);
  const poll = state().pollVoiceJob(quote.localId);
  await vi.waitFor(() => expect(requestedIds("getVoiceDraft")).toContain("quote-a"));

  if (change === "edit") {
    network.onLine = false;
    await state().saveQuoteDraft({ ...quote, status: "draft_local", clientSentence: "Edited on this device" });
  } else if (change === "deletion") {
    network.onLine = false;
    await state().archiveQuote(quote.localId, true);
    await state().deleteArchivedQuote(quote.localId);
  } else if (change === "logout" || change === "same-account sign-in") {
    const recording = await velaDb.recordings.get(quote.localId);
    await state().logout();
    if (change === "same-account sign-in") {
      await velaDb.quotes.put(quote);
      await velaDb.recordings.put(recording!);
      useVelaStore.setState({ authenticated: true, contractor, quotes: [quote] });
    }
  } else {
    useVelaStore.setState({ contractor: { ...contractor, id: "contractor-b" } });
  }
  network.onLine = true;
  const expected = await velaDb.quotes.get(quote.localId);
  const expectedAudio = await velaDb.recordings.get(quote.localId);

  draft.resolve(voiceDraft("quote-a", "Outdated result", 2400));
  await poll;
  expect(await velaDb.quotes.get(quote.localId)).toEqual(expected);
  expect(await velaDb.recordings.get(quote.localId)).toEqual(expectedAudio);
});

it.each([true, false])("recovers a completed quote only when its missing job matches, matching=%s", async (matches) => {
  const quote = await record();
  const expected = voiceDraft("quote-a", "Valve", 3475);
  vi.mocked(api.getVoiceStatus).mockRejectedValue(new ApiError(404, "Job missing"));
  vi.spyOn(api, "getQuote").mockResolvedValue({ quote: {
    ...expected, id: quote.serverId, clientKey: quote.clientKey, status: "draft_local",
    voiceJobId: matches ? quote.voiceJobId : "another-job",
  } });

  await expect(state().pollVoiceJob(quote.localId)).resolves.toBe(matches ? "complete" : "retry");
  expect(requestedIds("getQuote")).toEqual([quote.serverId]);
  if (matches) {
    await waitForDraft(quote.localId, expected);
    expect(await velaDb.recordings.get(quote.localId)).toBeUndefined();
  } else {
    expect(await velaDb.quotes.get(quote.localId)).toEqual(quote);
    expect(await velaDb.recordings.get(quote.localId)).toBeDefined();
  }
});

it("uses the full manually repaired quote when a retry finds its failed job superseded", async () => {
  const quote = await record();
  vi.mocked(api.getVoiceStatus).mockResolvedValueOnce({ status: "failed", failureStage: "mapping" })
    .mockRejectedValueOnce(new ApiError(404, "Job not found"));
  expect(await state().pollVoiceJob(quote.localId)).toBe("failed");
  await state().retryVoiceUpload(quote.localId);
  const details = { jobTitle: "Manual repair", customerName: "Example customer", privateNote: "Retain this note" };
  vi.spyOn(api, "getQuote").mockResolvedValue({ quote: {
    ...voiceDraft("quote-a", "Repaired valve", 3475), ...details,
    id: quote.serverId, status: "draft_local", voiceJobId: quote.voiceJobId,
  } });
  expect(await state().pollVoiceJob(quote.localId)).toBe("complete");
  expect(state().quotes).toMatchObject([{ ...details, localId: quote.localId, totalCents: 6950, localDirty: false }]);
  expect(await velaDb.syncQueue.count()).toBe(0);
});

it.each(["manual", "scheduled"])("recovers a lost upload response on %s retry", async mode => {
  const quote = await record();
  vi.mocked(api.getVoiceStatus).mockResolvedValueOnce({ status: "failed", failureStage: "mapping" });
  await expect(state().pollVoiceJob(quote.localId)).resolves.toBe("failed");
  vi.mocked(api.uploadVoice).mockRejectedValueOnce(new Error("Upload response lost"));
  vi.spyOn(api, "getQuote").mockResolvedValue({ quote: {
    id: quote.serverId, status: "ai_processing", voiceJobId: "job-b",
  } });

  await state().retryVoiceUpload(quote.localId);
  expect(api.uploadVoice).toHaveBeenCalledTimes(2);
  expect(api.getQuote).not.toHaveBeenCalled();
  const queued = await velaDb.syncQueue.toArray();
  expect(queued).toMatchObject([{ entityType: "voice_upload", entityLocalId: quote.localId, attempts: 1 }]);

  const expected = voiceDraft("quote-a", "Recovered valve", 3475);
  vi.mocked(api.getVoiceStatus).mockResolvedValue({ status: "complete", draftId: "quote-a" });
  vi.mocked(api.getVoiceDraft).mockResolvedValue(expected);
  if (mode === "scheduled") {
    vi.spyOn(Date, "now").mockReturnValue(queued[0].nextRetryAt);
    stopPolling = startVoicePolling();
  } else {
    await state().retrySyncItem(queued[0].id!);
    expect(await velaDb.quotes.get(quote.localId)).toMatchObject({ voiceJobId: "job-b", status: "ai_processing" });
    await expect(state().pollVoiceJob(quote.localId)).resolves.toBe("complete");
  }
  await waitForDraft(quote.localId, expected);
  expect(requestedIds("getQuote")).toEqual([quote.serverId]);
  expect(api.uploadVoice).toHaveBeenCalledTimes(2);
  expect(await velaDb.syncQueue.count()).toBe(0);
  expect(requestedIds("getVoiceStatus")).toEqual(["job-a", "job-b"]);
});

it("refreshes a completed draft and a deleted job from another tab on return to the foreground", async () => {
  page.hidden = true;
  page.visibilityState = "hidden";
  const first = await record();
  vi.mocked(api.uploadVoice).mockResolvedValueOnce({ quoteId: "quote-b", jobId: "job-b" });
  const second = await record();
  stopPolling = startVoicePolling();
  await velaDb.quotes.update(first.localId, { status: "draft_local", clientSentence: "Finished in another tab" });
  await velaDb.quotes.delete(second.localId);
  expect(state().quotes).toHaveLength(2);

  page.hidden = false;
  page.visibilityState = "visible";
  page.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(state().quotes).toMatchObject([{
    localId: first.localId, status: "draft_local", clientSentence: "Finished in another tab",
  }]));
  expect(api.getVoiceStatus).not.toHaveBeenCalled();
  expect(api.getVoiceDraft).not.toHaveBeenCalled();
});

it("does not load another tab's new account into the previous session on wake", async () => {
  const a = await record();
  await clearAllLocalData();
  await velaDb.kv.put({ key: "contractor_profile", value: JSON.stringify({ id: "contractor-b" }) });
  await velaDb.quotes.put({ ...a, localId: "other", serverId: "other", voiceJobId: "other-job" });
  await state().pollVoiceJob(a.localId);
  expect(state().quotes).toEqual([a]);
  expect(api.getVoiceStatus).not.toHaveBeenCalled();
  expect(api.getVoiceDraft).not.toHaveBeenCalled();
});

it("only retries voice work on a timer and keeps local data after a temporary refresh failure", async () => {
  network.onLine = false;
  useVelaStore.setState({ isOnline: false });
  const a = await record();
  const pending = (await velaDb.syncQueue.toArray())[0];
  await velaDb.syncQueue.update(pending.id!, { attempts: 1 });
  await velaDb.syncQueue.add({ ...pending, id: undefined, entityType: "quote_create" });
  const create = vi.spyOn(api, "createQuote");
  const unauthorized = vi.fn();
  registerUnauthorizedHandler(unauthorized);
  setStoredTokens("test-a", "test-r");
  vi.mocked(api.uploadVoice).mockRestore();
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  network.onLine = true;
  useVelaStore.setState({ isOnline: true, syncQueue: await velaDb.syncQueue.toArray() });
  stopPolling = startVoicePolling();
  await vi.waitFor(() => expect(state().syncQueue.find(q => q.entityType === "voice_upload")?.attempts).toBe(2));
  expect(create).not.toHaveBeenCalled();
  expect(unauthorized).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(await velaDb.recordings.get(a.localId)).toBeDefined();
  expect(state().authenticated).toBe(true);
});

it("preserves a local archive when a missing job falls back to a completed server quote", async () => {
  const quote = await record();
  network.onLine = false;
  useVelaStore.setState({ isOnline: false });
  await state().archiveQuote(quote.localId, true);
  network.onLine = true;
  useVelaStore.setState({ isOnline: true });
  const expected = voiceDraft("quote-a", "Valve", 3475);
  vi.mocked(api.getVoiceStatus).mockRejectedValue(new ApiError(404, "Job missing"));
  vi.spyOn(api, "getQuote").mockResolvedValue({ quote: {
    ...expected, id: quote.serverId, isArchived: false, status: "draft_local", voiceJobId: quote.voiceJobId,
  } });

  await expect(state().pollVoiceJob(quote.localId)).resolves.toBe("complete");
  await waitForDraft(quote.localId, expected);
  expect(await velaDb.quotes.get(quote.localId)).toMatchObject({ isArchived: true });
  expect(state().quotes.find((saved) => saved.localId === quote.localId)?.isArchived).toBe(true);
});

it("keeps a successful upload out of the queue when the subsequent cache reload fails", async () => {
  const catalogRead = vi.spyOn(velaDb.catalog, "toArray");
  vi.mocked(api.uploadVoice).mockImplementationOnce(async () => {
    catalogRead.mockRejectedValueOnce(new Error("Cache reload failed"));
    return { quoteId: "quote-a", jobId: "job-a" };
  });
  const quote = await record();
  expect(await velaDb.syncQueue.count()).toBe(0);
  vi.mocked(api.getVoiceStatus).mockResolvedValue({ status: "complete", draftId: "quote-a" });
  stopPolling = startVoicePolling();
  browser.dispatchEvent(new Event("pageshow"));

  await waitForDraft(quote.localId, voiceDraft("quote-a", "Valve", 3475));
  expect(api.uploadVoice).toHaveBeenCalledTimes(1);
  expect(await velaDb.syncQueue.count()).toBe(0);
});

it("resumes a lost initial response online using the same client key", async () => {
  vi.mocked(api.uploadVoice).mockRejectedValueOnce(new TypeError("Response lost"));
  const quote = await record();
  const [queued] = await velaDb.syncQueue.toArray();
  expect(queued.attempts).toBe(1);
  expect(queued.nextRetryAt).toBeGreaterThan(Date.now());
  vi.spyOn(Date, "now").mockReturnValue(queued.nextRetryAt);
  vi.mocked(api.getVoiceStatus).mockResolvedValue({ status: "complete", draftId: "quote-a" });
  stopPolling = startVoicePolling();
  await waitForDraft(quote.localId, voiceDraft("quote-a", "Valve", 3475));
  expect(vi.mocked(api.uploadVoice).mock.calls.map(([, , meta]) => meta.clientKey))
    .toEqual([quote.localId, quote.localId]);
  expect(await velaDb.syncQueue.count()).toBe(0);
});

it("runs a requested draft sync after an in-flight voice retry", async () => {
  const original = await record();
  vi.mocked(api.getVoiceStatus).mockResolvedValueOnce({ status: "complete", draftId: "quote-a" });
  await state().pollVoiceJob(original.localId);
  const draft = state().quotes[0];
  network.onLine = false;
  await record();
  network.onLine = true;
  const response = deferred<{ quoteId: string; jobId: string }>();
  vi.mocked(api.uploadVoice).mockReturnValueOnce(response.promise);
  const save = vi.spyOn(api, "updateQuote").mockResolvedValue({ quote: { ...draft, id: draft.serverId } });
  const retry = state().processSyncQueue("voice");
  await vi.waitFor(() => expect(api.uploadVoice).toHaveBeenCalledTimes(2));
  await state().saveQuoteDraft({ ...draft, jobTitle: "Manual edit" });
  response.resolve({ quoteId: "quote-b", jobId: "job-b" });
  await retry;
  await vi.waitFor(() => expect(state().syncQueue).toHaveLength(0));
  expect(save).toHaveBeenCalledTimes(1);
  expect(api.uploadVoice).toHaveBeenCalledTimes(2);
});

it.each([true, false])("retains oversized audio without automatic retransmission, online=%s", async online => {
  network.onLine = online;
  vi.mocked(api.uploadVoice).mockRejectedValue(new ApiError(413, "Recording too large"));
  const quote = await record();
  network.onLine = true;
  await state().processSyncQueue();
  expect(await velaDb.quotes.get(quote.localId)).toMatchObject({ status: "ai_failed" });
  expect(await velaDb.recordings.get(quote.localId)).toBeDefined();
  expect(await velaDb.syncQueue.count()).toBe(0);
  expect(api.uploadVoice).toHaveBeenCalledTimes(1);
});
