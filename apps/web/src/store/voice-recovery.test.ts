import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, clearStoredTokens, getStoredTokens, registerUnauthorizedHandler, setStoredTokens } from "../api/client";
import { clearAllLocalData, velaDb } from "../db/vela-db";
import type { ContractorProfile } from "../types/models";
import { useVelaStore } from "./use-vela-store";

const state = useVelaStore.getState;
const browser = Object.assign(new EventTarget(), { location: { origin: "http://test.invalid" } });
const network = { onLine: false };
const audio = new Blob(["synthetic recording"], { type: "audio/webm" });
const owner: ContractorProfile = {
  id: "owner-a", email: null, phone: null, displayName: "Fictional Plumbing",
  trade: "plumbing", hourlyRateCents: null, markupPercent: null,
  countryCode: "US", currencyCode: "USD", unitSystem: "imperial", vatPercent: 0,
};
const otherOwner = { ...owner, id: "owner-b", displayName: "Fictional Electric" };
const storedTokens = { accessToken: "test-access", refreshToken: "test-refresh" };
const loginTokens = { accessToken: "login-access", refreshToken: "login-refresh" };
const uploaded = { quoteId: "remote-voice-quote", jobId: "remote-voice-job" };
const fetchMock = vi.fn<typeof fetch>();
const uploadResponse = vi.fn<(body: FormData) => Promise<Response>>();
const refreshResponse = vi.fn<() => Response>();
const activeQuotesResponse = vi.fn<() => Response>();
let signingInAs: ContractorProfile;
const unexpectedRequests: string[] = [];
const backgroundWork: Promise<unknown>[] = [];
const delayedRoutes = new Map<string, Promise<Response>>();

function delayRoute(route: string) {
  let resolve!: (response: Response) => void;
  delayedRoutes.set(route, new Promise(done => { resolve = done; }));
  return resolve;
}

function storageChanged() {
  browser.dispatchEvent(Object.assign(new Event("storage"), { key: "vela_access_token" }));
}

async function replaceAccountInOtherTab() {
  await clearAllLocalData();
  await velaDb.kv.put({ key: "contractor_profile", value: JSON.stringify(otherOwner) });
  setStoredTokens(loginTokens.accessToken, loginTokens.refreshToken);
  storageChanged();
}

function watchStoreWork() {
  const { hydrateFromServer, logout } = state();
  useVelaStore.setState({
    hydrateFromServer: () => {
      const work = hydrateFromServer();
      backgroundWork.push(work);
      return work;
    },
    logout: () => {
      const work = logout();
      backgroundWork.push(work);
      return work;
    },
  });
}

function resetStore() {
  useVelaStore.setState({ ...useVelaStore.getInitialState(), isOnline: network.onLine }, true);
  watchStoreWork();
}

function pathOf(input: RequestInfo | URL) {
  const url = new URL(String(input), "http://test.invalid");
  return url.pathname + url.search;
}

function countRequests(path: string, method = "GET") {
  return fetchMock.mock.calls.filter(([input, init]) => pathOf(input) === path && (init?.method ?? "GET") === method).length;
}

async function saveManualDraft() {
  const quote = await state().createManualQuote();
  await state().saveQuoteDraft({
    ...quote,
    jobTitle: "Manual fixture",
    lineItems: [{
      id: "test-valve", clientId: "test-valve", name: "Valve", quantity: 2, unitPriceCents: 3150,
      unit: "each", confidence: null, catalogItemId: null, privateNote: null,
      priceSource: null, quantitySource: null, optionGroupId: null, optionRole: null, roomId: null,
    }],
  });
  return quote.localId;
}

function record() {
  return state().saveVoiceRecordingAndQueue(audio, audio.type, 1);
}

async function expectPendingRecording(localId: string) {
  expect(await velaDb.quotes.get(localId)).toMatchObject({ localId, status: "ai_processing", serverId: null });
  const recording = await velaDb.recordings.get(localId);
  expect(await recording?.blob.text()).toBe(await audio.text());
  expect(await velaDb.syncQueue.where({ entityLocalId: localId }).toArray()).toMatchObject([
    { entityType: "voice_upload", entityLocalId: localId, status: "pending" },
  ]);
}

