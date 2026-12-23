import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CatalogItem,
  ContractorProfile,
  Quote,
  RateCardEntry,
  SyncQueueItem,
} from "../types/models";

const dbState = vi.hoisted(() => ({
  quotes: new Map<string, Quote>(),
  catalog: new Map<string, CatalogItem>(),
  rateCard: new Map<string, RateCardEntry>(),
  syncQueue: new Map<number, SyncQueueItem>(),
  kv: new Map<string, { key: string; value: string }>(),
}));

vi.mock("../db/vela-db", () => ({
  velaDb: {
    quotes: {
      orderBy: () => ({
        reverse: () => ({
          toArray: async () => Array.from(dbState.quotes.values()),
        }),
      }),
      toArray: async () => Array.from(dbState.quotes.values()),
      put: async (q: Quote) => {
        dbState.quotes.set(q.localId, q);
      },
      bulkPut: async (items: Quote[]) => {
        for (const q of items) dbState.quotes.set(q.localId, q);
      },
      clear: async () => {
        dbState.quotes.clear();
      },
    },
    catalog: {
      toArray: async () => Array.from(dbState.catalog.values()),
      bulkPut: async (items: CatalogItem[]) => {
        for (const item of items) dbState.catalog.set(item.id, item);
      },
      clear: async () => {
        dbState.catalog.clear();
      },
    },
    rateCard: {
      toArray: async () => Array.from(dbState.rateCard.values()),
      bulkPut: async (items: RateCardEntry[]) => {
        for (const item of items) dbState.rateCard.set(item.id, item);
      },
      clear: async () => {
        dbState.rateCard.clear();
      },
    },
    syncQueue: {
      toArray: async () => Array.from(dbState.syncQueue.values()),
      where: () => ({
        equals: () => ({
          toArray: async () => [],
        }),
      }),
      clear: async () => {
        dbState.syncQueue.clear();
      },
    },
    recordings: {
      clear: async () => {},
    },
    kv: {
      get: async (key: string) => dbState.kv.get(key),
      put: async (record: { key: string; value: string }) => {
        dbState.kv.set(record.key, record);
      },
      delete: async (key: string) => {
        dbState.kv.delete(key);
      },
      clear: async () => {
        dbState.kv.clear();
      },
    },
  },
  clearAllLocalData: async () => {
    dbState.quotes.clear();
    dbState.catalog.clear();
    dbState.rateCard.clear();
    dbState.syncQueue.clear();
    dbState.kv.clear();
  },
}));

import { api } from "../api/client";
import {
  DEFAULT_PDF_SETTINGS,
  PDF_SETTINGS_KEY,
  readPdfSettings,
  savePdfSettings,
} from "../domain/pdf-settings";
import { readDraftCheckpoint, saveDraftCheckpoint } from "../domain/recovery";
import { useVelaStore } from "./use-vela-store";

const contractorA: ContractorProfile = {
  id: "contractor-a",
  email: "a@vela.example",
  phone: null,
  displayName: "Alpha Plumbing",
  trade: "plumbing",
  hourlyRateCents: 10000,
  markupPercent: 20,
  countryCode: "US",
  currencyCode: "USD",
  unitSystem: "imperial",
  vatPercent: 0,
};

const contractorB: ContractorProfile = {
  id: "contractor-b",
  email: "b@vela.example",
  phone: null,
  displayName: "Beta HVAC",
  trade: "hvac",
  hourlyRateCents: 12000,
  markupPercent: 15,
  countryCode: "US",
  currencyCode: "USD",
  unitSystem: "imperial",
  vatPercent: 0,
};

function seedCheckpointAndLegacy() {
  saveDraftCheckpoint({
    quoteLocalId: "q-leftover",
    title: "Secret customer job",
    route: "/draft/q-leftover",
    updatedAt: Date.now(),
  });
  localStorage.setItem(
    PDF_SETTINGS_KEY,
    JSON.stringify({ ...DEFAULT_PDF_SETTINGS, businessName: "Legacy Business" }),
  );
}

