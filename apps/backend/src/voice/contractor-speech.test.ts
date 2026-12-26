import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type RateCardQueryFn, type RateCardRow } from "../rate-card/upsert.js";
import type { AILineItem } from "../types/voice.js";
import { lookupExactRateCardCents } from "../workers/voice-price-attach.js";
import {
  validateAndBuildLineItemsAsync,
  type CatalogItemRow,
  type ValidatedLineItem,
} from "../workers/voice-validation.js";
import { supplementSpokenExtract } from "./spoken-extract.js";

const CONTRACTOR_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PEX_CENTS = 185;
const SOCKET_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function pexCard(): RateCardRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    contractor_id: CONTRACTOR_ID,
    normalized_name: "1/2 in pex",
    display_name: "1/2 in PEX",
    unit: "foot",
    trade: "plumbing",
    trade_key: "plumbing",
    unit_price_cents: PEX_CENTS,
    use_count: 1,
    source: "confirmed",
    price_history: [],
    created_at: new Date("2026-10-01T00:00:00.000Z"),
    updated_at: new Date("2026-10-01T00:00:00.000Z"),
  };
}

function cardQuery(rows: RateCardRow[]): RateCardQueryFn {
  return async (_sql, params = []) => {
    const [contractorId, normalizedName, unit, tradeKey] = params;
    const hit = rows.find(
      (row) =>
        contractorId === row.contractor_id &&
        normalizedName === row.normalized_name &&
        unit === row.unit &&
        tradeKey === row.trade_key,
    );
    return { rows: hit ? [hit] : [] };
  };
}

async function draftSpeech(
  transcript: string,
  items: AILineItem[],
  options?: {
    hourlyRateCents?: number | null;
    catalog?: CatalogItemRow[];
    rows?: RateCardRow[];
  },
): Promise<ValidatedLineItem[]> {
  const supplemented = supplementSpokenExtract(transcript, items, null, options?.catalog);
  const query = cardQuery(options?.rows ?? []);
  const priced = await validateAndBuildLineItemsAsync(supplemented.items, options?.catalog ?? [], {
    trade: "plumbing",
    hourlyRateCents: options?.hourlyRateCents ?? null,
    transcript,
    spokenHours: supplemented.spokenHours,
    lookupRateCard: ({ name, unit, trade }) =>
      lookupExactRateCardCents(query, {
        contractorId: CONTRACTOR_ID,
        name,
        unit,
        trade,
      }),
  });
  return priced.lineItems;
}

describe("contractor self-corrections", () => {
  it(
    'drafts $250 when the model kept "two hundred" and the words say "no wait, two fifty"',
    async () => {
      const lines = await draftSpeech("two hundred, no wait, two fifty", [
        {
          name: "Water heater",
          quantity: 1,
          unit: "each",
          spokenUnitPriceCents: 20000,
          confidence: 0.8,
        },
      ]);
      assert.equal(lines.length, 1);
      assert.equal(lines[0]?.unitPriceCents, 25000);
      assert.equal(lines[0]?.priceSource, "spoken");
    },
  );

  it(
    'drafts quantity 4 when the model kept three and the words say "actually four sockets"',
    async () => {
      const lines = await draftSpeech("three, actually four sockets", [
        { name: "Sockets", quantity: 3, unit: "each", confidence: 0.8 },
      ]);
      assert.equal(lines.length, 1);
      assert.equal(lines[0]?.name, "Sockets");
      assert.equal(lines[0]?.quantity, 4);
    },
  );

  it("corrects the area without changing the price per square foot", async () => {
    for (const quantity of [600, 650]) {
      const lines = await draftSpeech(
        "Paint 600 square feet at $2 per square foot. Correction, make that 650. Include prep in that rate. No tax.",
        [{ name: "Paint", quantity, unit: "sqft", spokenUnitPriceCents: 200 }],
      );
      assert.equal(lines.length, 1);
      assert.equal(lines[0]?.quantity, 650);
      assert.equal(lines[0]?.quantitySource, "heard");
      assert.equal(lines[0]?.unitPriceCents, 200);
    }
  });

  it("keeps one corrected labor line even when the model already got the hours right or omitted labor", async () => {
    const transcript = "Two hours of labor, actually make that three.";
    for (const quantity of [2, 3, null]) {
      const input = quantity ? [{ name: "Labor", quantity, unit: "hour" }] : [];
      const corrected = supplementSpokenExtract(transcript, input, quantity);
      assert.equal(corrected.spokenHours, 3);
      const lines = await draftSpeech(transcript, input, { hourlyRateCents: 2000 });
      assert.deepEqual(lines.map(l => [l.name, l.quantity, l.unit, l.unitPriceCents]), [["Labor", 3, "hour", 2000]]);
    }
  });

  it("uses the corrected each-price ahead of the catalog even if 'each' is not repeated", async () => {
    for (const spokenUnitPriceCents of [3500, 4000]) {
      const lines = await draftSpeech("Two sockets at $35 each, actually make that $40.", [
        { name: "Sockets", quantity: 2, unit: "each", spokenUnitPriceCents },
      ], { catalog: [{ id: SOCKET_ID, name: "Sockets", unit: "each", unit_price_cents: 8000 }] });
      assert.deepEqual(lines.map(l => [l.quantity, l.unitPriceCents, l.priceSource]), [[2, 4000, "spoken"]]);
    }
  });
});