async function expectManualDraft(localId: string) {
  expect(await velaDb.quotes.get(localId)).toMatchObject({
    localId, serverId: null, jobTitle: "Manual fixture", totalCents: 6300,
    lineItems: [{ name: "Valve", quantity: 2, unitPriceCents: 3150 }],
  });
  expect(await velaDb.syncQueue.where({ entityLocalId: localId }).toArray()).toMatchObject([
    { entityType: "quote_update", entityLocalId: localId, status: "pending" },
  ]);
}

async function bootOnlineAndWaitForHydration() {
  network.onLine = true;
  resetStore();
  await state().boot();
  await vi.waitFor(() => expect(activeQuotesResponse).toHaveBeenCalled());
  await Promise.all(backgroundWork);
}

beforeEach(async () => {
  await clearAllLocalData();
  await velaDb.kv.put({ key: "contractor_profile", value: JSON.stringify(owner) });
  network.onLine = false;
  signingInAs = owner;
  unexpectedRequests.length = 0;
  backgroundWork.length = 0;
  delayedRoutes.clear();
  fetchMock.mockReset();
  uploadResponse.mockReset().mockImplementation(async () => Response.json(uploaded));
  activeQuotesResponse.mockReset().mockImplementation(() => Response.json({ quotes: [] }));
  refreshResponse.mockReset().mockImplementation(() => new Response(null, { status: 503 }));
  fetchMock.mockImplementation(async (input, init) => {
    const path = pathOf(input);
    const method = init?.method ?? "GET";
    const delayed = delayedRoutes.get(`${method} ${path}`);
    if (delayed) return delayed;
    switch (`${method} ${path}`) {
      case "POST /voice/upload": return uploadResponse(init?.body as FormData);
      case "POST /auth/refresh": return refreshResponse();
      case "GET /quotes": return activeQuotesResponse();
      case "GET /quotes?archived=true": return Response.json({ quotes: [] });
      case "GET /catalog": return Response.json({ items: [] });
      case "GET /rate-card": return Response.json({ entries: [] });
      case "POST /auth/login": return Response.json({ ...loginTokens, contractor: signingInAs });
      case "POST /auth/logout": return new Response(null, { status: 204 });
      default:
        unexpectedRequests.push(`${method} ${path}`);
        throw new Error("Unexpected request in voice recovery test");
    }
  });
  const tokens = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => tokens.get(key) ?? null,
    setItem: (key: string, value: string) => tokens.set(key, value),
    removeItem: (key: string) => tokens.delete(key),
  });
  vi.stubGlobal("navigator", network);
  vi.stubGlobal("window", browser);
  vi.stubGlobal("fetch", fetchMock);
  setStoredTokens(storedTokens.accessToken, storedTokens.refreshToken);
  resetStore();
  await state().boot();
});

afterEach(async () => {
  await Promise.allSettled(backgroundWork);
  registerUnauthorizedHandler(() => {});
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(unexpectedRequests).toEqual([]);
});

it("keeps an unrelated manual draft and the first online recording when refresh is temporarily unavailable", async () => {
  const manualId = await saveManualDraft();
  network.onLine = true;
  useVelaStore.setState({ isOnline: true });
  uploadResponse.mockResolvedValueOnce(new Response(null, { status: 401 }));

  const quote = await record();
  await Promise.all(backgroundWork);

  expect(refreshResponse).toHaveBeenCalledTimes(1);
  expect(countRequests("/auth/logout", "POST")).toBe(0);
  expect(getStoredTokens()).toEqual(storedTokens);
  expect(state().authenticated).toBe(true);
  await expectManualDraft(manualId);
  await expectPendingRecording(quote.localId);
});

it("keeps offline work when the startup quote list gets a 401 and refresh returns 503", async () => {
  const manualId = await saveManualDraft();
  const recording = await record();
  const pending = await velaDb.syncQueue.toArray();
  await velaDb.syncQueue.bulkPut(pending.map(item => ({ ...item, nextRetryAt: Date.now() + 60_000 })));
  activeQuotesResponse.mockReturnValueOnce(new Response(null, { status: 401 }));

  await bootOnlineAndWaitForHydration();
  await Promise.all(backgroundWork);

  expect(refreshResponse).toHaveBeenCalledTimes(1);
  expect(countRequests("/auth/logout", "POST")).toBe(0);
  expect(getStoredTokens()).toEqual(storedTokens);
  expect(state().authenticated).toBe(true);
  await expectManualDraft(manualId);
  await expectPendingRecording(recording.localId);
});