describe("useVelaStore auth transition leftovers", () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    dbState.quotes.clear();
    dbState.catalog.clear();
    dbState.rateCard.clear();
    dbState.syncQueue.clear();
    dbState.kv.clear();

    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
    });
    vi.stubGlobal("window", {
      location: { origin: "http://localhost:5173" },
    });
    vi.stubGlobal("navigator", { onLine: true });

    vi.spyOn(api, "logout").mockResolvedValue(undefined);
    vi.spyOn(api, "listQuotes").mockResolvedValue({ quotes: [] });
    vi.spyOn(api, "listCatalog").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listRateCard").mockResolvedValue({ entries: [], total: 0 });

    useVelaStore.setState({
      booted: true,
      authenticated: false,
      demoMode: false,
      contractor: null,
      quotes: [],
      catalog: [],
      rateCard: [],
      syncQueue: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("clears draft checkpoint and legacy PDF key on logout, login, register, and enterDemoMode", async () => {
    vi.spyOn(api, "login").mockResolvedValue({
      accessToken: "acc-a",
      refreshToken: "ref-a",
      contractor: contractorA,
    });
    vi.spyOn(api, "register").mockResolvedValue({
      accessToken: "acc-b",
      refreshToken: "ref-b",
      contractor: contractorB,
    });

    seedCheckpointAndLegacy();
    await useVelaStore.getState().login("a@vela.example", "password1234");
    expect(readDraftCheckpoint()).toBeNull();
    expect(storage.has(PDF_SETTINGS_KEY)).toBe(false);

    seedCheckpointAndLegacy();
    await useVelaStore.getState().logout();
    expect(readDraftCheckpoint()).toBeNull();
    expect(storage.has(PDF_SETTINGS_KEY)).toBe(false);

    seedCheckpointAndLegacy();
    await useVelaStore.getState().register("b@vela.example", "password1234", "Beta HVAC");
    expect(readDraftCheckpoint()).toBeNull();
    expect(storage.has(PDF_SETTINGS_KEY)).toBe(false);

    seedCheckpointAndLegacy();
    await useVelaStore.getState().enterDemoMode();
    expect(readDraftCheckpoint()).toBeNull();
    expect(storage.has(PDF_SETTINGS_KEY)).toBe(false);
  });

  it("preserves contractor A branding across logout/login while isolating contractor B and demo mode", async () => {
    const loginSpy = vi.spyOn(api, "login").mockResolvedValue({
      accessToken: "acc-a",
      refreshToken: "ref-a",
      contractor: contractorA,
    });

    await useVelaStore.getState().login("a@vela.example", "password1234");
    savePdfSettings(
      {
        ...DEFAULT_PDF_SETTINGS,
        businessName: "Alpha Plumbing LLC",
        licenseOrTaxId: "LIC-ALPHA-1",
      },
      useVelaStore.getState().contractor?.id,
    );

    await useVelaStore.getState().logout();
    expect(readPdfSettings(useVelaStore.getState().contractor?.id)).toEqual(DEFAULT_PDF_SETTINGS);

    await useVelaStore.getState().login("a@vela.example", "password1234");
    expect(readPdfSettings(useVelaStore.getState().contractor?.id).businessName).toBe(
      "Alpha Plumbing LLC",
    );

    await useVelaStore.getState().logout();
    loginSpy.mockResolvedValue({
      accessToken: "acc-b",
      refreshToken: "ref-b",
      contractor: contractorB,
    });
    await useVelaStore.getState().login("b@vela.example", "password1234");
    expect(readPdfSettings(useVelaStore.getState().contractor?.id)).toEqual(DEFAULT_PDF_SETTINGS);

    await useVelaStore.getState().logout();
    await useVelaStore.getState().enterDemoMode();
    expect(useVelaStore.getState().contractor?.id).toBe("demo-contractor");
    expect(readPdfSettings(useVelaStore.getState().contractor?.id)).toEqual(DEFAULT_PDF_SETTINGS);
  });
});
