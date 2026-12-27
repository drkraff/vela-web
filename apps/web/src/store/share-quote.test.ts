import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, ApiError, mapServerQuoteToLocal } from "../api/client";
import { toCustomerQuotePayload } from "../domain/quote-logic";
import { buildDemoSeedData, checkPreparedShare, useVelaStore } from "./use-vela-store";
import type { Quote } from "../types/models";

let saved: Quote;
let retry: boolean;
vi.mock("../db/vela-db", () => {
  const empty = { toArray: async () => [], clear: async () => {}, bulkPut: async () => {} };
  return {
    velaDb: {
      kv: { get: async () => ({ value: JSON.stringify(buildDemoSeedData().contractor) }) },
      transaction: async (_mode: string, _table: unknown, run: () => unknown) => run(),
      quotes: {
        toArray: async () => [saved],
        get: async () => structuredClone(saved),
        put: async (value: Quote) => { saved = value; },
        update: async (_id: string, patch: Partial<Quote>) => { saved = { ...saved, ...patch }; },
        orderBy: () => ({ reverse: () => ({ toArray: async () => [saved] }) }),
      },
      catalog: empty, rateCard: empty,
      syncQueue: {
        ...empty,
        where: () => ({ equals: () => ({ ...empty, filter: () => ({
          sortBy: async () => retry ? [{
            id: 1, entityType: "quote_update", entityLocalId: saved.localId, payloadJson: "{}", attempts: 0,
          }] : [],
        }) }) }),
        delete: async () => { retry = false; },
        update: async () => {},
      },
    },
  };
});

const store = useVelaStore.getState;
const cached = "https://example.invalid/q/" + "a".repeat(43);
function issued(customerQuote = toCustomerQuotePayload(saved, store().contractor)) {
  return {
    quoteId: "server", approvalUrl: cached, customerQuote, status: "draft_local",
    sentAt: null, expiresAt: "2027-01-01T00:00:00Z",
  };
}
function removePrice() {
  saved = { ...saved, updatedAt: "newer", localDirty: true,
    lineItems: saved.lineItems.map(line => ({ ...line, unitPriceCents: null })) };
}

