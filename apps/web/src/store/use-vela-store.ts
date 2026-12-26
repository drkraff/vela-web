import { create } from "zustand";
import {
  api,
  ApiError,
  clearStoredTokens,
  getStoredTokens,
  mapServerQuoteToLocal,
  registerUnauthorizedHandler,
  setStoredTokens,
} from "../api/client";
import { getStarterCatalogForTrade } from "../data/starter-catalog";
import { sameCustomerQuote } from "../domain/customer-version";
import { clearAllLocalData, velaDb } from "../db/vela-db";
import { buildDuplicateDraft, customerTotalError, isFrozenStatus, quoteShareError, quoteTotalCents, toCustomerQuotePayload } from "../domain/quote-logic";
import type {
  CatalogItem,
  ContractorProfile,
  Quote,
  QuoteLineItem,
  RateCardEntry,
  SyncQueueItem,
} from "../types/models";

const PROFILE_KEY = "contractor_profile";
const DEMO_KEY = "demo_mode";
const RETRY_DELAYS_MS = [5_000, 15_000, 60_000, 300_000, 900_000];

export function buildDemoSeedData(): {
  contractor: ContractorProfile;
  quotes: Quote[];
  catalog: CatalogItem[];
  rateCard: RateCardEntry[];
} {
  const now = Date.now();
  const iso = (offsetMs: number) => new Date(now - offsetMs).toISOString();
  const kitchenId = "room-kitchen";
  const bathId = "room-bathroom";

  const contractor: ContractorProfile = {
    id: "demo-contractor",
    email: "demo@vela.app",
    phone: "(555) 010-9900",
    displayName: "Vela Demo Plumbing",
    trade: "plumbing",
    hourlyRateCents: 9500,
    markupPercent: 25,
    countryCode: "US",
    currencyCode: "USD",
    unitSystem: "imperial",
    vatPercent: 0,
    onboardingCompleted: true,
  };

  const mariaLines: QuoteLineItem[] = [
    {
      id: "l-1",
      clientId: "l-1",
      name: "Kitchen faucet",
      quantity: 1,
      unitPriceCents: 18500,
      unit: "each",
      confidence: 0.96,
      catalogItemId: "cat-1",
      privateNote: null,
      priceSource: "catalog",
      quantitySource: "heard",
      optionGroupId: null,
      optionRole: null,
      roomId: kitchenId,
    },
    {
      id: "l-2",
      clientId: "l-2",
      name: "Garbage disposal swap",
      quantity: 1,
      unitPriceCents: 24000,
      unit: "each",
      confidence: 0.94,
      catalogItemId: "cat-2",
      privateNote: null,
      priceSource: "learned",
      quantitySource: "heard",
      optionGroupId: null,
      optionRole: null,
      roomId: kitchenId,
    },
    {
      id: "l-3",
      clientId: "l-3",
      name: "Shutoff valves",
      quantity: 2,
      unitPriceCents: null, // Unpriced demo item to showcase the missing-price flow!
      unit: "each",
      confidence: 0.91,
      catalogItemId: null,
      privateNote: null,
      priceSource: "unknown",
      quantitySource: "heard",
      optionGroupId: null,
      optionRole: null,
      roomId: kitchenId,
    },
    {
      id: "l-4",
      clientId: "l-4",
      name: "Toilet reset",
      quantity: 1,
      unitPriceCents: 12000,
      unit: "each",
      confidence: 0.74, // Triggers amber "Check qty" badge
      catalogItemId: "cat-3",
      privateNote: null,
      priceSource: "catalog",
      quantitySource: "defaulted",
      optionGroupId: null,
      optionRole: null,
      roomId: bathId,
    },
    {
      id: "l-5",
      clientId: "l-5",
      name: "Labor",
      quantity: 3,
      unitPriceCents: 9500,
      unit: "hour",
      confidence: 0.95,
      catalogItemId: null,
      privateNote: null,
      priceSource: "computed",
      quantitySource: "heard",
      optionGroupId: null,
      optionRole: null,
      roomId: bathId,
    },
  ];

  const quotes: Quote[] = [
    {
      localId: "demo-maria",
      serverId: null,
      clientKey: "demo-maria",
      status: "draft_local",
      customerName: "Maria Alvarez",
      jobTitle: "Kitchen + bath rough-in",
      customerPhone: "(555) 013-2044",
      totalCents: quoteTotalCents(mariaLines),
      createdAt: iso(1000 * 60 * 35),
      updatedAt: iso(1000 * 60 * 10),
      serverRevision: null,
      sentAt: null,
      voiceJobId: null,
      isArchived: false,
      privateNote: null,
      clientSentence: "Includes standard brass shutoff fittings and haul-away of old unit.",
      exclusions: "Drywall patching and painting not included.",
      rooms: [
        { id: kitchenId, name: "Kitchen", privateNote: null },
        { id: bathId, name: "Bathroom", privateNote: null },
      ],
      lineItems: mariaLines,
      photos: [],
    },
    {
      localId: "demo-tom",
      serverId: null,
      clientKey: "demo-tom",
      status: "sent",
      customerName: "Tom Becker",
      jobTitle: "Water heater swap",
      customerPhone: "(555) 019-4812",
      totalCents: 214000,
      createdAt: iso(1000 * 60 * 60 * 24 * 5),
      updatedAt: iso(1000 * 60 * 60 * 24 * 5),
      serverRevision: null,
      sentAt: iso(1000 * 60 * 60 * 24 * 5),
      voiceJobId: null,
      isArchived: false,
      privateNote: "50 gal Rheem atmospheric vent",
      clientSentence: "Includes expansion tank and haul-away of existing unit.",
      exclusions: null,
      rooms: [],
      lineItems: [
        {
          id: "t-1",
          clientId: "t-1",
          name: "50 gal gas water heater swap",
          quantity: 1,
          unitPriceCents: 185500,
          unit: "job",
          confidence: 0.96,
          catalogItemId: null,
          privateNote: null,
          priceSource: "spoken",
          quantitySource: "heard",
          optionGroupId: null,
          optionRole: null,
          roomId: null,
        },
        {
          id: "t-2",
          clientId: "t-2",
          name: "Labor",
          quantity: 3,
          unitPriceCents: 9500,
          unit: "hour",
          confidence: 0.98,
          catalogItemId: null,
          privateNote: null,
          priceSource: "computed",
          quantitySource: "heard",
          optionGroupId: null,
          optionRole: null,
          roomId: null,
        },
      ],
      photos: [],
      approvalUrl: `${window.location.origin}/q/demo-preview`,
    },
    {
      localId: "demo-priya",
      serverId: null,
      clientKey: "demo-priya",
      status: "approved",
      customerName: "Priya Shah",
      jobTitle: "Leaking hose bib",
      customerPhone: "(555) 014-8821",
      totalCents: 18500,
      createdAt: iso(1000 * 60 * 60 * 24 * 2),
      updatedAt: iso(1000 * 60 * 60 * 24 * 2),
      serverRevision: null,
      sentAt: iso(1000 * 60 * 60 * 24 * 2),
      voiceJobId: null,
      isArchived: false,
      privateNote: null,
      clientSentence: null,
      exclusions: null,
      rooms: [],
      lineItems: [
        {
          id: "p-1",
          clientId: "p-1",
          name: "Frost-free hose bib replacement",
          quantity: 1,
          unitPriceCents: 18500,
          unit: "each",
          confidence: 0.95,
          catalogItemId: null,
          privateNote: null,
          priceSource: "catalog",
          quantitySource: "heard",
          optionGroupId: null,
          optionRole: null,
          roomId: null,
        },
      ],
      photos: [],
    },
    {
      localId: "demo-okafor",
      serverId: null,
      clientKey: "demo-okafor",
      status: "sent",
      customerName: "D. Okafor",
      jobTitle: "Garbage disposal",
      customerPhone: "(555) 017-3390",
      totalCents: 24000,
      createdAt: iso(1000 * 60 * 60 * 24 * 4),
      updatedAt: iso(1000 * 60 * 60 * 24 * 4),
      serverRevision: null,
      sentAt: iso(1000 * 60 * 60 * 24 * 4),
      voiceJobId: null,
      isArchived: false,
      privateNote: null,
      clientSentence: null,
      exclusions: null,
      rooms: [],
      lineItems: [
        {
          id: "o-1",
          clientId: "o-1",
          name: "Garbage disposal swap",
          quantity: 1,
          unitPriceCents: 24000,
          unit: "each",
          confidence: 0.94,
          catalogItemId: "cat-2",
          privateNote: null,
          priceSource: "learned",
          quantitySource: "heard",
          optionGroupId: null,
          optionRole: null,
          roomId: null,
        },
      ],
      photos: [],
    },
  ];

  const catalog: CatalogItem[] = [
    {
      id: "cat-1",
      name: "Kitchen faucet",
      unit: "each",
      unitPriceCents: 18500,
      category: "plumbing",
      isArchived: false,
      updatedAt: iso(1000 * 60 * 60 * 24),
    },
    {
      id: "cat-2",
      name: "Garbage disposal swap",
      unit: "each",
      unitPriceCents: 24000,
      category: "plumbing",
      isArchived: false,
      updatedAt: iso(1000 * 60 * 60 * 24),
    },
    {
      id: "cat-3",
      name: "Toilet reset",
      unit: "each",
      unitPriceCents: 12000,
      category: "plumbing",
      isArchived: false,
      updatedAt: iso(1000 * 60 * 60 * 24),
    },
    {
      id: "cat-4",
      name: "Shutoff valve (quarter-turn)",
      unit: "each",
      unitPriceCents: 3200,
      category: "plumbing",
      isArchived: false,
      updatedAt: iso(1000 * 60 * 60 * 24),
    },
  ];

  const rateCard: RateCardEntry[] = [
    {
      id: "rc-1",
      name: "Garbage disposal swap",
      unit: "each",
      unitPriceCents: 24000,
      trade: "plumbing",
      useCount: 6,
      source: "learned",
      updatedAt: iso(1000 * 60 * 60 * 12),
    },
    {
      id: "rc-2",
      name: "Shutoff valves",
      unit: "each",
      unitPriceCents: 3200,
      trade: "plumbing",
      useCount: 9,
      source: "imported",
      updatedAt: iso(1000 * 60 * 60 * 48),
    },
  ];

  for (const quote of quotes) {
    if (isFrozenStatus(quote.status)) {
      quote.customerQuote = toCustomerQuotePayload({ ...quote, status: "draft_local" }, contractor);
    }
  }
  return { contractor, quotes, catalog, rateCard };
}