it.each(["same owner", "different owner"])("pauses after an invalid refresh and protects the saved work on %s sign-in", async (account) => {
  const manualId = await saveManualDraft();
  network.onLine = true;
  useVelaStore.setState({ isOnline: true });
  uploadResponse.mockResolvedValueOnce(new Response(null, { status: 401 }));
  refreshResponse.mockReturnValueOnce(new Response(null, { status: 401 }));

  const recorded = await record();
  await Promise.all(backgroundWork);
  await vi.waitFor(() => expect(state().authenticated).toBe(false));
  expect(refreshResponse).toHaveBeenCalledTimes(1);
  expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
  expect(state().quotes).toEqual([]);
  await expectManualDraft(manualId);
  await expectPendingRecording(recorded.localId);
  expect(countRequests("/auth/logout", "POST")).toBe(0);

  resetStore();
  await state().boot();
  expect(state().authenticated).toBe(false);
  expect(state().quotes).toEqual([]);
  expect(state().syncQueue).toEqual([]);

  const recordingRetry = await velaDb.syncQueue.where({ entityLocalId: recorded.localId }).first();
  const resumeTime = recordingRetry!.nextRetryAt + 1;
  await velaDb.syncQueue.where({ entityLocalId: manualId }).modify({ nextRetryAt: resumeTime + 60_000 });
  vi.spyOn(Date, "now").mockReturnValue(resumeTime);
  await state().processSyncQueue("voice");
  await state().processSyncQueue();
  expect(uploadResponse).toHaveBeenCalledTimes(1);
  expect(refreshResponse).toHaveBeenCalledTimes(1);

  signingInAs = account === "same owner" ? owner : { ...owner, id: "owner-b" };
  const login = state().login("test@example.invalid", "test-password");

  if (account === "same owner") {
    await login;
    expect(state().contractor?.id).toBe(owner.id);
    expect(getStoredTokens()).toEqual(loginTokens);
    await vi.waitFor(() => expect(state().quotes).toEqual(expect.arrayContaining([
      expect.objectContaining({ localId: recorded.localId, serverId: uploaded.quoteId, voiceJobId: uploaded.jobId }),
      expect.objectContaining({ localId: manualId, jobTitle: "Manual fixture" }),
    ])));
    expect(uploadResponse).toHaveBeenCalledTimes(2);
    expect(uploadResponse.mock.calls.map(([form]) => form.get("clientKey"))).toEqual([recorded.localId, recorded.localId]);
    expect(await velaDb.syncQueue.where({ entityLocalId: recorded.localId }).count()).toBe(0);
    await expectManualDraft(manualId);
  } else {
    await expect(login).rejects.toBeInstanceOf(Error);
    await state().processSyncQueue("voice");
    expect(uploadResponse).toHaveBeenCalledTimes(1);
    expect(activeQuotesResponse).not.toHaveBeenCalled();
    expect(state().authenticated).toBe(false);
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    expect(state().quotes).toEqual([]);
    expect(state().syncQueue).toEqual([]);
    await expectManualDraft(manualId);
    await expectPendingRecording(recorded.localId);
  }
});

it("saves an active recording when the session expires and uploads it after the owner signs back in", async () => {
  network.onLine = true;
  useVelaStore.setState({ isOnline: true });
  activeQuotesResponse.mockReturnValueOnce(new Response(null, { status: 401 }));
  refreshResponse.mockReturnValueOnce(new Response(null, { status: 401 }));

  const finishCapture = state().beginVoiceCapture();
  let localId: string;
  try {
    await expect(api.listQuotes()).rejects.toBeInstanceOf(Error);
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    expect(state().contractor?.id).toBe(owner.id);

    ({ localId } = await record());
    await expectPendingRecording(localId);
    expect(uploadResponse).not.toHaveBeenCalled();
  } finally {
    finishCapture();
  }

  expect(state().authenticated).toBe(false);
  expect(state().quotes).toEqual([]);
  await state().login("test@example.invalid", "test-password");

  expect(state().quotes).toMatchObject([{ localId, serverId: uploaded.quoteId, voiceJobId: uploaded.jobId }]);
  expect(uploadResponse).toHaveBeenCalledTimes(1);
  expect(uploadResponse.mock.calls[0][0].get("clientKey")).toBe(localId);
});