describe("correction boundaries", () => {
  const socket = { name: "Sockets", quantity: 2, unit: "each", spokenUnitPriceCents: 3500 };
  const labor = { name: "Labor", quantity: 2, unit: "hour" };
  const heater = { name: "Water heater", quantity: 1, unit: "job", spokenUnitPriceCents: 20000 };

  it("keeps prior amounts on uncertain or unrelated numbers", async () => {
    for (const ending of ["$40 or $45 each", "$40, or $45", "$40?", "$40, total for both",
      "$40, for the dimmers", "$40. No, keep the original rate", "$40, that is our cost", "$40.555", "$40. For both."]) {
      const [line] = await draftSpeech("Two sockets at $35 each, actually make that " + ending, [socket]);
      assert.equal(line?.unitPriceCents, 3500, ending);
    }
    for (const text of ["Water heater $200. Address, 200, actually 250.", "Deposit, $200, actually $250.",
      "My cost, $200, actually $250", "Two hundred, no wait, three", "Charge $200, correction, two"]) {
      const [line] = await draftSpeech(text, [heater]);
      assert.equal(line?.unitPriceCents, 20000, text);
    }
  });

  it("keeps repeated work, conflicting catalog units and different items separate", async () => {
    const rooms = ["Kitchen", "Garage"].map(room => ({ ...socket, room }));
    const repeated = supplementSpokenExtract("Two sockets, actually four sockets", rooms, null);
    assert.deepEqual(repeated.items, rooms);
    const other = { ...socket, name: "Switches" };
    const mixed = await draftSpeech("Two sockets and two switches, actually make that four.", [socket, other]);
    assert.deepEqual(mixed.map(l => l.quantity), [2, 2]);
    const [conflict] = await draftSpeech("Two sockets, actually four", [{ ...socket, catalogItemId: SOCKET_ID }],
      { catalog: [{ id: SOCKET_ID, name: "Switches", unit: "job", unit_price_cents: 10000 }] });
    assert.equal(conflict?.quantity, 2);
    const [wrongCount] = await draftSpeech("Two sockets at $35 each, actually $40", [{ ...socket, quantity: 4 }]);
    assert.equal(wrongCount?.unitPriceCents, 3500);
  });

  it("does not multiply a flat labor job or add a second labor line", async () => {
    const flat = { ...labor, quantity: 1, unit: "job", spokenUnitPriceCents: 10000 };
    const lines = await draftSpeech("Two hours of labor, actually make that three.", [flat], { hourlyRateCents: 2000 });
    assert.deepEqual(lines.map(l => [l.unit, l.quantity, l.unitPriceCents]), [["job", 1, 10000]]);
    const text = "Two hours of labor, actually make that three at $20 an hour.";
    const catalog = [{ id: SOCKET_ID, name: "Labor", unit: "job", unit_price_cents: 10000 }];
    const recovered = await draftSpeech(text, [], { hourlyRateCents: 7500, catalog });
    assert.deepEqual(recovered.map(l => [l.unit, l.quantity, l.unitPriceCents]), [["hour", 3, 2000]]);
    const first = supplementSpokenExtract(text, [], null, catalog);
    assert.deepEqual(supplementSpokenExtract(text, first.items, first.spokenHours, catalog), first);
  });

  it("keeps hours included in a flat fee separate from additional hourly work", async () => {
    const flat = { name: "Labor", quantity: 1, unit: "job", spokenUnitPriceCents: 10000 };
    const hourly = { id: SOCKET_ID, name: "Labor", unit: "hour", unit_price_cents: 7500 };
    for (const catalog of [[], [hourly]]) {
      const options = { catalog, hourlyRateCents: 7500 };
      for (const phrase of ["including two hours", "for two hours", "two hours at no extra charge"]) {
        const included = await draftSpeech("Flat labor fee $100 " + phrase, [flat], options);
        assert.deepEqual(included.map(l => [l.unit, l.quantity, l.unitPriceCents]), [["job", 1, 10000]], phrase);
      }
      for (const phrase of ["including materials plus two hours of cleanup", "plus cleanup for two hours"]) {
        const additional = await draftSpeech("Flat labor fee $100 " + phrase, [flat], options);
        assert.deepEqual(additional.map(l => [l.unit, l.quantity, l.unitPriceCents]), [
          ["job", 1, 10000], ["hour", 2, 7500],
        ], phrase);
      }
      const extra = await draftSpeech("Flat labor fee $100 plus two hours of cleanup.", [
        flat, { name: "Cleanup", quantity: 2, unit: "hour" },
      ], options);
      assert.deepEqual(extra.map(l => [l.unit, l.quantity, l.unitPriceCents]), [
        ["job", 1, 10000], ["hour", 2, 7500],
      ]);
    }
  });

  it("corrects a spoken flat labor price even when the saved Labor rate is hourly", async () => {
    const lines = await draftSpeech("Charge $100 for labor, actually $125.", [
      { name: "Labor", quantity: 1, unit: "job", spokenUnitPriceCents: 10000 },
    ], { catalog: [{ id: SOCKET_ID, name: "Labor", unit: "hour", unit_price_cents: 7500 }] });
    assert.deepEqual(lines.map(l => [l.unit, l.quantity, l.unitPriceCents, l.priceSource]), [
      ["job", 1, 12500, "spoken"],
    ]);
  });

  it("preserves separate work and rates in the same sentence", async () => {
    const mixed = await draftSpeech("Two sockets at $35 each, actually make that $40, plus 150 for cable.", [socket]);
    assert.deepEqual(mixed.map(l => [l.quantity, l.unitPriceCents]), [[2, 4000], [1, 15000]]);
    const count = await draftSpeech("Three, actually four sockets at $35 each.", [
      { name: "Sockets", quantity: 3, unit: "each" },
    ]);
    assert.deepEqual(count.map(l => [l.quantity, l.unitPriceCents]), [[4, 3500]]);
    const separate = await draftSpeech("Two sockets at $35 each, actually make that $40 for the permit.", [
      socket, { name: "Permit", quantity: 1, unit: "job" },
    ]);
    assert.deepEqual(separate.map(l => l.unitPriceCents), [3500, 4000]);
    const permit = await draftSpeech("Two sockets at $35 each, actually $40 and $45 for the permit.", [
      socket, { name: "Permit", quantity: 1, unit: "job" },
    ], { catalog: [{ id: SOCKET_ID, name: "Permit", unit: "job", unit_price_cents: 10000 }] });
    assert.deepEqual(permit.map(l => l.unitPriceCents), [4000, 4500]);
    const switches = await draftSpeech("Two sockets at $35 each, actually $40, four switches at $20 each.", [
      socket, { name: "Switches", quantity: 4, unit: "each" },
    ]);
    assert.deepEqual(switches.map(l => l.unitPriceCents), [4000, 2000]);
    const pending = await draftSpeech("Three, actually four sockets.", [{ name: "Sockets", unit: "each", quantity: 3 }]);
    assert.deepEqual(pending.map(l => [l.quantity, l.unitPriceCents]), [[4, null]]);
  });

  it("does not turn a corrected supplier cost into a selling price", () => {
    const material = { name: "Valves", quantity: 2, unit: "each", spokenMaterialCostCents: 2500 };
    const result = supplementSpokenExtract("Two valves cost me $20 each, actually $25 each.", [material], null);
    assert.deepEqual(result.items, [material]);
    const mixed = supplementSpokenExtract("Two sockets at $35 each and two valves cost me $20 each, actually $25 each.",
      [{ ...socket, spokenUnitPriceCents: null }, material], null);
    assert.deepEqual(mixed.items, [socket, material]);
  });

  it("keeps the last clear correction on replay, including fractional hours", async () => {
    for (const [text, input, qty, rate] of [
      ["Two sockets, actually three, no wait, four.", socket, 4, 3500],
      ["Two sockets at $35 each, actually $40, no wait $45.", socket, 2, 4500],
      ["Two hours of labor, actually make that three. Correction, make that 4 hours.", labor, 4, null],
      ["Two hours of labor, actually make that 2.5 hours.", labor, 2.5, null],
      ["Two hours of labor, actually make that three at $20 an hour.", labor, 3, 2000],
      ["Charge $200 for the water heater. No wait, $250.", heater, 1, 25000],
      ["Charge $200, actually three hundred and five dollars.", heater, 1, 30500],
      ["Two sockets at $35 each, actually make that $40.50.", socket, 2, 4050],
    ] as const) {
      const first = supplementSpokenExtract(text, [input], null);
      const second = supplementSpokenExtract(text, first.items, first.spokenHours);
      assert.deepEqual(second, first, text);
      assert.equal(first.items.length, 1);
      assert.equal(first.items[0]?.quantity, qty, text);
      assert.equal(first.items[0]?.spokenUnitPriceCents ?? null, rate, text);
    }
  });
});

