import type {
  CatalogItem,
  ContractorProfile,
  CountryCode,
  CurrencyCode,
  CustomerQuotePayload,
  Quote,
  QuoteLineItem,
  QuotePhoto,
  RateCardEntry,
  UnitSystem,
} from "../types/models";
import { sameCustomerQuote } from "../domain/customer-version";
import { isFrozenStatus } from "../domain/quote-logic";

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, "") ?? "";

const ACCESS_KEY = "vela_access_token";
const REFRESH_KEY = "vela_refresh_token";
const REFRESH_STARTED_KEY = "vela_refresh_started_at";
const REFRESH_LOCK = "vela-auth-refresh";
const REFRESH_RETRY_DELAYS_MS = [1_000, 5_000, 15 * 60_000];
const REFRESH_REUSE_WINDOW_MS = 25_000;

type StoredTokens = { accessToken: string | null; refreshToken: string | null };
type RefreshAttempt = { promise: Promise<void>; waiters: Set<AbortSignal | null | undefined> };
type AuthSession = {
  tokens: StoredTokens;
  refreshInFlight?: RefreshAttempt;
  refreshFailure?: { error: ApiError; failures: number; retryAt: number };
  rejection?: ApiError;
};
let activeSession: AuthSession | null = null;

export function getStoredTokens(): StoredTokens {
  return {
    accessToken: localStorage.getItem(ACCESS_KEY),
    refreshToken: localStorage.getItem(REFRESH_KEY),
  };
}

function writeStoredTokens(accessToken: string, refreshToken: string): void {
  localStorage.setItem(ACCESS_KEY, accessToken);
  localStorage.setItem(REFRESH_KEY, refreshToken);
  localStorage.removeItem(REFRESH_STARTED_KEY);
}

export function setStoredTokens(accessToken: string, refreshToken: string): void {
  writeStoredTokens(accessToken, refreshToken);
  activeSession = null;
}

export function clearStoredTokens(): void {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(REFRESH_STARTED_KEY);
  activeSession = null;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string, readonly pendingVoiceQuoteId?: string) {
    super(message);
    this.status = status;
  }
}

let onUnauthorizedCallback: (() => void) | null = null;

export function registerUnauthorizedHandler(fn: () => void): void {
  onUnauthorizedCallback = fn;
}

function getAuthSession(): AuthSession {
  const tokens = getStoredTokens();
  if (!activeSession || activeSession.tokens.accessToken !== tokens.accessToken ||
      activeSession.tokens.refreshToken !== tokens.refreshToken) {
    activeSession = { tokens };
  }
  return activeSession;
}

function expiredSession(): ApiError {
  return new ApiError(401, "Session expired. Please sign in again.");
}

function rejectSession(session: AuthSession): never {
  requireActiveRequest(session);
  const error = expiredSession();
  session.rejection = error;
  onUnauthorizedCallback?.();
  throw error;
}

function deferRefresh(session: AuthSession, response?: Response): never {
  const status = response && (response.status === 429 || response.status >= 500)
    ? response.status
    : 503;
  const error = new ApiError(status, "Unable to refresh your session right now. Please try again.");
  const failures = Math.min((session.refreshFailure?.failures ?? 0) + 1, REFRESH_RETRY_DELAYS_MS.length);
  const now = Date.now();
  const retryAfter = response?.headers.get("Retry-After");
  let retryAt = now + REFRESH_RETRY_DELAYS_MS[failures - 1];
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const serverRetryAt = Number.isFinite(seconds) ? now + seconds * 1_000 : Date.parse(retryAfter);
    if (Number.isFinite(serverRetryAt)) retryAt = Math.max(retryAt, serverRetryAt);
  }
  const started = localStorage.getItem(REFRESH_STARTED_KEY);
  if (started !== null) retryAt = Math.min(retryAt, Number(started) + REFRESH_REUSE_WINDOW_MS);
  session.refreshFailure = { error, failures, retryAt };
  throw error;
}