it("saves live audio after another tab removes the tokens and uploads it once at sign-in", async () => {
  network.onLine = true;
  useVelaStore.setState({ isOnline: true });
  const finishCapture = state().beginVoiceCapture();
  let localId: string;
  try {
    clearStoredTokens();
    storageChanged();
    ({ localId } = await record());
    await expectPendingRecording(localId);
    expect(uploadResponse).not.toHaveBeenCalled();
  } finally {
    finishCapture();
  }

  expect(state().authenticated).toBe(false);
  await state().login("test@example.invalid", "test-password");
  expect(state().quotes).toMatchObject([{ localId, serverId: uploaded.quoteId }]);
  expect(uploadResponse).toHaveBeenCalledTimes(1);
  expect(uploadResponse.mock.calls[0][0].get("clientKey")).toBe(localId);
});

it.each(["expiry", "account change"])("does not expose cached rows when startup races with %s", async (event) => {
  const { localId } = await record();
  resetStore();
  const read = velaDb.catalog.toArray.bind(velaDb.catalog);
  vi.spyOn(velaDb.catalog, "toArray").mockImplementationOnce(() => {
    if (event === "expiry") clearStoredTokens();
    else setStoredTokens(loginTokens.accessToken, loginTokens.refreshToken);
    storageChanged();
    return read();
  });
  await state().boot();
  expect(state().authenticated).toBe(false);
  expect(state().contractor).toBeNull();
  expect(state().quotes).toEqual([]);
  expect(state().syncQueue).toEqual([]);
  await expectPendingRecording(localId);
  expect(uploadResponse).not.toHaveBeenCalled();
});

it("leaves another tab's new owner and recording intact when an earlier logout settles", async () => {
  const finish = delayRoute("POST /auth/logout");
  network.onLine = true;
  const loggingOut = state().logout();
  try {
    await vi.waitFor(() => expect(countRequests("/auth/logout", "POST")).toBe(1));
    await replaceAccountInOtherTab();
    await velaDb.recordings.put({ quoteLocalId: "other-recording", blob: audio, mime: audio.type, durationSec: 1, createdAt: Date.now() });
    await velaDb.syncQueue.add({
      entityLocalId: "other-recording", entityType: "voice_upload", status: "pending", payloadJson: "{}",
      attempts: 0, nextRetryAt: 0, lastError: null, createdAt: Date.now(),
    });
    finish(new Response(null, { status: 204 }));
    await loggingOut;
    expect(getStoredTokens()).toEqual(loginTokens);
    expect(await velaDb.kv.get("contractor_profile")).toMatchObject({ value: JSON.stringify(otherOwner) });
    expect(await velaDb.recordings.count()).toBe(1);
    expect(await velaDb.syncQueue.count()).toBe(1);
    expect(uploadResponse).not.toHaveBeenCalled();
  } finally {
    finish(new Response(null, { status: 503 }));
    await loggingOut;
  }
});

it("keeps a stale demo capture out of another tab's real account", async () => {
  await state().enterDemoMode();
  const demoQuote = state().quotes[0];
  const finishCapture = state().beginVoiceCapture();
  try {
    await replaceAccountInOtherTab();
    const realQuote = { ...demoQuote, localId: "real-account-draft", jobTitle: "Other account draft" };
    await velaDb.quotes.put(realQuote);
    await Promise.allSettled([record()]);

    expect(await velaDb.recordings.count()).toBe(0);
    expect(await velaDb.syncQueue.count()).toBe(0);
    expect(await velaDb.quotes.toArray()).toEqual([realQuote]);
    expect(state().quotes.map(quote => quote.localId)).not.toContain(realQuote.localId);
  } finally {
    finishCapture();
  }
});

