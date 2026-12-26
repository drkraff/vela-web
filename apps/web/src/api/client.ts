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

export function getStoredTokens(): { accessToken: string | null; refreshToken: string | null } {
  return {
    accessToken: localStorage.getItem(ACCESS_KEY),
    refreshToken: localStorage.getItem(REFRESH_KEY),
  };
}

export function setStoredTokens(accessToken: string, refreshToken: string): void {
  localStorage.setItem(ACCESS_KEY, accessToken);
  localStorage.setItem(REFRESH_KEY, refreshToken);
}

export function clearStoredTokens(): void {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let refreshInFlight: Promise<string | null> | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

export function registerUnauthorizedHandler(fn: () => void): void {
  onUnauthorizedCallback = fn;
}

async function refreshAccessToken(): Promise<string | null> {
  const { refreshToken } = getStoredTokens();
  if (!refreshToken) return null;

  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const res = await fetch(`${API_BASE}/auth/refresh`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refreshToken }),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { accessToken?: string; refreshToken?: string };
        if (data.accessToken && data.refreshToken) {
          setStoredTokens(data.accessToken, data.refreshToken);
          return data.accessToken;
        }
        return null;
      } catch {
        return null;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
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

  const { accessToken } = getStoredTokens();
  if (!skipAuth && accessToken) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }

  let res = await fetch(`${API_BASE}${path}`, { ...rest, headers });

  // Never treat /auth/* 401s as session expiry
  const isAuthPath = path.startsWith("/auth/");
  if (res.status === 401 && !skipAuth && !isAuthPath) {
    const newAccess = await refreshAccessToken();
    if (newAccess) {
      headers.set("Authorization", `Bearer ${newAccess}`);
      res = await fetch(`${API_BASE}${path}`, { ...rest, headers });
    } else {
      onUnauthorizedCallback?.();
      throw new ApiError(401, "Session expired. Please sign in again.");
    }
  }

  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // non-json response
    }
  }

  if (!res.ok) {
    const msg = typeof json.error === "string" ? json.error : `Request failed (${res.status})`;
    throw new ApiError(res.status, msg);
  }

  return json as T;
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

  async getQuote(serverId: string) {
    const res = await apiFetch<{
      quote: Record<string, unknown>;
      lineItems?: Array<Record<string, unknown>>;
    }>(`/quotes/${serverId}`);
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
    meta: { quoteServerId?: string | null; clientKey?: string },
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
    return apiFetch<{ jobId: string; quoteId: string }>("/voice/upload", {
      method: "POST",
      body: form,
    });
  },

  async getVoiceStatus(jobId: string) {
    return apiFetch<{
      status: "processing" | "complete" | "failed";
      draftId?: string;
      error?: string;
      failureStage?: "asr" | "mapping" | "timeout";
    }>(`/voice/status/${jobId}`);
  },

  async getVoiceDraft(quoteId: string) {
    return apiFetch<{
      quoteId: string;
      totalCents: number;
      clientSentence: string | null;
      exclusions: string | null;
      rooms: Array<{ id: string; name: string; privateNote: string | null }>;
      lineItems: Array<Record<string, unknown>>;
    }>(`/voice/draft/${quoteId}`);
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
