import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, mapServerQuoteToLocal } from "./client";
import type { Quote } from "../types/models";

function localDraft(overrides: Partial<Quote> = {}): Quote {
  return {
    localId: "q-local-1",
    serverId: "q-server-1",
    clientKey: "q-local-1",
    status: "draft_local",
    customerName: "Alex",
    jobTitle: "Garage electrical",
    customerPhone: "(555) 010-1234",
    totalCents: 21500,
    createdAt: "2026-12-18T10:00:00.000Z",
    updatedAt: "2026-12-18T10:05:00.000Z",
    serverRevision: "2026-12-18T10:01:00.000Z",
    sentAt: null,
    voiceJobId: "job-1",
    isArchived: false,
    privateNote: null,
    clientSentence: "Replace garage cover.",
    exclusions: null,
    rooms: [{ id: "r-garage", name: "Garage", privateNote: null }],
    lineItems: [
      {
        id: "l-1",
        clientId: "l-1",
        name: "Weatherproof cover",
        quantity: 1,
        unitPriceCents: 2500,
        unit: "each",
        confidence: 1,
        catalogItemId: null,
        privateNote: null,
        priceSource: "known",
        quantitySource: "heard",
        optionGroupId: null,
        optionRole: null,
        roomId: "r-garage",
      },
      {
        id: "l-2",
        clientId: "l-2",
        name: "Labor",
        quantity: 2,
        unitPriceCents: 9500,
        unit: "hour",
        confidence: 0.9,
        catalogItemId: null,
        privateNote: null,
        priceSource: "computed",
        quantitySource: "heard",
        optionGroupId: null,
        optionRole: null,
        roomId: "r-garage",
      },
    ],
    photos: [
      {
        id: "p-1",
        clientId: "p-client-1",
        mime: "image/jpeg",
        roomId: "r-garage",
        lineClientId: "l-1",
        uploaded: true,
        localDataUrl: "data:image/jpeg;base64,abc",
      },
    ],
    localDirty: true,
    ...overrides,
  };
}

describe("mapServerQuoteToLocal", () => {
  it("preserves local lineItems, photos, and rooms when omitted by PUT /quotes/:id", () => {
    const existing = localDraft();
    const putResponseQuote = {
      id: "q-server-1",
      status: "draft_local",
      customerName: "Alex",
      jobTitle: "Garage electrical",
      customerPhone: "(555) 010-1234",
      totalCents: 21500,
      createdAt: "2026-12-18T10:00:00.000Z",
      updatedAt: "2026-12-18T10:06:00.000Z",
      sentAt: null,
      voiceJobId: "job-1",
      isArchived: false,
      privateNote: null,
      clientSentence: "Replace garage cover.",
      exclusions: null,
    };

    const mapped = mapServerQuoteToLocal(putResponseQuote, existing);
    expect(mapped.lineItems).toEqual(existing.lineItems);
    expect(mapped.photos).toEqual(existing.photos);
    expect(mapped.rooms).toEqual(existing.rooms);
    expect(mapped.serverRevision).toBe("2026-12-18T10:06:00.000Z");
    expect(mapped.localDirty).toBe(false);
  });

  it("replaces lineItems when server explicitly returns an empty array", () => {
    const existing = localDraft();
    const mapped = mapServerQuoteToLocal(
      {
        id: "q-server-1",
        status: "draft_local",
        totalCents: 0,
        createdAt: "2026-12-18T10:00:00.000Z",
        updatedAt: "2026-12-18T10:06:00.000Z",
        lineItems: [],
        photos: [],
        rooms: [],
      },
      existing,
    );

    expect(mapped.lineItems).toEqual([]);
    expect(mapped.photos).toEqual([]);
    expect(mapped.rooms).toEqual([]);
  });

  it("maps explicit lineItems and retains local photo previews", () => {
    const existing = localDraft();
    const mapped = mapServerQuoteToLocal(
      {
        id: "q-server-1",
        status: "draft_local",
        totalCents: 9500,
        createdAt: "2026-12-18T10:00:00.000Z",
        updatedAt: "2026-12-18T10:07:00.000Z",
        lineItems: [
          {
            id: "srv-l-1",
            clientId: "l-1",
            name: "Weatherproof cover",
            quantity: 1,
            unitPriceCents: 2500,
            unit: "each",
          },
        ],
        photos: [
          {
            id: "srv-p-1",
            clientId: "p-client-1",
            mime: "image/jpeg",
            roomId: "r-garage",
            lineClientId: "l-1",
          },
        ],
        rooms: [{ id: "r-garage", name: "Garage", privateNote: null }],
      },
      existing,
    );

    expect(mapped.lineItems).toHaveLength(1);
    expect(mapped.lineItems[0]?.unitPriceCents).toBe(2500);
    expect(mapped.photos[0]?.localDataUrl).toBe("data:image/jpeg;base64,abc");
  });
});

describe("api.getQuote", () => {
  beforeEach(() => {
    const tokens = new Map([
      ["vela_access_token", "test-access"],
      ["vela_refresh_token", "test-refresh"],
    ]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => tokens.get(key) ?? null,
      setItem: () => {},
      removeItem: () => {},
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("merges sibling lineItems from GET /quotes/:id into quote for mapServerQuoteToLocal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            quote: {
              id: "q-server-1",
              status: "draft_local",
              totalCents: 21500,
              createdAt: "2026-12-18T10:00:00.000Z",
              updatedAt: "2026-12-18T10:06:00.000Z",
              rooms: [],
              photos: [],
            },
            lineItems: [
              {
                id: "l-1",
                clientId: "l-1",
                name: "Weatherproof cover",
                quantity: 1,
                unitPriceCents: 2500,
                unit: "each",
                priceSource: "known",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const res = await api.getQuote("q-server-1");
    const mapped = mapServerQuoteToLocal(res.quote);
    expect(mapped.lineItems).toHaveLength(1);
    expect(mapped.lineItems[0]?.name).toBe("Weatherproof cover");
    expect(mapped.lineItems[0]?.unitPriceCents).toBe(2500);
  });

  it("calls DELETE /quotes/:id via api.deleteQuote", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ deleted: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await api.deleteQuote("q-server-1");
    expect(res).toEqual({ deleted: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "/quotes/q-server-1",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});