it.each([200, 503])("discards delayed profile and catalog responses from the old account (HTTP %i)", async (status) => {
  const finishProfile = delayRoute("POST /onboarding/profile");
  const finishCatalog = delayRoute("POST /onboarding/seed");
  network.onLine = true;
  const saving = state().saveContractorProfile({ trade: "plumbing", hourlyRateCents: 5000 });
  const seeding = state().seedCatalog("plumbing");
  const settled = Promise.allSettled([saving, seeding]);
  try {
    await vi.waitFor(() => {
      expect(countRequests("/onboarding/profile", "POST")).toBe(1);
      expect(countRequests("/onboarding/seed", "POST")).toBe(1);
    });
    await replaceAccountInOtherTab();
    const catalogItem = {
      id: "other-catalog-item", name: "Switch", unit: "each", unitPriceCents: 1950,
      category: "electrical", updatedAt: "2026-01-01T00:00:00Z", isArchived: false,
    };
    await velaDb.catalog.put(catalogItem);
    finishProfile(Response.json({ contractor: { ...owner, hourlyRateCents: 5000 } }, { status }));
    finishCatalog(Response.json({ items: [{ ...catalogItem, id: "old-catalog-item" }] }, { status }));
    await settled;

    expect(await velaDb.kv.get("contractor_profile")).toEqual({ key: "contractor_profile", value: JSON.stringify(otherOwner) });
    expect(await velaDb.catalog.toArray()).toEqual([catalogItem]);
    expect(await velaDb.syncQueue.count()).toBe(0);
  } finally {
    finishProfile(new Response(null, { status: 503 }));
    finishCatalog(new Response(null, { status: 503 }));
    await settled;
  }
});

it.each(["demo", "other account"])("protects an unqueued local edit to a server-backed draft when switching to %s", async (destination) => {
  const { localId } = await state().createManualQuote();
  await velaDb.quotes.update(localId, { serverId: "remote-manual", jobTitle: "Unsynced local edit" });
  expect(await velaDb.syncQueue.count()).toBe(0);
  signingInAs = otherOwner;

  const changing = destination === "demo" ? state().enterDemoMode() : state().login("test@example.invalid", "test-password");
  await expect(changing).rejects.toBeInstanceOf(Error);
  expect(state().contractor?.id).toBe(owner.id);
  expect(getStoredTokens()).toEqual(storedTokens);
  expect(await velaDb.quotes.get(localId)).toMatchObject({ serverId: "remote-manual", jobTitle: "Unsynced local edit" });
});

it("protects new work saved in the original account during registration", async () => {
  const finishRegistration = delayRoute("POST /auth/register");
  const registering = state().register("new-account@example.invalid", "test-password");
  const settled = Promise.allSettled([registering]);
  try {
    await vi.waitFor(() => expect(countRequests("/auth/register", "POST")).toBe(1));
    const localId = await saveManualDraft();
    finishRegistration(Response.json({ ...loginTokens, contractor: otherOwner }));

    await expect(registering).rejects.toBeInstanceOf(Error);
    expect(state().contractor?.id).toBe(owner.id);
    expect(getStoredTokens()).toEqual(storedTokens);
    await expectManualDraft(localId);
  } finally {
    finishRegistration(new Response(null, { status: 503 }));
    await settled;
  }
});

it("commits the audio, quote and queue intent before the first online upload finishes", async () => {
  network.onLine = true;
  useVelaStore.setState({ isOnline: true });
  let completeUpload!: (response: Response) => void;
  uploadResponse.mockReturnValueOnce(new Promise(resolve => { completeUpload = resolve; }));

  const recording = record();
  try {
    await vi.waitFor(() => expect(uploadResponse).toHaveBeenCalledTimes(1));
    const [[form]] = uploadResponse.mock.calls;
    const localId = String(form.get("clientKey"));
    await expectPendingRecording(localId);
    expect(form.get("previousJobId")).toBe("");
  } finally {
    completeUpload(Response.json(uploaded));
    await recording;
  }

  const { localId } = await recording;
  expect(await velaDb.quotes.get(localId)).toMatchObject({ serverId: uploaded.quoteId, voiceJobId: uploaded.jobId });
  expect(await velaDb.syncQueue.where({ entityLocalId: localId }).count()).toBe(0);
});

it("repairs a legacy orphan on offline restart and uploads its saved recording on reconnect", async () => {
  const { localId } = await record();
  await velaDb.syncQueue.where({ entityLocalId: localId }).delete();
  resetStore();

  await state().boot();
  await expectPendingRecording(localId);
  expect(uploadResponse).not.toHaveBeenCalled();

  network.onLine = true;
  browser.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(state().quotes).toMatchObject([
    { localId, serverId: uploaded.quoteId, voiceJobId: uploaded.jobId },
  ]));
  expect(uploadResponse).toHaveBeenCalledTimes(1);
  expect(uploadResponse.mock.calls[0][0].get("clientKey")).toBe(localId);
  expect(await velaDb.syncQueue.where({ entityLocalId: localId }).count()).toBe(0);
});