beforeEach(() => {
  retry = false;
  vi.stubGlobal("window", { location: { origin: "https://example.invalid" } });
  vi.stubGlobal("navigator", { onLine: true });
  const draft = buildDemoSeedData().quotes[0];
  saved = { ...draft, serverId: "server", approvalUrl: cached,
    rooms: [], customerPhone: null, totalCents: 90000,
    lineItems: [{ ...draft.lineItems[0], quantity: 1, unitPriceCents: 90000, roomId: null }] };
  useVelaStore.setState({ authenticated: true, demoMode: false, quotes: [saved], contractor: buildDemoSeedData().contractor });
  saved.customerQuote = toCustomerQuotePayload(saved, store().contractor);
  vi.spyOn(api, "updateQuote").mockImplementation(async () => ({ quote: { ...saved, id: "server" } }));
  vi.spyOn(api, "sendQuote").mockImplementation(async (_id, body) => issued(body.reviewed));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function prepare() {
  return store().mintApprovalLinkAndSend(saved.localId, {});
}

it.each([true, false])("blocks an incomplete cached draft before any handoff, demo=%s", async demoMode => {
  useVelaStore.setState({ demoMode });
  removePrice();
  await expect(prepare()).rejects.toThrow(/price/i);
  await expect(store().markQuoteSent(saved.localId)).rejects.toThrow(/price/i);
  expect(saved.status).toBe("draft_local");
  expect(api.updateQuote).not.toHaveBeenCalled();
  expect(api.sendQuote).not.toHaveBeenCalled();
});

it("permits a confirmed existing link but never substitutes it for an unrelated conflict", async () => {
  await expect(prepare()).resolves.toMatchObject({ approvalUrl: cached });
  expect(api.sendQuote).toHaveBeenCalledWith("server", expect.objectContaining({
    knownToken: "a".repeat(43), reviewed: saved.customerQuote,
  }));
  vi.mocked(api.sendQuote).mockRejectedValueOnce(new ApiError(409, "Quote snapshot already exists"));
  await expect(prepare()).rejects.toThrow("Quote snapshot already exists");
  vi.mocked(api.sendQuote).mockRejectedValue(new ApiError(409, "Quote cannot be sent"));
  await expect(prepare()).rejects.toThrow("Quote cannot be sent");
});

it.each(["create", "update", "link"])("preserves an unpriced edit made during %s", async stage => {
  if (stage === "create") {
    saved.serverId = null;
    vi.spyOn(api, "createQuote").mockImplementation(async () => {
      removePrice();
      return { quote: { id: "server" } };
    });
  } else if (stage === "update") {
    vi.mocked(api.updateQuote).mockImplementation(async () => {
      const quote = { ...saved, id: "server" };
      removePrice();
      return { quote };
    });
  } else {
    vi.mocked(api.sendQuote).mockImplementation(async (_id, body) => {
      removePrice();
      return issued(body.reviewed);
    });
  }
  await expect(prepare()).rejects.toThrow(/price|changed/i);
  expect(saved.lineItems[0].unitPriceCents).toBeNull();
  expect(saved.localDirty).toBe(true);
  if (stage !== "link") expect(api.sendQuote).not.toHaveBeenCalled();
});

it("keeps the draft editable when confirmation fails", async () => {
  vi.mocked(api.updateQuote).mockRejectedValue(new Error("Offline"));
  await expect(store().markQuoteSent(saved.localId)).rejects.toThrow("Offline");
  expect(saved.status).toBe("draft_local");
  expect(saved.sentAt).toBeNull();
});

it("preserves the incomplete local edit when reconnecting to a different server revision", async () => {
  const remote = { ...saved, id: "server", updatedAt: "remote" };
  removePrice();
  saved.serverRevision = "before";
  vi.spyOn(api, "listQuotes").mockImplementation(async archived => ({ quotes: archived ? [] : [remote] }));
  vi.spyOn(api, "listCatalog").mockResolvedValue({ items: [] });
  vi.spyOn(api, "listRateCard").mockResolvedValue({ entries: [], total: 0 });
  await store().hydrateFromServer();
  expect(saved.needsReviewConflict).toBe(true);
  expect(saved.lineItems[0].unitPriceCents).toBeNull();
  await expect(prepare()).rejects.toThrow(/price/i);
  expect(api.sendQuote).not.toHaveBeenCalled();
});

it("confirms a priced quote on the server before freezing the draft locally", async () => {
  const reviewed = structuredClone(saved);
  vi.mocked(api.updateQuote).mockImplementation(async () => {
    expect(saved.status).toBe("draft_local");
    return { quote: { status: "sent", sentAt: "2026-12-20T15:00:00Z" } };
  });
  await store().markQuoteSent(saved.localId, reviewed);
  expect(api.updateQuote).toHaveBeenCalledWith("server", { status: "sent", reviewed: reviewed.customerQuote });
  expect(saved.status).toBe("sent");
  expect(saved.sentAt).toBe("2026-12-20T15:00:00Z");
});

it("refuses an older reviewed quote even when the replacement is priced", async () => {
  const reviewed = structuredClone(saved);
  saved.lineItems[0].quantity = 2;
  await expect(store().mintApprovalLinkAndSend(saved.localId, { reviewed })).rejects.toThrow(/changed/);
  await expect(store().markQuoteSent(saved.localId, reviewed)).rejects.toThrow(/changed/);
  expect(api.updateQuote).not.toHaveBeenCalled();
  expect(api.sendQuote).not.toHaveBeenCalled();
});

it.each(["ai_failed", "draft_queued"] as const)("allows a reviewed %s draft to sync as draft_local", async status => {
  saved.status = status;
  vi.mocked(api.updateQuote).mockResolvedValue({ quote: { ...saved, id: "server", status: "draft_local" } });
  await expect(prepare()).resolves.toMatchObject({ approvalUrl: cached });
  expect(saved.status).toBe("draft_local");
});

it("preserves a missing price across an offline retry and never replays frozen money", async () => {
  retry = true;
  saved.serverId = null;
  vi.spyOn(api, "createQuote").mockImplementation(async () => {
    removePrice();
    return { quote: { id: "server" } };
  });
  vi.stubGlobal("navigator", { onLine: false });
  await store().processSyncQueue();
  expect(api.createQuote).not.toHaveBeenCalled();
  vi.stubGlobal("navigator", { onLine: true });
  await store().processSyncQueue();
  expect(saved.lineItems[0].unitPriceCents).toBeNull();
  expect(api.updateQuote).toHaveBeenCalledWith("server", expect.objectContaining({ status: "draft_local", totalCents: 0 }));
  expect(retry).toBe(false);
  saved.status = "sent";
  retry = true;
  await store().processSyncQueue();
  expect(api.updateQuote).toHaveBeenCalledTimes(1);
  expect(retry).toBe(true);
  saved.lineItems[0].unitPriceCents = 90000;
  await store().processSyncQueue();
  expect(api.updateQuote).toHaveBeenLastCalledWith("server", { status: "sent", reviewed: saved.customerQuote });
  expect(retry).toBe(false);
});

it("requires an exact server confirmation rather than a previous recipient or a missing link", async () => {
  const old = issued();
  saved.customerName = "New Customer";
  vi.mocked(api.sendQuote).mockResolvedValueOnce(old);
  await expect(prepare()).rejects.toThrow(/changed/i);
  vi.mocked(api.sendQuote).mockResolvedValueOnce({ ...issued(), approvalUrl: undefined });
  await expect(prepare()).rejects.toThrow(/changed/i);
  saved.customerName = old.customerQuote.customerName;
  saved.serverRevision = "already-synced";
  vi.mocked(api.updateQuote).mockClear();
  await expect(prepare()).resolves.toMatchObject({ approvalUrl: cached });
  expect(api.updateQuote).not.toHaveBeenCalled();
});

it("invalidates a prepared PDF, WhatsApp and sent confirmation when the tax setting changes", async () => {
  const { quote } = await prepare();
  useVelaStore.setState({ contractor: { ...store().contractor!, vatPercent: 9 } });
  await expect(checkPreparedShare(quote)).rejects.toThrow(/changed/i);
  await expect(store().markQuoteSent(saved.localId, quote)).rejects.toThrow(/changed/i);
  expect(saved.status).toBe("draft_local");
});

it("hydrates the issued version on another device without inheriting a different customer's link", () => {
  const customerQuote = { ...saved.customerQuote!, customerName: "Second Customer", vatPercent: 9 };
  const raw = { ...saved, id: "server", customerQuote, status: "sent" };
  const synced = mapServerQuoteToLocal(raw, saved);
  expect(synced.approvalUrl).toBeNull();
  expect(toCustomerQuotePayload(synced, null)).toEqual(customerQuote);
  expect(mapServerQuoteToLocal({ ...raw, customerQuote: null }, saved).customerQuote).toBeNull();
  const matching = { ...raw, customerQuote: saved.customerQuote };
  expect(mapServerQuoteToLocal(matching, saved).approvalUrl).toBeNull();
  expect(mapServerQuoteToLocal({ ...raw, customerQuote: undefined }, saved).customerQuote).toBeNull();
  expect(mapServerQuoteToLocal(matching, { ...saved, status: "sent" }).approvalUrl).toBe(cached);
});