interface VelaState {
  booted: boolean;
  authenticated: boolean;
  demoMode: boolean;
  isOnline: boolean;
  syncing: boolean;
  contractor: ContractorProfile | null;
  quotes: Quote[];
  catalog: CatalogItem[];
  rateCard: RateCardEntry[];
  syncQueue: SyncQueueItem[];
  toast: string | null;

  boot: () => Promise<void>;
  setToast: (msg: string | null) => void;
  login: (identifier: string, password: string) => Promise<void>;
  register: (identifier: string, password: string, displayName?: string) => Promise<void>;
  enterDemoMode: () => Promise<void>;
  logout: () => Promise<void>;
  saveContractorProfile: (patch: {
    trade: string;
    hourlyRateCents: number;
    markupPercent?: number | null;
    countryCode?: "US" | "IL";
    currencyCode?: "USD" | "ILS";
    unitSystem?: "imperial" | "metric";
    vatPercent?: number;
    displayName?: string | null;
  }) => Promise<void>;
  seedCatalog: (trade: string) => Promise<void>;

  hydrateFromServer: () => Promise<void>;
  processSyncQueue: (scope?: "voice") => Promise<void>;
  retrySyncItem: (id: number) => Promise<void>;

  createManualQuote: () => Promise<Quote>;
  saveQuoteDraft: (quote: Quote, learnPrices?: QuoteLineItem[]) => Promise<void>;
  saveQuotePhone: (localId: string, phone: string | null) => Promise<void>;
  archiveQuote: (localId: string, archived: boolean) => Promise<void>;
  deleteArchivedQuote: (localId: string) => Promise<void>;
  hardDeleteEmptyDraft: (localId: string) => Promise<void>;
  duplicateQuote: (localId: string) => Promise<Quote | null>;
  snoozeFollowUp: (localId: string) => Promise<void>;
  dismissFollowUp: (localId: string) => Promise<void>;
  mintApprovalLinkAndSend: (
    localId: string,
    opts: { reviewed?: Quote },
  ) => Promise<{ approvalUrl: string; quote: Quote }>;
  markQuoteSent: (localId: string, reviewed?: Quote) => Promise<void>;

  saveVoiceRecordingAndQueue: (
    blob: Blob,
    mime: string,
    durationSec: number,
  ) => Promise<Quote>;
  retryVoiceUpload: (quoteLocalId: string) => Promise<void>;
  pollVoiceJob: (quoteLocalId: string, signal?: AbortSignal) => Promise<"processing" | "complete" | "failed" | "retry" | "inactive">;
  attachLocalPhoto: (
    quoteLocalId: string,
    file: File,
    scope: { roomId?: string | null; lineClientId?: string | null },
  ) => Promise<void>;
  removeQuotePhoto: (quoteLocalId: string, photoClientId: string) => Promise<void>;

  upsertCatalogItem: (item: {
    id?: string;
    name: string;
    unit: string;
    unitPriceCents: number;
    category: string;
  }) => Promise<void>;
  archiveCatalogItem: (id: string, archived: boolean) => Promise<void>;
  upsertRateCardItem: (name: string, unit: string, unitPriceCents: number) => Promise<void>;
  deleteRateCardItem: (id: string) => Promise<void>;
  importOldQuotesText: (text: string) => Promise<{ imported: number; skipped: string[] }>;
}

let syncSingleFlight: Promise<void> | null = null;
let syncingVoiceOnly = false;
let networkListenersBound = false;

function invalidRecording(error: unknown) {
  return error instanceof ApiError && [400, 413, 415, 422].includes(error.status);
}

function shareKey(quote: Quote) {
  return JSON.stringify([quote.localId, toCustomerQuotePayload({ ...quote, status: "draft_local" }, null)]);
}

const reviewAgain = "Quote changed. Review it again before sharing.";

async function currentShareDraft(localId: string, reviewed?: Quote): Promise<Quote> {
  const latest = await velaDb.quotes.get(localId);
  if (!latest) throw new Error("Quote not found");
  const error = quoteShareError(latest.lineItems);
  if (error) throw new Error(error);
  if (isFrozenStatus(latest.status) || latest.status === "ai_processing" ||
      (reviewed && shareKey(latest) !== shareKey(reviewed))) {
    throw new Error("Quote changed. Review it again before sharing.");
  }
  return latest;
}

export function preparedFor(quote: Quote, reviewed: Quote, profile: ContractorProfile | null) {
  return quote.localId === reviewed.localId && Boolean(reviewed.approvalUrl) &&
    quote.approvalUrl === reviewed.approvalUrl &&
    sameCustomerQuote(quote.customerQuote, reviewed.customerQuote) &&
    sameCustomerQuote(toCustomerQuotePayload(quote, profile), reviewed.customerQuote);
}

export async function checkPreparedShare(reviewed: Quote) {
  const draft = await currentShareDraft(reviewed.localId, reviewed);
  if (!preparedFor(draft, reviewed, useVelaStore.getState().contractor)) throw new Error(reviewAgain);
  return draft;
}