async function rotateSession(session: AuthSession): Promise<void> {
  requireActiveRequest(session);
  const { refreshToken } = session.tokens;
  if (!refreshToken) rejectSession(session);

  const started = localStorage.getItem(REFRESH_STARTED_KEY);
  const now = Date.now();
  if (started !== null) {
    const startedAt = Number(started);
    if (!Number.isFinite(startedAt) || now < startedAt || now - startedAt >= REFRESH_REUSE_WINDOW_MS) {
      rejectSession(session);
    }
  } else {
    localStorage.setItem(REFRESH_STARTED_KEY, String(now));
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken }),
      signal: controller.signal,
    }).catch(() => null);
    requireActiveRequest(session);
    if (!response) deferRefresh(session);

    if (response.status === 401) rejectSession(session);
    if (!response.ok) {
      if (response.status === 400 || response.status === 403) {
        const payload = await response.json().catch(() => null) as { error?: unknown } | null;
        requireActiveRequest(session);
        if (payload?.error === "Invalid or expired refresh token") rejectSession(session);
      }
      if (started === null && response.status === 429) localStorage.removeItem(REFRESH_STARTED_KEY);
      deferRefresh(session, response);
    }

    const payload = await response.json().catch(() => null) as Partial<StoredTokens> | null;
    requireActiveRequest(session);
    if (typeof payload?.accessToken !== "string" || !payload.accessToken ||
        typeof payload.refreshToken !== "string" || !payload.refreshToken) {
      deferRefresh(session);
    }
    writeStoredTokens(payload.accessToken, payload.refreshToken);
    session.tokens = { accessToken: payload.accessToken, refreshToken: payload.refreshToken };
    session.refreshFailure = undefined;
  } finally {
    clearTimeout(timeout);
  }
}

function refreshAccessToken(session: AuthSession, signal?: AbortSignal | null): Promise<void> {
  if (session.refreshInFlight) {
    session.refreshInFlight.waiters.add(signal);
    return session.refreshInFlight.promise;
  }
  const waiters = new Set([signal]);
  const rotate = async () => {
    if ([...waiters].every(waiter => waiter?.aborted)) {
      throw new DOMException("Request cancelled.", "AbortError");
    }
    await rotateSession(session);
  };
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  const promise = Promise.resolve(locks ? locks.request(REFRESH_LOCK, rotate) : rotate())
    .finally(() => { session.refreshInFlight = undefined; });
  session.refreshInFlight = { promise, waiters };
  return promise;
}

function requireActiveRequest(session: AuthSession | null, signal?: AbortSignal | null): void {
  if (signal?.aborted || (session && getAuthSession() !== session)) {
    throw new DOMException("Request cancelled.", "AbortError");
  }
  if (session?.rejection) throw session.rejection;
}

function waitForRefresh(refresh: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new DOMException("Request cancelled.", "AbortError"));
    if (signal.aborted) {
      cancel();
    } else {
      signal.addEventListener("abort", cancel, { once: true });
    }
    void refresh.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", cancel);
    });
  });
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { skipAuth?: boolean } = {},
): Promise<T> {
  const { skipAuth, headers: rawHeaders, ...rest } = options;
  const headers = new Headers(rawHeaders ?? {});
  const isFormData = typeof FormData !== "undefined" && rest.body instanceof FormData;
  if (!isFormData && !headers.has("Content-Type") && rest.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }

  const session = skipAuth ? null : getAuthSession();
  const tokens = session?.tokens;
  const canRefresh = session && !path.startsWith("/auth/");
  requireActiveRequest(session, rest.signal);
  if (tokens?.accessToken) headers.set("Authorization", `Bearer ${tokens.accessToken}`);
  if (canRefresh && !tokens?.refreshToken && !headers.has("Authorization")) throw expiredSession();

  try {
    let res = await fetch(`${API_BASE}${path}`, { ...rest, headers });
    requireActiveRequest(session, rest.signal);
    if (res.status === 401 && canRefresh) {
      if (session.tokens === tokens) {
        const failure = session.refreshFailure;
        if (failure && Date.now() < failure.retryAt) throw failure.error;
        const refresh = refreshAccessToken(session, rest.signal);
        await (rest.signal ? waitForRefresh(refresh, rest.signal) : refresh);
        requireActiveRequest(session, rest.signal);
      }
      const retryTokens = session.tokens;
      const retryHeaders = new Headers(headers);
      retryHeaders.set("Authorization", `Bearer ${retryTokens.accessToken}`);
      res = await fetch(`${API_BASE}${path}`, { ...rest, headers: retryHeaders });
      requireActiveRequest(session, rest.signal);
      if (res.status === 401) {
        if (session.tokens === retryTokens) rejectSession(session);
        throw new ApiError(503, "Your session refreshed again. Please retry the request.");
      }
    }

    const body = await res.text();
    requireActiveRequest(session, rest.signal);
    let json: Record<string, unknown> = {};
    if (body) {
      try {
        json = JSON.parse(body) as Record<string, unknown>;
      } catch {
        // non-json response
      }
    }
    if (!res.ok) {
      const msg = typeof json?.error === "string" ? json.error : `Request failed (${res.status})`;
      const pendingId = path === "/voice/upload" && res.status === 503 && json?.code === "VOICE_UPLOAD_PENDING" &&
        typeof json.quoteId === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(json.quoteId)
        ? json.quoteId : undefined;
      throw new ApiError(res.status, msg, pendingId);
    }
    return json as T;
  } catch (error) {
    if (error !== session?.rejection) requireActiveRequest(session, rest.signal);
    throw error;
  }
}