describe("loose rate-card names", () => {
  it(
    'fills the 1/2 in PEX rate when the contractor says "half-inch PEX"',
    { todo: "known failure: half-inch PEX does not fill the 1/2 in PEX rate" },
    async () => {
      const lines = await draftSpeech(
        "half-inch PEX",
        [{ name: "half-inch PEX", quantity: 10, unit: "foot", confidence: 0.9 }],
        { rows: [pexCard()] },
      );
      assert.equal(lines.length, 1);
      assert.equal(lines[0]?.unitPriceCents, PEX_CENTS);
      assert.equal(lines[0]?.priceSource, "learned");
    },
  );

  it('does not fill the 1/2 in PEX rate for a near miss or an unrelated item', async () => {
    for (const name of ["3/4 in PEX", "toilet flange"]) {
      const lines = await draftSpeech(
        name,
        [{ name, quantity: 10, unit: "foot", confidence: 0.9 }],
        { rows: [pexCard()] },
      );
      assert.equal(lines.length, 1, name);
      assert.equal(lines[0]?.unitPriceCents, null, name);
      assert.equal(lines[0]?.priceSource, "unknown", name);
    }
  });
});

describe("draft price source tags", () => {
  it("tags every drafted line spoken, catalog, learned, computed, or unknown", async () => {
    const lines = await draftSpeech(
      "outlet at two fifty, two hours, a panel, and sockets",
      [
        {
          name: "Socket",
          catalogItemId: SOCKET_ID,
          quantity: 4,
          unit: "each",
          confidence: 0.9,
        },
        {
          name: "Outlet",
          quantity: 1,
          unit: "each",
          spokenUnitPriceCents: 25000,
          confidence: 0.9,
        },
        { name: "Labor", quantity: 2, unit: "hour", confidence: 0.9 },
        { name: "Panel", quantity: 1, unit: "each", confidence: 0.9 },
        { name: "1/2 in PEX", quantity: 10, unit: "foot", confidence: 0.9 },
      ],
      {
        hourlyRateCents: 7500,
        catalog: [{ id: SOCKET_ID, name: "Socket", unit: "each", unit_price_cents: 8000 }],
        rows: [pexCard()],
      },
    );

    assert.deepEqual(
      lines.map((line) => ({
        name: line.name,
        unitPriceCents: line.unitPriceCents,
        priceSource: line.priceSource,
      })),
      [
        { name: "Socket", unitPriceCents: 8000, priceSource: "catalog" },
        { name: "Outlet", unitPriceCents: 25000, priceSource: "spoken" },
        { name: "Labor", unitPriceCents: 7500, priceSource: "computed" },
        { name: "Panel", unitPriceCents: null, priceSource: "unknown" },
        { name: "1/2 in PEX", unitPriceCents: PEX_CENTS, priceSource: "learned" },
      ],
    );
  });
});