async function loseFirstUploadResponse() {
  network.onLine = true;
  useVelaStore.setState({ isOnline: true });
  uploadResponse.mockRejectedValueOnce(new TypeError("Synthetic response loss"));
  const { localId } = await record();
  const queued = await velaDb.syncQueue.where({ entityLocalId: localId }).first();
  expect(queued?.nextRetryAt).toBeGreaterThan(Date.now());
  return { localId, nextRetryAt: queued!.nextRetryAt };
}

it("reconciles a completed upload from the quote list under the original local ID during retry backoff", async () => {
  const { localId } = await loseFirstUploadResponse();
  const metadata = {
    customerName: "Synthetic customer", jobTitle: "Valve replacement", privateNote: "Synthetic private note",
    clientSentence: "Replace two valves", exclusions: "Painting excluded",
    rooms: [{ id: "fixture-room", name: "Utility room", privateNote: null }],
  };
  const photo = { id: "photo-remote", clientId: "photo-client", mime: "image/jpeg", roomId: "fixture-room", lineClientId: null };
  activeQuotesResponse.mockReturnValueOnce(Response.json({ quotes: [{
    id: uploaded.quoteId, voiceJobId: uploaded.jobId, clientKey: localId,
    status: "draft_local", totalCents: 6300, ...metadata, photos: [photo],
    lineItems: [{ name: "Recovered valve", quantity: 2, unitPriceCents: 3150 }],
  }] }));

  await bootOnlineAndWaitForHydration();

  const expected = [{
    localId, clientKey: localId, serverId: uploaded.quoteId, status: "draft_local", totalCents: 6300,
    ...metadata, photos: [{ ...photo, uploaded: true }],
    lineItems: [{ name: "Recovered valve", quantity: 2, unitPriceCents: 3150 }],
  }];
  expect(await velaDb.quotes.toArray()).toMatchObject(expected);
  expect(state().quotes).toMatchObject(expected);
  expect(uploadResponse).toHaveBeenCalledTimes(1);
  expect(await velaDb.syncQueue.where({ entityLocalId: localId }).count()).toBe(0);
  expect(await velaDb.recordings.get(localId)).toBeUndefined();
});

it.each(["same job", "different job", "manual edit"])("reopens a recovered recording after server completion with %s", async scenario => {
  const { localId } = await loseFirstUploadResponse();
  const processing = {
    id: uploaded.quoteId, clientKey: localId, voiceJobId: uploaded.jobId, status: "ai_processing",
    updatedAt: "2026-01-12T00:00:00Z",
  };
  activeQuotesResponse.mockReturnValueOnce(Response.json({ quotes: [processing] }));
  await bootOnlineAndWaitForHydration();
  expect(state().quotes).toMatchObject([{ localId, status: "ai_processing", voiceJobId: uploaded.jobId }]);
  expect(await velaDb.syncQueue.count()).toBe(0);
  expect(await velaDb.recordings.count()).toBe(1);
  if (scenario === "manual edit") {
    network.onLine = false;
    await state().saveQuoteDraft({ ...state().quotes[0], status: "draft_local", jobTitle: "My edit" });
    await velaDb.syncQueue.toCollection().modify({ nextRetryAt: Date.now() + 60_000 });
  }
  const completed = {
    ...processing, status: "draft_local", updatedAt: "2026-01-12T00:00:09Z",
    voiceJobId: scenario === "different job" ? "other-job" : uploaded.jobId,
    lineItems: [{ name: "Outlets", quantity: 4, unitPriceCents: 3500 }], totalCents: 14000,
  };
  activeQuotesResponse.mockClear().mockReturnValueOnce(Response.json({ quotes: [completed] }));
  await bootOnlineAndWaitForHydration();
  if (scenario === "same job") {
    expect(state().quotes).toMatchObject([{ localId, status: "draft_local", needsReviewConflict: false, totalCents: 14000 }]);
    expect(await velaDb.recordings.count()).toBe(0);
  } else {
    expect(state().quotes[0].voiceJobId).toBe(uploaded.jobId);
    expect(state().quotes[0].lineItems).toEqual([]);
    if (scenario === "manual edit") expect(state().quotes[0].jobTitle).toBe("My edit");
    expect(await velaDb.recordings.count()).toBe(1);
  }
  expect(uploadResponse).toHaveBeenCalledTimes(1);
});