export function mapServerQuoteToLocal(
  raw: Record<string, unknown>,
  existingLocal?: Quote,
): Quote {
  const serverId = String(raw.id);
  const rawLines = Array.isArray(raw.lineItems) ? raw.lineItems : null;
  const lineItems: QuoteLineItem[] = rawLines
    ? rawLines.map((l: Record<string, unknown>) => {
        const cid =
          (typeof l.clientId === "string" && l.clientId) ||
          (typeof l.id === "string" && l.id) ||
          crypto.randomUUID();
        return {
          id: typeof l.id === "string" ? l.id : cid,
          clientId: cid,
          name: String(l.name ?? ""),
          quantity: Number(l.quantity ?? 1),
          unitPriceCents:
            typeof l.unitPriceCents === "number" && l.unitPriceCents > 0 ? l.unitPriceCents : null,
          unit: typeof l.unit === "string" ? l.unit : null,
          confidence: typeof l.confidence === "number" ? l.confidence : null,
          catalogItemId: typeof l.catalogItemId === "string" ? l.catalogItemId : null,
          privateNote: typeof l.privateNote === "string" ? l.privateNote : null,
          priceSource: (typeof l.priceSource === "string" ? l.priceSource : null) as QuoteLineItem["priceSource"],
          quantitySource: (typeof l.quantitySource === "string"
            ? l.quantitySource
            : null) as QuoteLineItem["quantitySource"],
          optionGroupId: typeof l.optionGroupId === "string" ? l.optionGroupId : null,
          optionRole: (typeof l.optionRole === "string" ? l.optionRole : null) as QuoteLineItem["optionRole"],
          roomId: typeof l.roomId === "string" ? l.roomId : null,
        };
      })
    : (existingLocal?.lineItems ?? []);

  const rawPhotos = Array.isArray(raw.photos) ? raw.photos : null;
  const existingPhotoMap = new Map(
    (existingLocal?.photos ?? []).map((p) => [p.clientId, p]),
  );
  const photos: QuotePhoto[] = rawPhotos
    ? rawPhotos.map((p: Record<string, unknown>) => {
        const clientId = String(p.clientId ?? p.id);
        const localMatch = existingPhotoMap.get(clientId);
        return {
          id: String(p.id),
          clientId,
          mime: String(p.mime ?? "image/jpeg"),
          roomId: typeof p.roomId === "string" ? p.roomId : null,
          lineClientId: typeof p.lineClientId === "string" ? p.lineClientId : null,
          uploaded: true,
          localDataUrl: localMatch?.localDataUrl ?? null,
        };
      })
    : (existingLocal?.photos ?? []);

  const rawRooms = Array.isArray(raw.rooms) ? raw.rooms : null;
  const rooms = rawRooms
    ? rawRooms.map((r: Record<string, unknown>) => ({
        id: String(r.id),
        name: String(r.name ?? ""),
        privateNote: typeof r.privateNote === "string" ? r.privateNote : null,
      }))
    : (existingLocal?.rooms ?? []);

  const becameFrozen = isFrozenStatus(raw.status as Quote["status"]) &&
    existingLocal && !isFrozenStatus(existingLocal.status);
  const customerQuote = raw.customerQuote === undefined
    ? becameFrozen ? null : existingLocal?.customerQuote
    : raw.customerQuote as CustomerQuotePayload | null;
  const sameLink = !becameFrozen &&
    (raw.customerQuote === undefined || sameCustomerQuote(existingLocal?.customerQuote, customerQuote));
  return {
    localId: existingLocal?.localId ?? serverId,
    serverId,
    clientKey: existingLocal?.clientKey ?? serverId,
    status: String(raw.status ?? "draft_local") as Quote["status"],
    customerName: typeof raw.customerName === "string" ? raw.customerName : null,
    jobTitle: typeof raw.jobTitle === "string" ? raw.jobTitle : null,
    customerPhone: typeof raw.customerPhone === "string" ? raw.customerPhone : null,
    totalCents: Number(raw.totalCents ?? 0),
    createdAt: String(raw.createdAt ?? new Date().toISOString()),
    updatedAt: String(raw.updatedAt ?? new Date().toISOString()),
    serverRevision: String(raw.updatedAt ?? ""),
    sentAt: typeof raw.sentAt === "string" ? raw.sentAt : null,
    voiceJobId: typeof raw.voiceJobId === "string" ? raw.voiceJobId : null,
    isArchived: Boolean(raw.isArchived),
    privateNote: typeof raw.privateNote === "string" ? raw.privateNote : null,
    clientSentence: typeof raw.clientSentence === "string" ? raw.clientSentence : null,
    exclusions: typeof raw.exclusions === "string" ? raw.exclusions : null,
    rooms,
    lineItems,
    photos,
    failureStage: (typeof raw.failureStage === "string"
      ? raw.failureStage
      : null) as Quote["failureStage"],
    // Preserve device-local columns
    customerQuote,
    approvalUrl: sameLink ? existingLocal?.approvalUrl ?? null : null,
    followedUpAt: existingLocal?.followedUpAt ?? null,
    followUpDismissed: existingLocal?.followUpDismissed ?? false,
    needsReviewConflict: existingLocal?.needsReviewConflict ?? false,
    localDirty: false,
  };
}