function toPutBody(quote: Quote) {
  if (quote.status === "sent") {
    const error = quoteShareError(quote.lineItems);
    if (error) throw new Error(error);
    return { status: "sent", reviewed: quote.customerQuote ?? undefined };
  }
  return {
    status: "draft_local",
    customerPhone: quote.customerPhone,
    customerName: quote.customerName,
    jobTitle: quote.jobTitle,
    privateNote: quote.privateNote,
    clientSentence: quote.clientSentence,
    exclusions: quote.exclusions,
    rooms: quote.rooms,
    totalCents: quoteTotalCents(quote.lineItems),
    lineItems: quote.lineItems.map((l) => ({
      name: l.name,
      quantity: l.quantity,
      unitPriceCents: l.unitPriceCents ?? 0,
      unit: l.unit,
      confidence: l.confidence,
      catalogItemId: l.catalogItemId,
      privateNote: l.privateNote,
      priceSource: l.priceSource ?? undefined,
      quantitySource: l.quantitySource ?? undefined,
      optionGroupId: l.optionGroupId,
      optionRole: l.optionRole,
      roomId: l.roomId,
      clientId: l.clientId,
    })),
  };
}

export const useVelaStore = create<VelaState>((set, get) => {
  let voiceSession = new AbortController();
  let snapshot = 0;

  function currentVoiceSession() {
    const session = voiceSession;
    const owner = get().contractor?.id;
    return () => !session.signal.aborted && get().authenticated && !get().demoMode &&
      Boolean(owner) && owner === get().contractor?.id;
  }

  async function voiceOwnerMatches() {
    const profile = await velaDb.kv.get(PROFILE_KEY);
    return !!profile && JSON.parse(profile.value)?.id === get().contractor?.id;
  }

  async function reloadFromDb(voice?: () => boolean) {
    const version = ++snapshot;
    async function read() {
      if (voice && !await voiceOwnerMatches()) return;
      const [quotes, catalog, rateCard, syncQueue] = await Promise.all([
        velaDb.quotes.orderBy("createdAt").reverse().toArray(),
        velaDb.catalog.toArray(),
        velaDb.rateCard.toArray(),
        velaDb.syncQueue.toArray(),
      ]);
      return { quotes, catalog, rateCard, syncQueue };
    }
    const data = voice ? await velaDb.transaction("r", velaDb.tables, read) : await read();
    if (data && version === snapshot && (!voice || voice())) set(data);
  }

  async function persistProfile(profile: ContractorProfile | null) {
    if (profile) {
      await velaDb.kv.put({ key: PROFILE_KEY, value: JSON.stringify(profile) });
    } else {
      await velaDb.kv.delete(PROFILE_KEY);
    }
    set({ contractor: profile });
  }

  async function enqueueSync(
    entityType: SyncQueueItem["entityType"],
    entityLocalId: string,
    payload: unknown,
  ) {
    if (get().demoMode) return;
    // Coalesce pending updates for the same entity
    if (entityType === "quote_update" || entityType === "profile_update") {
      const existing = await velaDb.syncQueue
        .where({ entityLocalId })
        .filter((i) => i.entityType === entityType && i.status === "pending")
        .first();
      if (existing?.id != null) {
        await velaDb.syncQueue.update(existing.id, {
          payloadJson: JSON.stringify(payload),
          nextRetryAt: Date.now(),
        });
        await reloadFromDb();
        return;
      }
    }
    await addSyncItem(entityType, entityLocalId, payload);
    await reloadFromDb();
  }

  function addSyncItem(entityType: SyncQueueItem["entityType"], entityLocalId: string, payload: unknown) {
    return velaDb.syncQueue.add({
      entityType,
      entityLocalId,
      payloadJson: JSON.stringify(payload),
      status: "pending",
      attempts: 0,
      nextRetryAt: Date.now(),
      lastError: null,
      createdAt: Date.now(),
    });
  }

  return {
    booted: false,
    authenticated: false,
    demoMode: false,
    isOnline: typeof navigator !== "undefined" ? navigator.onLine : true,
    syncing: false,
    contractor: null,
    quotes: [],
    catalog: [],
    rateCard: [],
    syncQueue: [],
    toast: null,

    setToast: (msg) => set({ toast: msg }),

    boot: async () => {
      registerUnauthorizedHandler(() => {
        void get().logout();
      });

      if (typeof window !== "undefined" && !networkListenersBound) {
        networkListenersBound = true;
        window.addEventListener("online", () => {
          set({ isOnline: true });
          void get().processSyncQueue();
        });
        window.addEventListener("offline", () => {
          set({ isOnline: false });
        });
      }

      const [profileRow, demoRow] = await Promise.all([
        velaDb.kv.get(PROFILE_KEY),
        velaDb.kv.get(DEMO_KEY),
      ]);
      const { accessToken, refreshToken } = getStoredTokens();
      const demoMode = demoRow?.value === "1";
      const profile = profileRow
        ? (JSON.parse(profileRow.value) as ContractorProfile)
        : null;

      await reloadFromDb();

      const authenticated = Boolean(demoMode || (accessToken && refreshToken && profile));
      set({
        booted: true,
        authenticated,
        demoMode,
        contractor: profile,
      });

      if (authenticated && !demoMode && navigator.onLine) {
        void get().processSyncQueue().then(() => get().hydrateFromServer());
      }
    },

    login: async (identifier, password) => {
      const trimmed = identifier.trim();
      const isEmail = trimmed.includes("@");
      const res = await api.login(
        isEmail ? { email: trimmed, password } : { phone: trimmed, password },
      );
      await clearAllLocalData();
      setStoredTokens(res.accessToken, res.refreshToken);
      const profile: ContractorProfile = {
        ...res.contractor,
        currencyCode: res.contractor.currencyCode || "USD",
        unitSystem: res.contractor.unitSystem || "imperial",
        vatPercent: res.contractor.vatPercent ?? 0,
        onboardingCompleted: Boolean(res.contractor.trade),
      };
      await persistProfile(profile);
      set({ authenticated: true, demoMode: false });
      await get().hydrateFromServer();
    },

    register: async (identifier, password, displayName) => {
      const trimmed = identifier.trim();
      const isEmail = trimmed.includes("@");
      const res = await api.register({
        ...(isEmail ? { email: trimmed } : { phone: trimmed }),
        password,
        displayName: displayName?.trim() || undefined,
      });
      await clearAllLocalData();
      setStoredTokens(res.accessToken, res.refreshToken);
      const profile: ContractorProfile = {
        ...res.contractor,
        currencyCode: res.contractor.currencyCode || "USD",
        unitSystem: res.contractor.unitSystem || "imperial",
        vatPercent: res.contractor.vatPercent ?? 0,
        onboardingCompleted: false,
      };
      await persistProfile(profile);
      set({ authenticated: true, demoMode: false });
    },

    enterDemoMode: async () => {
      await clearAllLocalData();
      clearStoredTokens();
      const seed = buildDemoSeedData();
      await velaDb.kv.put({ key: DEMO_KEY, value: "1" });
      await persistProfile(seed.contractor);
      await velaDb.quotes.bulkPut(seed.quotes);
      await velaDb.catalog.bulkPut(seed.catalog);
      await velaDb.rateCard.bulkPut(seed.rateCard);
      await reloadFromDb();
      set({ authenticated: true, demoMode: true });
    },

    logout: async () => {
      voiceSession.abort();
      const { refreshToken } = getStoredTokens();
      if (!get().demoMode) {
        await api.logout(refreshToken);
      }
      clearStoredTokens();
      await clearAllLocalData();
      snapshot++;
      voiceSession = new AbortController();
      set({
        authenticated: false,
        demoMode: false,
        contractor: null,
        quotes: [],
        catalog: [],
        rateCard: [],
        syncQueue: [],
      });
    },

    saveContractorProfile: async (patch) => {
      const current = get().contractor;
      if (!current) return;
      const next: ContractorProfile = {
        ...current,
        ...patch,
        onboardingCompleted: true,
      };
      if (get().demoMode) {
        await persistProfile(next);
        return;
      }
      const body = {
        trade: patch.trade,
        hourlyRateCents: patch.hourlyRateCents,
        markupPercent: patch.markupPercent,
        countryCode: patch.countryCode ?? current.countryCode ?? "US",
        currencyCode: patch.currencyCode ?? current.currencyCode,
        unitSystem: patch.unitSystem ?? current.unitSystem,
        vatPercent: patch.vatPercent ?? current.vatPercent,
      };
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        await persistProfile(next);
        await enqueueSync("profile_update", current.id, body);
        return;
      }
      try {
        const res = await api.saveProfile(body);
        await persistProfile({ ...next, ...res.contractor, onboardingCompleted: true });
      } catch (err) {
        if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
          throw err;
        }
        await persistProfile(next);
        await enqueueSync("profile_update", current.id, body);
      }
    },

    seedCatalog: async (trade) => {
      if (get().demoMode) return;

      const seedOfflineFallback = async () => {
        const starter = getStarterCatalogForTrade(trade);
        if (starter.length === 0) return;

        const existing = await velaDb.catalog.toArray();
        const existingKeys = new Set(
          existing.map(
            (item) => `${item.name.trim().toLowerCase()}::${item.unit.trim().toLowerCase()}`,
          ),
        );

        const now = new Date().toISOString();
        const toAdd: CatalogItem[] = [];
        for (const item of starter) {
          const key = `${item.name.trim().toLowerCase()}::${item.unit.trim().toLowerCase()}`;
          if (existingKeys.has(key)) continue;
          existingKeys.add(key);
          const id = crypto.randomUUID();
          toAdd.push({
            id,
            serverId: null,
            clientKey: id,
            name: item.name,
            unit: item.unit,
            unitPriceCents: item.unitPriceCents,
            category: item.category,
            isArchived: false,
            updatedAt: now,
          });
        }

        if (toAdd.length === 0) return;
        await velaDb.catalog.bulkPut(toAdd);
        for (const item of toAdd) {
          await enqueueSync("catalog_upsert", item.id, {});
        }
        await reloadFromDb();
      };

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        await seedOfflineFallback();
        return;
      }

      try {
        const res = await api.seedCatalog(trade);
        if (Array.isArray(res.items)) {
          const mapped: CatalogItem[] = res.items.map((item) => ({
            id: item.id,
            serverId: item.id,
            name: item.name,
            unit: item.unit,
            unitPriceCents: item.unitPriceCents,
            category: (item as unknown as { tradeCategory?: string }).tradeCategory ?? trade,
            isArchived: Boolean(item.isArchived),
            updatedAt: item.updatedAt ?? new Date().toISOString(),
          }));
          await velaDb.catalog.bulkPut(mapped);
          await reloadFromDb();
        }
      } catch (err) {
        if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
          throw err;
        }
        await seedOfflineFallback();
      }
    },

    hydrateFromServer: async () => {
      if (get().demoMode || !navigator.onLine) return;
      try {
        const [activeRes, archivedRes, catRes, rateRes] = await Promise.all([
          api.listQuotes(false),
          api.listQuotes(true),
          api.listCatalog(),
          api.listRateCard(),
        ]);

        const existingQuotes = await velaDb.quotes.toArray();
        const byServerId = new Map(
          existingQuotes.filter((q) => q.serverId).map((q) => [q.serverId!, q]),
        );
        const pendingDeleteServerIds = new Set(
          (await velaDb.syncQueue.where("entityType").equals("quote_delete").toArray())
            .map((item) => {
              try {
                const parsed = JSON.parse(item.payloadJson) as { serverId?: unknown };
                return typeof parsed.serverId === "string" ? parsed.serverId : null;
              } catch {
                return null;
              }
            })
            .filter((id): id is string => id !== null),
        );

        const allServerQuotes = [...activeRes.quotes, ...archivedRes.quotes];
        for (const raw of allServerQuotes) {
          const sid = String(raw.id);
          if (pendingDeleteServerIds.has(sid)) {
            continue;
          }
          await velaDb.transaction("rw", velaDb.quotes, async () => {
            const local = await velaDb.quotes.get(byServerId.get(sid)?.localId ?? sid);
            const mapped = mapServerQuoteToLocal(raw, local);
            if (local?.localDirty && !isFrozenStatus(mapped.status)) {
              if (local.serverRevision && mapped.serverRevision && local.serverRevision !== mapped.serverRevision) {
                await velaDb.quotes.update(local.localId, { needsReviewConflict: true });
              }
              return;
            }
            if (local && isFrozenStatus(local.status) && !isFrozenStatus(mapped.status)) return;
            await velaDb.quotes.put(mapped);
          });
        }

        const catItems: CatalogItem[] = catRes.items.map((raw) => ({
          id: String(raw.id),
          serverId: String(raw.id),
          name: String(raw.name ?? ""),
          unit: String(raw.unit ?? "each"),
          unitPriceCents: Number(raw.unitPriceCents ?? 0),
          category: String(raw.tradeCategory ?? "general"),
          isArchived: Boolean(raw.isArchived),
          updatedAt: String(raw.updatedAt ?? new Date().toISOString()),
        }));
        await velaDb.catalog.clear();
        await velaDb.catalog.bulkPut(catItems);

        await velaDb.rateCard.clear();
        await velaDb.rateCard.bulkPut(rateRes.entries ?? []);
        await reloadFromDb();
      } catch {
        // Keep cached IndexedDB data visible when offline or backend cold-starting
      }
    },

    processSyncQueue: async (scope) => {
      if (get().demoMode || !navigator.onLine) return;
      const isCurrent = currentVoiceSession();
      if (syncingVoiceOnly && !scope) {
        await syncSingleFlight;
        if (!isCurrent()) return;
      }
      if (scope === "voice" && (!await voiceOwnerMatches() || !isCurrent())) return;
      if (syncSingleFlight) return syncSingleFlight;
      let resyncNeeded = false;
      syncingVoiceOnly = scope === "voice";
      syncSingleFlight = (async () => {
        set({ syncing: true });
        try {
          const now = Date.now();
          const pending = await velaDb.syncQueue
            .where("status")
            .equals("pending")
            .filter((item) => item.nextRetryAt <= now && (!scope || item.entityType === "voice_upload"))
            .sortBy("createdAt");

          for (const item of pending) {
            if (!item.id) continue;
            try {
              const payload = JSON.parse(item.payloadJson) as Record<string, unknown>;
              if (item.entityType === "profile_update") {
                const res = await api.saveProfile({
                  trade: String(payload.trade ?? ""),
                  hourlyRateCents: Number(payload.hourlyRateCents ?? 0),
                  markupPercent:
                    typeof payload.markupPercent === "number" ? payload.markupPercent : null,
                  countryCode: payload.countryCode as "US" | "IL" | undefined,
                  currencyCode: payload.currencyCode as "USD" | "ILS" | undefined,
                  unitSystem: payload.unitSystem as "imperial" | "metric" | undefined,
                  vatPercent:
                    typeof payload.vatPercent === "number" ? payload.vatPercent : undefined,
                });
                const current = get().contractor;
                if (current) {
                  await persistProfile({
                    ...current,
                    ...res.contractor,
                    onboardingCompleted: true,
                  });
                }
                await velaDb.syncQueue.delete(item.id);
              } else if (item.entityType === "quote_create") {
                const quote = await velaDb.quotes.get(item.entityLocalId);
                if (!quote) {
                  await velaDb.syncQueue.delete(item.id);
                  continue;
                }
                const res = await api.createQuote({
                  clientKey: quote.clientKey,
                  status: "draft_local",
                  customerName: quote.customerName,
                  jobTitle: quote.jobTitle,
                  customerPhone: quote.customerPhone,
                  privateNote: quote.privateNote,
                  clientSentence: quote.clientSentence,
                  exclusions: quote.exclusions,
                  totalCents: quote.totalCents,
                });
                await velaDb.quotes.update(item.entityLocalId, { serverId: String(res.quote.id) });
                await velaDb.syncQueue.delete(item.id);
              } else if (item.entityType === "quote_update") {
                let quote = await velaDb.quotes.get(item.entityLocalId);
                if (!quote) {
                  await velaDb.syncQueue.delete(item.id);
                  continue;
                }
                if (!quote.serverId) {
                  const created = await api.createQuote({
                    clientKey: quote.clientKey,
                    status: "draft_local",
                    customerName: quote.customerName,
                    jobTitle: quote.jobTitle,
                    customerPhone: quote.customerPhone,
                    totalCents: quote.totalCents,
                  });
                  await velaDb.quotes.update(item.entityLocalId, { serverId: String(created.quote.id) });
                  quote = await velaDb.quotes.get(item.entityLocalId);
                  if (!quote) continue;
                }
                const quoteSnapshot = quote;
                const updated = await api.updateQuote(quoteSnapshot.serverId!, toPutBody(quoteSnapshot));
                await velaDb.transaction("rw", [velaDb.quotes, velaDb.syncQueue], async () => {
                  const latest = await velaDb.quotes.get(item.entityLocalId);
                  if (latest && (latest.updatedAt !== quoteSnapshot.updatedAt ||
                      shareKey(latest) !== shareKey(quoteSnapshot))) {
                    await velaDb.quotes.update(item.entityLocalId, {
                      serverRevision: String(updated.quote.updatedAt ?? latest.serverRevision ?? ""),
                    });
                    resyncNeeded = true;
                    return;
                  }
                  if (latest) await velaDb.quotes.put(mapServerQuoteToLocal(updated.quote, latest));
                  await velaDb.syncQueue.delete(item.id!);
                });
              } else if (item.entityType === "quote_archive") {
                const quote = await velaDb.quotes.get(item.entityLocalId);
                if (quote?.serverId) {
                  await api.archiveQuote(quote.serverId, Boolean(payload.archived));
                }
                await velaDb.syncQueue.delete(item.id);
              } else if (item.entityType === "quote_delete") {
                const serverId = typeof payload.serverId === "string" ? payload.serverId : null;
                if (serverId) {
                  try {
                    await api.deleteQuote(serverId);
                  } catch (delErr) {
                    if (!(delErr instanceof ApiError && delErr.status === 404)) {
                      throw delErr;
                    }
                  }
                }
                await velaDb.syncQueue.delete(item.id);
              } else if (item.entityType === "voice_upload") {
                const quote = await velaDb.quotes.get(item.entityLocalId);
                const rec = await velaDb.recordings.get(item.entityLocalId);
                if (!await voiceOwnerMatches() || !isCurrent()) return;
                if (!quote || !rec || quote.status !== "ai_processing") {
                  await velaDb.syncQueue.delete(item.id);
                  continue;
                }
                let accepted: { quoteId: string; jobId: string } | undefined;
                if (quote.serverId && (payload.attempted || item.attempts > 0)) {
                  const { quote: remote } = await api.getQuote(quote.serverId, voiceSession.signal);
                  if (remote.id !== quote.serverId || isFrozenStatus(remote.status as Quote["status"])) {
                    throw new ApiError(409, "Quote changed. Review before retrying.");
                  }
                  if (typeof remote.voiceJobId === "string" &&
                      (remote.voiceJobId !== payload.previousJobId || remote.status !== "ai_failed")) {
                    accepted = { quoteId: quote.serverId, jobId: remote.voiceJobId };
                  } else if (remote.status !== "ai_failed") {
                    throw new Error("Waiting for the upload to finish.");
                  }
                }
                if (quote.serverId && !payload.attempted) {
                  await velaDb.syncQueue.update(item.id, {
                    payloadJson: JSON.stringify({ ...payload, attempted: true }),
                  });
                }
                if (!await voiceOwnerMatches() || !isCurrent()) return;
                if (!await velaDb.syncQueue.get(item.id)) continue;
                const uploaded = accepted ?? await api.uploadVoice(rec.blob, rec.mime, {
                  quoteServerId: quote.serverId,
                  clientKey: quote.clientKey,
                }, voiceSession.signal);
                await velaDb.transaction("rw", [velaDb.quotes, velaDb.syncQueue, velaDb.kv], async () => {
                  const latest = await velaDb.quotes.get(quote.localId);
                  if (!await voiceOwnerMatches() || !await velaDb.syncQueue.get(item.id!) || !isCurrent()) return;
                  if (latest?.status === "ai_processing" && latest.voiceJobId === quote.voiceJobId) {
                    await velaDb.quotes.update(quote.localId, {
                      serverId: uploaded.quoteId,
                      voiceJobId: uploaded.jobId,
                      updatedAt: new Date().toISOString(),
                    });
                  }
                  await velaDb.syncQueue.delete(item.id!);
                });
              } else if (item.entityType === "photo_upload") {
                const quote = await velaDb.quotes.get(item.entityLocalId);
                if (!quote?.serverId) {
                  // Wait for parent quote serverId
                  continue;
                }
                const photo = quote.photos.find((p) => p.clientId === payload.clientId);
                if (!photo || photo.uploaded || !photo.localDataUrl) {
                  await velaDb.syncQueue.delete(item.id);
                  continue;
                }
                const blob = await (await fetch(photo.localDataUrl)).blob();
                const res = await api.uploadPhoto(quote.serverId, blob, {
                  clientId: photo.clientId,
                  roomId: photo.roomId,
                  lineClientId: photo.lineClientId,
                });
                const nextPhotos = quote.photos.map((p) =>
                  p.clientId === photo.clientId
                    ? { ...p, id: String(res.photo.id), uploaded: true }
                    : p,
                );
                await velaDb.quotes.update(quote.localId, { photos: nextPhotos });
                await velaDb.syncQueue.delete(item.id);
              } else if (item.entityType === "catalog_upsert") {
                const cat = await velaDb.catalog.get(item.entityLocalId);
                if (!cat) {
                  await velaDb.syncQueue.delete(item.id);
                  continue;
                }
                if (cat.serverId) {
                  await api.updateCatalogItem(cat.serverId, {
                    name: cat.name,
                    unit: cat.unit,
                    unitPriceCents: cat.unitPriceCents,
                    tradeCategory: cat.category,
                  });
                } else {
                  const res = await api.createCatalogItem({
                    name: cat.name,
                    unit: cat.unit,
                    unitPriceCents: cat.unitPriceCents,
                    tradeCategory: cat.category,
                    clientKey: cat.clientKey ?? cat.id,
                  });
                  await velaDb.catalog.update(cat.id, { serverId: String(res.item.id) });
                }
                await velaDb.syncQueue.delete(item.id);
              } else if (item.entityType === "catalog_archive") {
                const cat = await velaDb.catalog.get(item.entityLocalId);
                if (cat?.serverId) {
                  await api.archiveCatalogItem(cat.serverId, Boolean(payload.isArchived));
                }
                await velaDb.syncQueue.delete(item.id);
              }
            } catch (err) {
              if (item.entityType === "voice_upload" && (!await voiceOwnerMatches() || !isCurrent())) return;
              if (item.entityType === "voice_upload" && invalidRecording(err)) {
                await velaDb.transaction("rw", [velaDb.quotes, velaDb.syncQueue, velaDb.kv], async () => {
                  if (!await voiceOwnerMatches() || !await velaDb.syncQueue.get(item.id!) || !isCurrent()) return;
                  const quote = await velaDb.quotes.get(item.entityLocalId);
                  if (quote?.status === "ai_processing") {
                    await velaDb.quotes.update(item.entityLocalId, { status: "ai_failed" });
                  }
                  await velaDb.syncQueue.delete(item.id!);
                });
                continue;
              }
              const message = err instanceof Error ? err.message : "Sync failed";
              const isFreezeConflict = err instanceof ApiError && err.status === 409;
              const nextAttempts = item.attempts + 1;
              if (isFreezeConflict || nextAttempts > RETRY_DELAYS_MS.length) {
                await velaDb.syncQueue.update(item.id, {
                  status: "dead_letter",
                  attempts: nextAttempts,
                  lastError: message,
                });
              } else {
                const delay = RETRY_DELAYS_MS[nextAttempts - 1] ?? 900_000;
                await velaDb.syncQueue.update(item.id, {
                  attempts: nextAttempts,
                  nextRetryAt: Date.now() + delay,
                  lastError: message,
                });
              }
            }
          }
          await reloadFromDb(scope ? isCurrent : undefined);
        } finally {
          syncingVoiceOnly = false;
          syncSingleFlight = null;
          set({ syncing: false });
          if (resyncNeeded && navigator.onLine) {
            void get().processSyncQueue();
          }
        }
      })();

      return syncSingleFlight;
    },

    retrySyncItem: async (id) => {
      await velaDb.syncQueue.update(id, {
        status: "pending",
        attempts: 0,
        nextRetryAt: Date.now(),
        lastError: null,
      });
      await reloadFromDb();
      await get().processSyncQueue();
    },

    createManualQuote: async () => {
      const now = new Date().toISOString();
      const localId = crypto.randomUUID();
      const quote: Quote = {
        localId,
        serverId: null,
        clientKey: localId,
        status: "draft_local",
        customerName: null,
        jobTitle: null,
        customerPhone: null,
        totalCents: 0,
        createdAt: now,
        updatedAt: now,
        serverRevision: null,
        sentAt: null,
        voiceJobId: null,
        isArchived: false,
        privateNote: null,
        clientSentence: null,
        exclusions: null,
        rooms: [],
        lineItems: [],
        photos: [],
        localDirty: true,
      };
      await velaDb.quotes.put(quote);
      await reloadFromDb();
      return quote;
    },

    saveQuotePhone: async (localId, phone) => {
      await velaDb.transaction("rw", velaDb.quotes, async () => {
        const latest = await currentShareDraft(localId);
        if (latest.customerPhone !== phone) {
          await velaDb.quotes.update(localId, {
            customerPhone: phone, updatedAt: new Date().toISOString(), localDirty: true,
          });
        }
      });
      await reloadFromDb();
      if (!get().demoMode) {
        await enqueueSync("quote_update", localId, {});
        void get().processSyncQueue();
      }
    },

    saveQuoteDraft: async (quote, learnPrices) => {
      const next: Quote = {
        ...quote,
        status: quote.status === "ai_failed" ? "draft_local" : quote.status,
        totalCents: quoteTotalCents(quote.lineItems),
        updatedAt: new Date().toISOString(),
        localDirty: true,
        needsReviewConflict: false,
      };
      await velaDb.quotes.put(next);
      await reloadFromDb();

      if (!get().demoMode) {
        await enqueueSync("quote_update", next.localId, {});
        void get().processSyncQueue();

        // Learn confirmed prices on rate card silently
        if (learnPrices && learnPrices.length > 0 && navigator.onLine) {
          const trade = get().contractor?.trade ?? null;
          for (const line of learnPrices) {
            if (line.name.trim() && line.unitPriceCents && line.unitPriceCents > 0) {
              api
                .upsertRateCard({
                  name: line.name.trim(),
                  unit: line.unit || "each",
                  unitPriceCents: line.unitPriceCents,
                  trade,
                })
                .catch(() => {});
            }
          }
        }
      }
    },

    archiveQuote: async (localId, archived) => {
      await velaDb.quotes.update(localId, {
        isArchived: archived,
        updatedAt: new Date().toISOString(),
      });
      await reloadFromDb();
      await enqueueSync("quote_archive", localId, { archived });
      void get().processSyncQueue();
    },

    deleteArchivedQuote: async (localId) => {
      const q = await velaDb.quotes.get(localId);
      if (!q || !q.isArchived) return;
      await velaDb.quotes.delete(localId);
      await velaDb.recordings.delete(localId);
      await velaDb.syncQueue.where({ entityLocalId: localId }).delete();
      await reloadFromDb();
      if (!get().demoMode && q.serverId) {
        await enqueueSync("quote_delete", localId, { serverId: q.serverId });
        void get().processSyncQueue();
      }
    },

    hardDeleteEmptyDraft: async (localId) => {
      const q = await velaDb.quotes.get(localId);
      if (!q || q.serverId) return;
      await velaDb.quotes.delete(localId);
      await velaDb.recordings.delete(localId);
      await velaDb.syncQueue.where({ entityLocalId: localId }).delete();
      await reloadFromDb();
    },

    duplicateQuote: async (localId) => {
      const source = await velaDb.quotes.get(localId);
      if (!source) return null;
      const copy = buildDuplicateDraft(source);
      await velaDb.quotes.put(copy);
      await reloadFromDb();
      await enqueueSync("quote_update", copy.localId, {});
      void get().processSyncQueue();
      return copy;
    },

    snoozeFollowUp: async (localId) => {
      await velaDb.quotes.update(localId, {
        followedUpAt: new Date().toISOString(),
      });
      await reloadFromDb();
    },

    dismissFollowUp: async (localId) => {
      await velaDb.quotes.update(localId, {
        followUpDismissed: true,
      });
      await reloadFromDb();
    },

    mintApprovalLinkAndSend: async (localId, { reviewed }) => {
      const profile = get().contractor;
      if (syncSingleFlight) await syncSingleFlight;
      const draft = await currentShareDraft(localId, reviewed);
      const expected = toCustomerQuotePayload(draft, profile);
      const totalError = customerTotalError(expected);
      if (totalError) throw new Error(totalError);
      let approvalUrl: string;
      let customerQuote = expected;
      if (get().demoMode) {
        approvalUrl = sameCustomerQuote(expected, draft.customerQuote) && draft.approvalUrl
          ? draft.approvalUrl : `${window.location.origin}/q/demo-${crypto.randomUUID()}`;
      } else {
        let serverId = draft.serverId;
        if (!serverId) {
          const created = await api.createQuote({
            clientKey: draft.clientKey, status: "draft_local", customerName: draft.customerName,
            jobTitle: draft.jobTitle, customerPhone: draft.customerPhone,
            totalCents: quoteTotalCents(draft.lineItems),
          });
          serverId = String(created.quote.id);
          await velaDb.quotes.update(localId, { serverId });
          await currentShareDraft(localId, draft);
        }
        const needsSave = draft.localDirty || !draft.serverRevision || !draft.serverId;
        if (needsSave || draft.totalCents !== expected.totalCents) {
          const updated = await api.updateQuote(serverId, needsSave ? toPutBody(draft) : { totalCents: expected.totalCents });
          await velaDb.transaction("rw", velaDb.quotes, async () => {
            const latest = await currentShareDraft(localId, draft);
            const mapped = mapServerQuoteToLocal(updated.quote, latest);
            if (shareKey(mapped) !== shareKey(draft)) throw new Error(reviewAgain);
            await velaDb.quotes.put(mapped);
          });
        }
        const latest = await currentShareDraft(localId, draft);
        if (!sameCustomerQuote(expected, toCustomerQuotePayload(latest, get().contractor))) {
          throw new Error(reviewAgain);
        }
        const knownToken = draft.approvalUrl?.match(/\/q\/([a-zA-Z0-9_-]{43})$/)?.[1];
        const result = await api.sendQuote(serverId, {
          linkOnly: true, customerPhone: draft.customerPhone, reviewed: expected, knownToken,
        });
        if (result.quoteId !== serverId || !result.approvalUrl || !result.customerQuote ||
            !sameCustomerQuote(expected, result.customerQuote)) throw new Error(reviewAgain);
        approvalUrl = result.approvalUrl;
        customerQuote = result.customerQuote;
      }
      await velaDb.transaction("rw", velaDb.quotes, async () => {
        const latest = await currentShareDraft(localId, draft);
        if (!sameCustomerQuote(customerQuote, toCustomerQuotePayload(latest, get().contractor))) {
          throw new Error(reviewAgain);
        }
        await velaDb.quotes.update(localId, { approvalUrl, customerQuote });
      });
      await reloadFromDb();
      return { approvalUrl, quote: await checkPreparedShare({ ...draft, approvalUrl, customerQuote }) };
    },

    markQuoteSent: async (localId, reviewed) => {
      if (syncSingleFlight) await syncSingleFlight;
      const draft = await currentShareDraft(localId, reviewed);
      if (!preparedFor(draft, reviewed ?? draft, get().contractor)) throw new Error(reviewAgain);
      let sentAt = new Date().toISOString();
      if (!get().demoMode) {
        if (!draft.serverId || draft.localDirty) throw new Error("Prepare the latest quote before marking sent.");
        const result = await api.updateQuote(draft.serverId, { status: "sent", reviewed: draft.customerQuote });
        if (result.quote.status !== "sent") throw new Error("Could not confirm sent status.");
        sentAt = String(result.quote.sentAt ?? sentAt);
      }
      await velaDb.transaction("rw", velaDb.quotes, async () => {
        await currentShareDraft(localId, draft);
        await velaDb.quotes.update(localId, {
          status: "sent", sentAt, updatedAt: sentAt,
          customerQuote: draft.customerQuote, approvalUrl: draft.approvalUrl,
        });
      });
      await reloadFromDb();
    },

    saveVoiceRecordingAndQueue: async (blob, mime, durationSec) => {
      const isCurrent = currentVoiceSession();
      const now = new Date().toISOString();
      const localId = crypto.randomUUID();
      const quote: Quote = {
        localId,
        serverId: null,
        clientKey: localId,
        status: "ai_processing",
        customerName: null,
        jobTitle: null,
        customerPhone: null,
        totalCents: 0,
        createdAt: now,
        updatedAt: now,
        serverRevision: null,
        sentAt: null,
        voiceJobId: null,
        isArchived: false,
        privateNote: null,
        clientSentence: null,
        exclusions: null,
        rooms: [],
        lineItems: [],
        photos: [],
        localDirty: true,
      };

      const queuedOffline = !navigator.onLine;
      const demo = get().demoMode;
      await velaDb.transaction("rw", [velaDb.recordings, velaDb.quotes, velaDb.syncQueue, velaDb.kv], async () => {
        if (!demo && (!await voiceOwnerMatches() || !isCurrent())) return;
        await velaDb.recordings.put({ quoteLocalId: localId, blob, mime, durationSec, createdAt: Date.now() });
        await velaDb.quotes.put(quote);
        if (!get().demoMode && queuedOffline) await addSyncItem("voice_upload", localId, {});
      });
      await reloadFromDb(demo ? undefined : isCurrent);

      if (demo) {
        // Simulate a realistic 3-second AI build in demo mode
        setTimeout(async () => {
          const roomId = crypto.randomUUID();
          const demoLines: QuoteLineItem[] = [
            {
              id: crypto.randomUUID(),
              clientId: crypto.randomUUID(),
              name: "Kitchen faucet",
              quantity: 1,
              unitPriceCents: 18500,
              unit: "each",
              confidence: 0.94,
              catalogItemId: "cat-1",
              privateNote: null,
              priceSource: "catalog",
              quantitySource: "heard",
              optionGroupId: null,
              optionRole: null,
              roomId,
            },
            {
              id: crypto.randomUUID(),
              clientId: crypto.randomUUID(),
              name: "Shutoff valves",
              quantity: 2,
              unitPriceCents: null,
              unit: "each",
              confidence: 0.89,
              catalogItemId: null,
              privateNote: null,
              priceSource: "unknown",
              quantitySource: "heard",
              optionGroupId: null,
              optionRole: null,
              roomId,
            },
          ];
          await velaDb.quotes.update(localId, {
            status: "draft_local",
            jobTitle: "Voice quote",
            rooms: [{ id: roomId, name: "Kitchen", privateNote: null }],
            lineItems: demoLines,
            totalCents: quoteTotalCents(demoLines),
            updatedAt: new Date().toISOString(),
          });
          await reloadFromDb();
        }, 2800);
        return quote;
      }

      if (queuedOffline || !await voiceOwnerMatches() || !isCurrent()) return quote;
      let uploaded;
      try {
        uploaded = await api.uploadVoice(blob, mime, { clientKey: quote.clientKey });
      } catch (error) {
        await velaDb.transaction("rw", [velaDb.syncQueue, velaDb.quotes, velaDb.kv], async () => {
          const current = await velaDb.quotes.get(localId);
          if (!await voiceOwnerMatches() || current?.status !== "ai_processing" || !isCurrent()) return;
          if (invalidRecording(error)) {
            await velaDb.quotes.update(localId, { status: "ai_failed" });
            return;
          }
          const id = await addSyncItem("voice_upload", localId, {});
          await velaDb.syncQueue.update(id, { attempts: 1, nextRetryAt: Date.now() + RETRY_DELAYS_MS[0] });
        });
        await reloadFromDb(isCurrent);
        return quote;
      }
      if (!isCurrent()) return quote;
      const ids = { serverId: uploaded.quoteId, voiceJobId: uploaded.jobId };
      await velaDb.transaction("rw", [velaDb.quotes, velaDb.kv], async () => {
        if (await voiceOwnerMatches() && isCurrent()) await velaDb.quotes.update(localId, ids);
      });
      await reloadFromDb(isCurrent).catch(() => reloadFromDb(isCurrent));
      return { ...quote, ...ids };
    },

    retryVoiceUpload: async (quoteLocalId) => {
      const isCurrent = currentVoiceSession();
      const queued = await velaDb.transaction("rw", [velaDb.quotes, velaDb.recordings, velaDb.syncQueue, velaDb.kv], async () => {
        if (!await voiceOwnerMatches()) return false;
        const quote = await velaDb.quotes.get(quoteLocalId);
        if (quote?.status !== "ai_failed" || !await velaDb.recordings.get(quoteLocalId)) return false;
        const pending = await velaDb.syncQueue.where({ entityLocalId: quoteLocalId }).toArray();
        if (!isCurrent() || pending.some(item => item.entityType === "voice_upload" || item.entityType === "quote_update")) return false;
        await velaDb.quotes.update(quoteLocalId, {
          status: "ai_processing", failureStage: null, voiceJobId: null, localDirty: true,
          updatedAt: new Date().toISOString(),
        });
        await addSyncItem("voice_upload", quoteLocalId, { previousJobId: quote.voiceJobId });
        return true;
      });
      if (!queued) return;
      await reloadFromDb(isCurrent);
      if (syncSingleFlight) await syncSingleFlight;
      if (isCurrent()) await get().processSyncQueue("voice");
    },

    pollVoiceJob: async (quoteLocalId, signal) => {
      const isCurrent = currentVoiceSession();
      const request = signal && AbortSignal.any
        ? AbortSignal.any([signal, voiceSession.signal])
        : signal ?? voiceSession.signal;
      const active = () => isCurrent() && !request.aborted && get().isOnline;
      const [quote, sameOwner] = await velaDb.transaction("r", [velaDb.quotes, velaDb.kv], () =>
        Promise.all([velaDb.quotes.get(quoteLocalId), voiceOwnerMatches()]));
      if (!sameOwner || !active()) return "inactive";
      if (quote?.status !== "ai_processing" || !quote.serverId) {
        await reloadFromDb(isCurrent);
        return quote?.status === "draft_local" ? "complete" : "failed";
      }
      const { serverId, voiceJobId } = quote;

      let patch: Partial<Quote>;
      try {
        const status = voiceJobId ? await api.getVoiceStatus(voiceJobId, request).catch(error => {
          if (error instanceof ApiError && error.status === 404) return null;
          throw error;
        }) : null;
        if (!active() || status?.status === "processing") return "processing";
        if (status?.draftId && status.draftId !== serverId) return "retry";

        if (!status) {
          const { quote: raw } = await api.getQuote(serverId, request);
          if (raw.id !== serverId || (voiceJobId && raw.voiceJobId !== voiceJobId)) return "retry";
          if (raw.status !== "draft_local" && raw.status !== "ai_failed") return "retry";
          if (raw.status === "draft_local" && !Array.isArray(raw.lineItems)) return "retry";
          const mapped = mapServerQuoteToLocal(raw, quote);
          patch = {
            status: mapped.status, failureStage: mapped.failureStage, voiceJobId: mapped.voiceJobId,
            totalCents: mapped.totalCents, lineItems: mapped.lineItems, rooms: mapped.rooms,
            clientSentence: mapped.clientSentence, exclusions: mapped.exclusions,
            serverRevision: mapped.serverRevision, updatedAt: mapped.updatedAt,
          };
        } else if (status.status === "failed") {
          patch = { status: "ai_failed", failureStage: status.failureStage ?? "asr" };
        } else {
          const draft = await api.getVoiceDraft(serverId, request);
          if (draft.quoteId !== serverId || !Array.isArray(draft.lineItems)) return "retry";
          const { lineItems, rooms } = mapServerQuoteToLocal({ ...draft, id: serverId });
          patch = {
            status: "draft_local", failureStage: null,
            totalCents: quoteTotalCents(lineItems), lineItems, rooms,
            clientSentence: draft.clientSentence, exclusions: draft.exclusions,
            updatedAt: new Date().toISOString(),
          };
        }
      } catch {
        return "retry";
      }

      const saved = await velaDb.transaction("rw", [velaDb.quotes, velaDb.recordings, velaDb.syncQueue, velaDb.kv], async () => {
        if (!await voiceOwnerMatches()) return false;
        const latest = await velaDb.quotes.get(quoteLocalId);
        const pending = await velaDb.syncQueue.where({ entityLocalId: quoteLocalId }).toArray();
        if (!active() || latest?.status !== "ai_processing" ||
            latest.serverId !== serverId || latest.voiceJobId !== voiceJobId ||
            latest.updatedAt !== quote.updatedAt || latest.needsReviewConflict ||
            pending.some(item => item.entityType === "voice_upload" || item.entityType === "quote_update" || item.entityType === "quote_delete")) {
          return false;
        }
        await velaDb.quotes.update(quoteLocalId, patch);
        if (patch.status === "draft_local") await velaDb.recordings.delete(quoteLocalId);
        return true;
      });
      if (isCurrent()) await reloadFromDb(isCurrent);
      if (!saved) return "retry";
      return patch.status === "draft_local" ? "complete" : "failed";
    },

    attachLocalPhoto: async (quoteLocalId, file, scope) => {
      const quote = await velaDb.quotes.get(quoteLocalId);
      if (!quote) return;
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("Could not read image"));
        reader.readAsDataURL(file);
      });
      const clientId = crypto.randomUUID();
      const photo = {
        id: clientId,
        clientId,
        mime: file.type || "image/jpeg",
        roomId: scope.roomId ?? null,
        lineClientId: scope.lineClientId ?? null,
        uploaded: false,
        localDataUrl: dataUrl,
      };
      await velaDb.quotes.update(quoteLocalId, {
        photos: [...quote.photos, photo],
        updatedAt: new Date().toISOString(),
      });
      await reloadFromDb();
      await enqueueSync("photo_upload", quoteLocalId, { clientId });
      void get().processSyncQueue();
    },

    removeQuotePhoto: async (quoteLocalId, photoClientId) => {
      const quote = await velaDb.quotes.get(quoteLocalId);
      if (!quote) return;
      await velaDb.quotes.update(quoteLocalId, {
        photos: quote.photos.filter((p) => p.clientId !== photoClientId),
        updatedAt: new Date().toISOString(),
      });
      await reloadFromDb();
    },

    upsertCatalogItem: async (input) => {
      const id = input.id ?? crypto.randomUUID();
      const existing = await velaDb.catalog.get(id);
      const next: CatalogItem = {
        id,
        serverId: existing?.serverId ?? null,
        clientKey: existing?.clientKey ?? id,
        name: input.name.trim(),
        unit: input.unit,
        unitPriceCents: input.unitPriceCents,
        category: input.category,
        isArchived: false,
        updatedAt: new Date().toISOString(),
      };
      await velaDb.catalog.put(next);
      await reloadFromDb();
      await enqueueSync("catalog_upsert", id, {});
      void get().processSyncQueue();
    },

    archiveCatalogItem: async (id, archived) => {
      await velaDb.catalog.update(id, {
        isArchived: archived,
        updatedAt: new Date().toISOString(),
      });
      await reloadFromDb();
      await enqueueSync("catalog_archive", id, { isArchived: archived });
      void get().processSyncQueue();
    },

    upsertRateCardItem: async (name, unit, unitPriceCents) => {
      const trade = get().contractor?.trade ?? null;
      if (get().demoMode) {
        const existing = get().rateCard.find(
          (r) => r.name.toLowerCase() === name.trim().toLowerCase() && r.unit === unit,
        );
        const entry: RateCardEntry = {
          id: existing?.id ?? crypto.randomUUID(),
          name: name.trim(),
          unit,
          unitPriceCents,
          trade,
          useCount: (existing?.useCount ?? 0) + 1,
          source: existing?.source ?? "learned",
          updatedAt: new Date().toISOString(),
        };
        await velaDb.rateCard.put(entry);
        await reloadFromDb();
        return;
      }
      const res = await api.upsertRateCard({ name: name.trim(), unit, unitPriceCents, trade });
      await velaDb.rateCard.put(res.entry);
      await reloadFromDb();
    },

    deleteRateCardItem: async (id) => {
      await velaDb.rateCard.delete(id);
      await reloadFromDb();
      if (!get().demoMode) {
        await api.deleteRateCard(id).catch(() => {});
      }
    },

    importOldQuotesText: async (text) => {
      if (get().demoMode) {
        const { previewPastedRates } = await import("../domain/quote-logic");
        const { parsed, skipped } = previewPastedRates(text);
        for (const row of parsed) {
          await velaDb.rateCard.put({
            id: crypto.randomUUID(),
            name: row.name,
            unit: row.unit,
            unitPriceCents: row.unitPriceCents,
            trade: get().contractor?.trade ?? null,
            useCount: 1,
            source: "imported",
            updatedAt: new Date().toISOString(),
          });
        }
        await reloadFromDb();
        return { imported: parsed.length, skipped };
      }
      const res = await api.importOldQuotes(text);
      await get().hydrateFromServer();
      return { imported: res.imported ?? 0, skipped: res.skipped ?? [] };
    },
  };
});