it("reconciles a lost upload response that another device already sent and clears its intent and audio", async () => {
  const { localId } = await loseFirstUploadResponse();
  const frozen = {
    status: "sent", totalCents: 6300, sentAt: "2026-01-01T00:00:00Z", jobTitle: "Sent valve quote",
    lineItems: [{ name: "Valve", quantity: 2, unitPriceCents: 3150 }],
  };
  activeQuotesResponse.mockReturnValueOnce(Response.json({ quotes: [{
    id: uploaded.quoteId, voiceJobId: uploaded.jobId, clientKey: localId, ...frozen,
  }] }));

  await bootOnlineAndWaitForHydration();

  expect(await velaDb.quotes.toArray()).toMatchObject([{ localId, serverId: uploaded.quoteId, ...frozen }]);
  expect(state().quotes).toMatchObject([{ localId, serverId: uploaded.quoteId, ...frozen }]);
  expect(await velaDb.recordings.get(localId)).toBeUndefined();
  expect(await velaDb.syncQueue.where({ entityLocalId: localId }).count()).toBe(0);
  expect(uploadResponse).toHaveBeenCalledTimes(1);
});

it("keeps the audio and retry intent when the listed upload is still processing without a job", async () => {
  const { localId, nextRetryAt } = await loseFirstUploadResponse();
  activeQuotesResponse.mockReturnValueOnce(Response.json({ quotes: [{
    id: uploaded.quoteId, clientKey: localId, status: "ai_processing", voiceJobId: null,
  }] }));

  await bootOnlineAndWaitForHydration();

  expect(await velaDb.quotes.toArray()).toMatchObject([{ localId, status: "ai_processing", voiceJobId: null }]);
  expect(await (await velaDb.recordings.get(localId))?.blob.text()).toBe(await audio.text());
  expect(await velaDb.syncQueue.where({ entityLocalId: localId }).toArray()).toMatchObject([
    { entityType: "voice_upload", entityLocalId: localId, status: "pending" },
  ]);
  expect(uploadResponse).toHaveBeenCalledTimes(1);
  vi.spyOn(Date, "now").mockReturnValue(nextRetryAt + 1);
  const get = vi.spyOn(api, "getQuote").mockResolvedValueOnce({
    quote: { id: uploaded.quoteId, status: "ai_failed", voiceJobId: null },
  });
  await state().processSyncQueue("voice");

  expect(get).toHaveBeenCalledWith(uploaded.quoteId, expect.any(AbortSignal));
  expect(uploadResponse.mock.calls[1][0].get("quoteServerId")).toBe(uploaded.quoteId);
  expect(uploadResponse.mock.calls.map(([form]) => form.get("clientKey"))).toEqual([localId, localId]);
  expect(await velaDb.quotes.toArray()).toMatchObject([
    { localId, serverId: uploaded.quoteId, voiceJobId: uploaded.jobId },
  ]);
  expect(await velaDb.syncQueue.where({ entityLocalId: localId }).count()).toBe(0);
});

it("checks a busy upload by ID without resending its audio after the server finishes", async () => {
  const { localId, nextRetryAt } = await loseFirstUploadResponse();
  const id = "11111111-2222-4333-8444-555555555555";
  uploadResponse.mockResolvedValueOnce(Response.json({ code: "VOICE_UPLOAD_PENDING", quoteId: id }, { status: 503 }));
  const now = vi.spyOn(Date, "now").mockReturnValue(nextRetryAt);
  await state().processSyncQueue("voice");
  await expectPendingRecording(localId);
  const [busy] = await velaDb.syncQueue.toArray();
  now.mockReturnValue(busy.nextRetryAt);
  const get = vi.spyOn(api, "getQuote").mockResolvedValueOnce({ quote: {
    id, voiceJobId: uploaded.jobId, status: "draft_local", jobTitle: "Completed on another device",
    lineItems: [{ name: "Valve", quantity: 2, unitPriceCents: 3150 }],
  } });
  await state().processSyncQueue("voice");
  expect(get).toHaveBeenCalledWith(id, expect.any(AbortSignal));
  expect(uploadResponse).toHaveBeenCalledTimes(2);
  expect(await velaDb.quotes.toArray()).toMatchObject([{
    localId, status: "draft_local", serverId: id, jobTitle: "Completed on another device", totalCents: 6300,
  }]);
  expect(await velaDb.recordings.count()).toBe(0);
  expect(await velaDb.syncQueue.count()).toBe(0);
});