export const api = {
  async login(payload: { email?: string; phone?: string; password: string }) {
    return apiFetch<{
      contractor: ContractorProfile;
      accessToken: string;
      refreshToken: string;
    }>("/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
      skipAuth: true,
    });
  },

  async register(payload: {
    email?: string;
    phone?: string;
    password: string;
    displayName?: string;
  }) {
    return apiFetch<{
      contractor: ContractorProfile;
      accessToken: string;
      refreshToken: string;
    }>("/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
      skipAuth: true,
    });
  },

  async logout(refreshToken: string | null) {
    if (!refreshToken) return;
    try {
      await apiFetch("/auth/logout", {
        method: "POST",
        body: JSON.stringify({ refreshToken }),
      });
    } catch {
      // Clear local session regardless
    }
  },

  async saveProfile(payload: {
    trade: string;
    hourlyRateCents: number;
    markupPercent?: number | null;
    countryCode?: CountryCode;
    currencyCode?: CurrencyCode;
    unitSystem?: UnitSystem;
    vatPercent?: number;
  }) {
    return apiFetch<{ contractor: ContractorProfile }>("/onboarding/profile", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async seedCatalog(trade: string) {
    return apiFetch<{ items: CatalogItem[] }>("/onboarding/seed", {
      method: "POST",
      body: JSON.stringify({ trade }),
    });
  },

  async listQuotes(archived = false) {
    return apiFetch<{ quotes: Array<Record<string, unknown>> }>(
      archived ? "/quotes?archived=true" : "/quotes",
    );
  },

  async getQuote(serverId: string, signal?: AbortSignal) {
    const res = await apiFetch<{
      quote: Record<string, unknown>;
      lineItems?: Array<Record<string, unknown>>;
    }>(`/quotes/${serverId}`, { signal });
    const mergedQuote =
      Array.isArray(res.lineItems) && !Array.isArray(res.quote.lineItems)
        ? { ...res.quote, lineItems: res.lineItems }
        : res.quote;
    return { ...res, quote: mergedQuote };
  },

  async createQuote(body: Record<string, unknown>) {
    return apiFetch<{ quote: Record<string, unknown> }>("/quotes", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  async updateQuote(serverId: string, body: Record<string, unknown>) {
    return apiFetch<{ quote: Record<string, unknown> }>(`/quotes/${serverId}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
  },

  async archiveQuote(serverId: string, archived: boolean) {
    return apiFetch<{ quote: Record<string, unknown> }>(`/quotes/${serverId}/archive`, {
      method: "PATCH",
      body: JSON.stringify({ archived }),
    });
  },

  async deleteQuote(serverId: string) {
    return apiFetch<{ deleted: boolean }>(`/quotes/${serverId}`, {
      method: "DELETE",
    });
  },

  async sendQuote(serverId: string, body: {
    linkOnly: true; customerPhone: string | null; reviewed: CustomerQuotePayload; knownToken?: string;
  }) {
    return apiFetch<{
      quoteId: string;
      status: string;
      sentAt: string | null;
      expiresAt: string;
      approvalUrl?: string;
      customerQuote?: CustomerQuotePayload;
    }>(`/quotes/${serverId}/send`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  async uploadPhoto(
    serverId: string,
    file: Blob,
    meta: { clientId: string; roomId?: string | null; lineClientId?: string | null },
  ) {
    const form = new FormData();
    form.append("photo", file, `${meta.clientId}.jpg`);
    form.append("clientId", meta.clientId);
    if (meta.roomId) form.append("roomId", meta.roomId);
    if (meta.lineClientId) form.append("lineClientId", meta.lineClientId);
    return apiFetch<{ photo: Record<string, unknown> }>(`/quotes/${serverId}/photos`, {
      method: "POST",
      body: form,
    });
  },

  async uploadVoice(
    blob: Blob,
    mime: string,
    meta: { quoteServerId?: string | null; clientKey?: string; previousJobId?: string | null },
    signal?: AbortSignal,
  ) {
    const ext = mime.includes("webm")
      ? "webm"
      : mime.includes("mp4")
        ? "mp4"
        : mime.includes("ogg")
          ? "ogg"
          : "m4a";
    const form = new FormData();
    form.append("audio", blob, `recording.${ext}`);
    if (meta.quoteServerId) form.append("quoteServerId", meta.quoteServerId);
    if (meta.clientKey) form.append("clientKey", meta.clientKey);
    form.append("previousJobId", meta.previousJobId ?? "");
    return apiFetch<{ jobId: string; quoteId: string }>("/voice/upload", {
      method: "POST",
      body: form,
      signal,
    });
  },

  async getVoiceStatus(jobId: string, signal?: AbortSignal) {
    return apiFetch<{
      status: "processing" | "complete" | "failed";
      draftId?: string;
      error?: string;
      failureStage?: "asr" | "mapping" | "timeout";
    }>(`/voice/status/${jobId}`, { signal });
  },

  async getVoiceDraft(quoteId: string, signal?: AbortSignal) {
    return apiFetch<{
      quoteId: string;
      totalCents: number;
      clientSentence: string | null;
      exclusions: string | null;
      rooms: Array<{ id: string; name: string; privateNote: string | null }>;
      lineItems: Array<Record<string, unknown>>;
    }>(`/voice/draft/${quoteId}`, { signal });
  },

  async listCatalog() {
    return apiFetch<{ items: Array<Record<string, unknown>> }>("/catalog");
  },

  async createCatalogItem(body: {
    name: string;
    unit: string;
    unitPriceCents: number;
    tradeCategory?: string;
    clientKey?: string;
  }) {
    return apiFetch<{ item: Record<string, unknown> }>("/catalog", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  async updateCatalogItem(
    id: string,
    body: { name?: string; unit?: string; unitPriceCents?: number; tradeCategory?: string },
  ) {
    return apiFetch<{ item: Record<string, unknown> }>(`/catalog/${id}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
  },

  async archiveCatalogItem(id: string, isArchived: boolean) {
    return apiFetch<{ item: Record<string, unknown> }>(`/catalog/${id}/archive`, {
      method: "PATCH",
      body: JSON.stringify({ isArchived }),
    });
  },

  async listRateCard(params?: { q?: string; unit?: string }) {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.unit) qs.set("unit", params.unit);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return apiFetch<{ entries: RateCardEntry[]; total: number }>(`/rate-card${suffix}`);
  },

  async upsertRateCard(body: {
    name: string;
    unit: string;
    unitPriceCents: number;
    trade?: string | null;
  }) {
    return apiFetch<{ entry: RateCardEntry }>("/rate-card", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  async deleteRateCard(id: string) {
    return apiFetch<{ deleted: boolean }>(`/rate-card/${id}`, { method: "DELETE" });
  },

  async importOldQuotes(text: string) {
    return apiFetch<{ imported: number; skipped?: string[]; entries?: RateCardEntry[] }>(
      "/rate-card/import",
      {
        method: "POST",
        body: JSON.stringify({ text }),
      },
    );
  },

  async sendFeedback(message: string, screen?: string) {
    return apiFetch<{ ok: boolean }>("/feedback", {
      method: "POST",
      body: JSON.stringify({ message, screen }),
    });
  },
};
