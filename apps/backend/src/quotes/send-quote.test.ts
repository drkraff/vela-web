import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { QuoteLineItemRow, QuoteRow } from "../routes/quotes-payload.js";
import { generateApprovalToken, hashApprovalToken } from "./approval-token.js";
import type { CustomerQuotePayload } from "./customer-payload.js";
import {
  INSERT_QUOTE_SNAPSHOT_SQL,
  SELECT_SNAPSHOT_FOR_QUOTE_SQL,
} from "./quote-snapshot.js";
import type { SmsSender } from "./sms-sender.js";
import {
  INSERT_APPROVAL_TOKEN_SQL,
  MARK_QUOTE_SENT_SQL,
  QUOTE_NOT_SENDABLE_ERROR,
  ROTATE_APPROVAL_TOKEN_SQL,
  SELECT_CONTRACTOR_BRAND_SQL,
  SELECT_QUOTE_APPROVAL_TOKEN_SQL,
  SEND_EMPTY_QUOTE_ERROR,
  SEND_PHONE_INVALID_ERROR,
  SNAPSHOT_EXISTS_ERROR,
  UPDATE_DRAFT_SNAPSHOT_SQL,
  sendQuoteForApproval,
  sendQuoteJson,
} from "./send-quote.js";

const QUOTE_ID = "11111111-1111-4111-8111-111111111111";
const CONTRACTOR_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ROOM_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SECRET_JOB = "subcontractor check — do not tell the client";
const SECRET_LINE = "moisture from neighbor pipe";
const NOW = new Date("2026-10-04T12:00:00.000Z");
const ALREADY_SENT_AT = new Date("2026-10-03T08:00:00.000Z");

function quoteRow(overrides: Partial<QuoteRow> = {}): QuoteRow {
  return {
    id: QUOTE_ID,
    contractor_id: CONTRACTOR_ID,
    status: "draft_local",
    customer_phone: "+15555550100",
    total_cents: 25000,
    created_at: new Date("2026-10-01T00:00:00.000Z"),
    updated_at: new Date("2026-10-01T00:00:00.000Z"),
    sent_at: null,
    voice_job_id: null,
    is_archived: false,
    private_note: SECRET_JOB,
    client_sentence: "Appliances not included.",
    rooms: [{ id: ROOM_ID, name: "Kitchen", privateNote: "locked gate" }],
    ...overrides,
  };
}

function lineRow(overrides: Partial<QuoteLineItemRow> = {}): QuoteLineItemRow {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    quote_id: QUOTE_ID,
    name: "Faucet",
    quantity: 1,
    unit_price_cents: 25000,
    created_at: new Date("2026-10-01T00:00:00.000Z"),
    confidence: null,
    catalog_item_id: null,
    unit: "each",
    private_note: SECRET_LINE,
    price_source: "catalog",
    option_group_id: null,
    option_role: null,
    room_id: ROOM_ID,
    client_id: null,
    ...overrides,
  };
}

function createDb(options: {
  quote: QuoteRow;
  lines: QuoteLineItemRow[];
  brand?: {
    display_name: string | null;
    trade: string | null;
    currency_code?: string | null;
    vat_percent?: number | null;
    country_code?: string | null;
  };
}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  let quote = { ...options.quote };
  const lines = options.lines;
  const brand = options.brand ?? { display_name: "  Sam  ", trade: " plumbing " };
  let snapshot: Record<string, unknown> | null = null;
  let tokenHash: string | null = null;
  let tokenExpiresAt: Date | null = null;

  const queryFn = async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (sql === UPDATE_DRAFT_SNAPSHOT_SQL) {
      const frozen = ["sent", "approved", "declined", "expired", "failed_send"].includes(quote.status);
      if (frozen || !snapshot || params[0] !== snapshot.id || params[1] !== quote.id) {
        throw new Error("quote_snapshots are write-once");
      }
      snapshot = {
        ...snapshot,
        payload: params[2],
        contractor_display_name: params[3],
        contractor_trade: params[4],
      };
      return { rows: [{ id: snapshot.id }] };
    }
    if (sql === SELECT_QUOTE_APPROVAL_TOKEN_SQL) {
      if (!tokenExpiresAt || params[0] !== quote.id || params[1] !== snapshot?.id) return { rows: [] };
      return { rows: [{ expires_at: tokenExpiresAt, token_hash: tokenHash }] };
    }
    if (sql === ROTATE_APPROVAL_TOKEN_SQL) {
      if (!tokenHash || params[0] !== quote.id || params[1] !== snapshot?.id || params[2] === tokenHash) {
        return { rows: [] };
      }
      tokenHash = params[2] as string;
      tokenExpiresAt = params[3] as Date;
      return { rows: [{ expires_at: tokenExpiresAt }] };
    }
    if (/UPDATE\s+quote_snapshots/i.test(sql) || /DELETE\s+FROM\s+quote_snapshots/i.test(sql)) {
      throw new Error("quote_snapshots are write-once");
    }
    if (sql.includes("FROM quotes") && sql.includes("FOR UPDATE")) {
      if (params[0] !== quote.id || params[1] !== quote.contractor_id) {
        return { rows: [] };
      }
      return { rows: [{ ...quote, rooms: quote.rooms }] };
    }
    if (sql === SELECT_SNAPSHOT_FOR_QUOTE_SQL) {
      return { rows: snapshot ? [{ ...snapshot }] : [] };
    }
    if (sql.includes("FROM quote_line_items")) {
      return { rows: lines.map((item) => ({ ...item })) };
    }
    if (sql === SELECT_CONTRACTOR_BRAND_SQL) {
      return { rows: [{ ...brand }] };
    }
    if (sql === INSERT_QUOTE_SNAPSHOT_SQL) {
      snapshot = {
        id: "snap-1",
        quote_id: params[0],
        payload: params[2],
        contractor_display_name: params[3],
        contractor_trade: params[4],
        created_at: NOW,
      };
      return { rows: [{ ...snapshot }] };
    }
    if (sql === INSERT_APPROVAL_TOKEN_SQL) {
      tokenHash = params[2] as string;
      tokenExpiresAt = params[3] as Date;
      return { rows: [{ expires_at: params[3] }] };
    }
    if (sql === MARK_QUOTE_SENT_SQL) {
      const sentAt = quote.sent_at ?? (params[2] as Date);
      quote = {
        ...quote,
        status: "sent",
        sent_at: sentAt,
        customer_phone: (params[3] as string | null) ?? quote.customer_phone,
      };
      return { rows: [{ id: quote.id, status: "sent", sent_at: sentAt }] };
    }
    throw new Error(`unexpected sql: ${sql}`);
  };

  return {
    queryFn,
    calls,
    brand,
    lines,
    snapshot: () => snapshot,
    tokenHash: () => tokenHash,
    quote: () => quote,
  };
}

function senderSpy(): { sender: SmsSender; messages: Array<{ toPhone: string; approvalUrl: string }> } {
  const messages: Array<{ toPhone: string; approvalUrl: string }> = [];
  return {
    messages,
    sender: {
      mode: "dry-run",
      async sendQuoteLink(message) {
        messages.push({ toPhone: message.toPhone, approvalUrl: message.approvalUrl });
        return { mode: "dry-run" };
      },
    },
  };
}

describe("sendQuoteForApproval", () => {
  for (const linkOnly of [true, false]) {
    it(`blocks ${linkOnly ? "link creation" : "sending"} until both valves are priced`, async () => {
      const db = createDb({
        quote: quoteRow({ total_cents: 83000 }),
        lines: [
          lineRow({ name: "Work", unit_price_cents: 83000 }),
          lineRow({ name: "Valves", quantity: 2, unit_price_cents: 0, option_role: "base", option_group_id: ROOM_ID }),
          lineRow({ name: "Other valves", unit_price_cents: 0, option_role: "alt", option_group_id: ROOM_ID }),
        ],
      });
      const sms = senderSpy();
      const args = {
        quoteId: QUOTE_ID,
        contractorId: CONTRACTOR_ID,
        body: { linkOnly },
        sender: sms.sender,
        now: NOW,
        publicBaseUrl: "https://quotes.example",
        ttlMs: 1000,
      };
      const blocked = await sendQuoteForApproval(db.queryFn, args);
      assert.equal(blocked.status, 400);
      if (blocked.status === 400) assert.match(blocked.json.error, /positive price/i);
      assert.ok(db.calls.every(({ sql }) => sql.startsWith("SELECT")));
      assert.equal(db.snapshot(), null);
      assert.equal(db.tokenHash(), null);
      assert.equal(db.quote().status, "draft_local");
      assert.equal(sms.messages.length, 0);

      db.lines[1]!.unit_price_cents = 3500;
      db.quote().total_cents = 90000;
      const priced = await sendQuoteForApproval(db.queryFn, args);
      assert.equal(priced.status, 201);
      const payload = JSON.parse(String(db.snapshot()?.payload));
      assert.equal(payload.totalCents, 90000);
      assert.equal(payload.lineItems.length, 2);
      assert.equal(payload.lineItems[1].unitPriceCents, 3500);
      assert.equal(sms.messages.length, linkOnly ? 0 : 1);
    });
  }

  it("writes one snapshot and token, returns the dry-run URL, and does not store the raw token", async () => {
    const db = createDb({
      quote: quoteRow({ total_cents: 35000 }),
      lines: [
        lineRow(),
        lineRow({
          id: "44444444-4444-4444-8444-444444444444",
          name: "Keep the tub",
          unit_price_cents: 45000,
          option_role: "alt",
          option_group_id: "55555555-5555-4555-8555-555555555555",
        }),
        lineRow({
          id: "66666666-6666-4666-8666-666666666666",
          name: "Quartz countertop",
          unit_price_cents: 10000,
          room_id: null,
          price_source: "known",
        }),
      ],
    });
    const rawToken = generateApprovalToken();
    const sms = senderSpy();
    const outcome = await sendQuoteForApproval(db.queryFn, {
      quoteId: QUOTE_ID,
      contractorId: CONTRACTOR_ID,
      body: {},
      sender: sms.sender,
      now: NOW,
      publicBaseUrl: "https://quotes.example/",
      ttlMs: 72 * 60 * 60 * 1000,
      generateToken: () => rawToken,
    });

    assert.equal(outcome.status, 201);
    if (outcome.status !== 201) return;
    assert.equal(outcome.json.approvalUrl, `https://quotes.example/q/${rawToken}`);
    assert.equal(outcome.json.sms.mode, "dry-run");
    assert.equal(outcome.json.status, "sent");
    assert.equal(outcome.json.sentAt, NOW.toISOString());
    assert.equal(outcome.json.expiresAt, "2026-10-07T12:00:00.000Z");
    assert.deepEqual(sms.messages, [
      { toPhone: "+15555550100", approvalUrl: outcome.json.approvalUrl },
    ]);
    assert.equal(db.tokenHash(), hashApprovalToken(rawToken));
    assert.notEqual(db.tokenHash(), rawToken);

    const payload = JSON.parse(String(db.snapshot()?.payload));
    assert.equal(payload.totalCents, 35000);
    assert.equal(payload.lineItems[0].name, "Faucet");
    assert.equal(payload.lineItems[0].unitPriceCents, 25000);
    assert.equal(payload.lineItems[0].roomName, "Kitchen");
    assert.equal(payload.lineItems[1].name, "Quartz countertop");
    assert.equal(payload.lineItems[1].unitPriceCents, 10000);
    const json = JSON.stringify(payload);
    assert.equal(json.includes("Keep the tub"), false);
    assert.equal(json.includes(SECRET_JOB), false);
    assert.equal(json.includes(SECRET_LINE), false);
    assert.equal(json.includes("locked gate"), false);
    assert.equal(db.snapshot()?.contractor_display_name, "Sam");
    assert.equal(db.snapshot()?.contractor_trade, "plumbing");

    const sqlText = db.calls.map((call) => call.sql).join("\n");
    assert.equal(sqlText.includes("fcm_token"), false);
    assert.equal(sqlText.includes("quote_attachments"), false);
    assert.equal(sqlText.includes(rawToken), false);
    for (const call of db.calls) {
      assert.equal(JSON.stringify(call.params).includes(rawToken), false);
      if (call.sql.startsWith("UPDATE quotes")) {
        assert.equal(call.sql.includes("total_cents"), false);
        assert.equal(call.sql.includes("quote_line_items"), false);
      }
    }
    assert.equal(db.calls.filter((call) => call.sql === INSERT_QUOTE_SNAPSHOT_SQL).length, 1);
  });

  it("refuses a second send without updating the snapshot or minting another token", async () => {
    const db = createDb({
      quote: quoteRow(),
      lines: [lineRow()],
    });
    const rawToken = generateApprovalToken();
    const sms = senderSpy();
    const args = {
      quoteId: QUOTE_ID,
      contractorId: CONTRACTOR_ID,
      body: { customerPhone: "+15555550100" },
      sender: sms.sender,
      now: NOW,
      publicBaseUrl: "http://localhost:3000",
      ttlMs: 1000,
      generateToken: () => rawToken,
    };
    const first = await sendQuoteForApproval(db.queryFn, args);
    assert.equal(first.status, 201);
    const original = String(db.snapshot()?.payload);
    db.lines[0]!.unit_price_cents = 1;
    db.lines[0]!.name = "Changed after send";

    const second = await sendQuoteForApproval(db.queryFn, {
      ...args,
      generateToken: () => generateApprovalToken(),
    });
    assert.equal(second.status, 409);
    if (second.status === 409) {
      assert.equal(second.json.error, SNAPSHOT_EXISTS_ERROR);
    }
    assert.equal(String(db.snapshot()?.payload), original);
    assert.equal(JSON.parse(original).lineItems[0].name, "Faucet");
    assert.equal(JSON.parse(original).lineItems[0].unitPriceCents, 25000);
    assert.equal(sms.messages.length, 1);
    assert.equal(db.calls.filter((call) => call.sql === INSERT_QUOTE_SNAPSHOT_SQL).length, 1);
    assert.equal(db.calls.filter((call) => call.sql === INSERT_APPROVAL_TOKEN_SQL).length, 1);
    assert.equal(db.calls.some((call) => /UPDATE\s+quote_snapshots/i.test(call.sql)), false);
  });

  it("cannot recreate a sent quote with a different recipient or today's rates", async () => {
    const db = createDb({
      quote: quoteRow({ status: "sent", sent_at: ALREADY_SENT_AT, customer_phone: null }),
      lines: [lineRow()],
    });
    const sms = senderSpy();
    const outcome = await sendQuoteForApproval(db.queryFn, {
      quoteId: QUOTE_ID,
      contractorId: CONTRACTOR_ID,
      body: { customerPhone: "+15555550122" },
      sender: sms.sender,
      now: NOW,
      publicBaseUrl: "http://localhost:3000",
      ttlMs: 1000,
      generateToken: () => generateApprovalToken(),
    });
    assert.equal(outcome.status, 409);
    assert.equal(db.quote().sent_at, ALREADY_SENT_AT);
    assert.equal(db.quote().customer_phone, null);
    assert.equal(db.snapshot(), null);
    assert.equal(sms.messages.length, 0);
  });

  it("creates the approval link without a phone and does not text anyone", async () => {
    const noPhone = createDb({
      quote: quoteRow({ customer_phone: null }),
      lines: [lineRow()],
    });
    const sms = senderSpy();
    const missingPhone = await sendQuoteForApproval(noPhone.queryFn, {
      quoteId: QUOTE_ID,
      contractorId: CONTRACTOR_ID,
      body: {},
      sender: sms.sender,
      now: NOW,
      publicBaseUrl: "http://localhost:3000",
      ttlMs: 1000,
      generateToken: () => generateApprovalToken(),
    });
    assert.equal(missingPhone.status, 201);
    if (missingPhone.status !== 201) return;
    assert.equal(typeof missingPhone.json.approvalUrl, "string");
    assert.equal(missingPhone.json.status, "sent");
    assert.equal(noPhone.quote().customer_phone, null);
    assert.equal(sms.messages.length, 0);
    assert.equal(noPhone.snapshot() != null, true);

    const blank = createDb({
      quote: quoteRow({ customer_phone: null }),
      lines: [lineRow()],
    });
    const blankSms = senderSpy();
    const blankPhone = await sendQuoteForApproval(blank.queryFn, {
      quoteId: QUOTE_ID,
      contractorId: CONTRACTOR_ID,
      body: { customerPhone: "   " },
      sender: blankSms.sender,
      now: NOW,
      publicBaseUrl: "http://localhost:3000",
      ttlMs: 1000,
      generateToken: () => generateApprovalToken(),
    });
    assert.equal(blankPhone.status, 201);
    assert.equal(blank.quote().customer_phone, null);
    assert.equal(blankSms.messages.length, 0);

    const invalid = createDb({
      quote: quoteRow({ customer_phone: null }),
      lines: [lineRow()],
    });
    const badPhone = await sendQuoteForApproval(invalid.queryFn, {
      quoteId: QUOTE_ID,
      contractorId: CONTRACTOR_ID,
      body: { customerPhone: "12" },
      sender: senderSpy().sender,
      now: NOW,
      publicBaseUrl: "http://localhost:3000",
      ttlMs: 1000,
      generateToken: () => generateApprovalToken(),
    });
    assert.equal(badPhone.status, 400);
    if (badPhone.status === 400) {
      assert.equal(badPhone.json.error, SEND_PHONE_INVALID_ERROR);
    }
    assert.equal(invalid.snapshot(), null);
  });

  it("linkOnly returns the approval URL and does not mark sent or send SMS", async () => {
    const db = createDb({
      quote: quoteRow({ customer_phone: null }),
      lines: [lineRow()],
    });
    const sms = senderSpy();
    const outcome = await sendQuoteForApproval(db.queryFn, {
      quoteId: QUOTE_ID,
      contractorId: CONTRACTOR_ID,
      body: { linkOnly: true, customerPhone: null },
      sender: sms.sender,
      now: NOW,
      publicBaseUrl: "https://quotes.example",
      ttlMs: 1000,
      generateToken: () => "link-only-token",
    });
    assert.equal(outcome.status, 201);
    if (outcome.status !== 201) return;
    assert.equal(outcome.json.approvalUrl, "https://quotes.example/q/link-only-token");
    assert.equal(outcome.json.status, "draft_local");
    assert.equal(outcome.json.sentAt, null);
    assert.equal(db.quote().status, "draft_local");
    assert.equal(db.quote().sent_at, null);
    assert.equal(db.quote().customer_phone, null);
    assert.equal(sms.messages.length, 0);
    assert.equal(db.calls.some((call) => call.sql === MARK_QUOTE_SENT_SQL), false);
    assert.equal(db.snapshot() != null, true);
  });

  it("rotates the link and renews its expiry when draft lines change", async () => {
    const db = createDb({
      quote: quoteRow({ customer_phone: null, total_cents: 25000 }),
      lines: [lineRow()],
    });
    const sms = senderSpy();
    const rawToken = generateApprovalToken();
    const args = {
      quoteId: QUOTE_ID,
      contractorId: CONTRACTOR_ID,
      body: { linkOnly: true },
      sender: sms.sender,
      now: NOW,
      publicBaseUrl: "https://quotes.example",
      ttlMs: 72 * 60 * 60 * 1000,
      generateToken: () => rawToken,
    };
    const first = await sendQuoteForApproval(db.queryFn, args);
    assert.equal(first.status, 201);
    if (first.status !== 201) return;
    assert.equal(first.json.approvalUrl, `https://quotes.example/q/${rawToken}`);
    const issuedHash = db.tokenHash();
    const issuedPayload = db.snapshot()?.payload;
    const beforeRefresh = db.calls.length;
    db.lines[0]!.unit_price_cents = 0;
    db.quote().total_cents = 0;
    const blocked = await sendQuoteForApproval(db.queryFn, args);
    assert.equal(blocked.status, 400);
    assert.ok(db.calls.slice(beforeRefresh).every(({ sql }) => sql.startsWith("SELECT")));
    assert.equal(db.snapshot()?.payload, issuedPayload);
    assert.equal(db.tokenHash(), issuedHash);

    db.lines[0]!.name = "Edited faucet";
    db.lines[0]!.unit_price_cents = 18000;
    db.quote().total_cents = 18000;
    const legacy = await sendQuoteForApproval(db.queryFn, args);
    assert.equal(legacy.status, 400);
    assert.equal(db.snapshot()?.payload, issuedPayload);
    assert.equal(db.tokenHash(), issuedHash);
    const second = await sendQuoteForApproval(db.queryFn, {
      ...args,
      body: { linkOnly: true, reviewed: {
        ...first.json.customerQuote, totalCents: 18000,
        lineItems: [{ ...first.json.customerQuote!.lineItems[0], name: "Edited faucet", unitPriceCents: 18000 }],
      } },
      now: new Date("2026-10-04T13:00:00.000Z"),
      generateToken: () => generateApprovalToken(),
    });
    assert.equal(second.status, 200);
    if (second.status !== 200) return;
    assert.ok(second.json.approvalUrl && second.json.approvalUrl !== first.json.approvalUrl);
    assert.equal(second.json.expiresAt, "2026-10-07T13:00:00.000Z");
    assert.equal(second.json.status, "draft_local");
    assert.equal(second.json.sentAt, null);
    assert.equal(db.quote().status, "draft_local");
    assert.ok(db.tokenHash() !== issuedHash);
    assert.ok(db.tokenHash() === hashApprovalToken(second.json.approvalUrl.split("/").at(-1)!));
    assert.equal(db.calls.filter((call) => call.sql === INSERT_APPROVAL_TOKEN_SQL).length, 1);
    assert.equal(db.calls.filter((call) => call.sql === UPDATE_DRAFT_SNAPSHOT_SQL).length, 1);
    assert.equal(db.calls.filter((call) => call.sql === MARK_QUOTE_SENT_SQL).length, 0);
    assert.equal(sms.messages.length, 0);
    const refreshed = JSON.parse(String(db.snapshot()?.payload));
    assert.deepEqual(second.json.customerQuote, refreshed);
    assert.equal(refreshed.totalCents, 18000);
    assert.equal(refreshed.lineItems[0].name, "Edited faucet");
    assert.equal(refreshed.lineItems[0].unitPriceCents, 18000);
    assert.equal(JSON.stringify(refreshed).includes(SECRET_LINE), false);
  });

  function reviewedDraft() {
    const db = createDb({
      quote: quoteRow({ customer_phone: null, customer_name: "First" }),
      lines: [lineRow()],
      brand: { display_name: "Sam", trade: "plumbing", currency_code: "USD", country_code: "US", vat_percent: 8 },
    });
    const reviewed: CustomerQuotePayload = {
      rounding: "half-up",
      customerPhone: null, customerName: "First", jobTitle: null,
      totalCents: 25000, currencyCode: "USD", countryCode: "US", vatPercent: 8,
      clientSentence: "Appliances not included.", exclusions: null,
      lineItems: [{ name: "Faucet", quantity: 1, unitPriceCents: 25000, unit: "each", roomName: "Kitchen" }],
    };
    const sms = senderSpy();
    const send = (body: Record<string, unknown>, now = NOW) => sendQuoteForApproval(db.queryFn, {
      quoteId: QUOTE_ID, contractorId: CONTRACTOR_ID, sender: sms.sender, now,
      publicBaseUrl: "https://quotes.example/", ttlMs: 1000, body: { linkOnly: true, ...body },
    });
    return { db, reviewed, send, sms };
  }

  it("refuses invalid tax settings and totals above the supported limit before writing", async () => {
    const { db, send } = reviewedDraft();
    db.brand.vat_percent = 101;
    assert.equal((await send({})).status, 400);
    db.brand.vat_percent = 8.25;
    db.quote().total_cents = db.lines[0]!.unit_price_cents = 2147483647;
    assert.equal((await send({})).status, 409);
    assert.ok(db.calls.every(({ sql }) => sql.startsWith("SELECT")));
  });

  it("requires old draft subtotals to be saved again before creating a link", async () => {
    const { db, send } = reviewedDraft();
    Object.assign(db.lines[0]!, { quantity: 0.69, unit_price_cents: 1150 });
    db.quote().total_cents = 793;
    assert.equal((await send({})).status, 409);
    assert.ok(db.calls.every(({ sql }) => sql.startsWith("SELECT")));
    db.quote().total_cents = 794;
    assert.equal((await send({})).status, 201);
  });

  it("stores the reviewed rounding marker and rotates only a legacy link with changed amounts", async () => {
    for (const tie of [false, true]) {
      const { db, reviewed, send } = reviewedDraft();
      if (tie) {
        db.quote().total_cents = db.lines[0]!.unit_price_cents = 10250;
        reviewed.totalCents = reviewed.lineItems[0]!.unitPriceCents = 10250;
        reviewed.vatPercent = db.brand.vat_percent = 8.2;
      }
      const first = await send({ reviewed });
      assert.ok(first.status === 201 && first.json.approvalUrl);
      const older = { ...reviewed };
      delete older.rounding;
      db.snapshot()!.payload = JSON.stringify(older);
      const knownToken = first.json.approvalUrl.split("/").pop();
      const refreshed = await send({ reviewed, knownToken });
      assert.ok(refreshed.status === 200);
      assert.equal(first.json.approvalUrl !== refreshed.json.approvalUrl, tie);
      assert.deepEqual(JSON.parse(String(db.snapshot()!.payload)), refreshed.json.customerQuote);
    }
  });

  it("accepts an older client's complete review only if every amount agrees", async () => {
    const { db, reviewed, send } = reviewedDraft();
    delete reviewed.rounding;
    assert.equal((await send({ reviewed })).status, 201);
    db.quote().total_cents = db.lines[0]!.unit_price_cents = 10250;
    reviewed.totalCents = reviewed.lineItems[0]!.unitPriceCents = 10250;
    reviewed.vatPercent = db.brand.vat_percent = 8.2;
    const start = db.calls.length;
    assert.equal((await send({ reviewed })).status, 409);
    assert.ok(db.calls.slice(start).every(({ sql }) => sql.startsWith("SELECT")));
  });

  it("rejects stale or partial reviews and conflicting recipients before writing", async () => {
    const { db, reviewed, send, sms } = reviewedDraft();
    for (const body of [
      { reviewed: null }, { reviewed: { totalCents: 25000 } },
      { reviewed: { ...reviewed, vatPercent: 7 } },
      { reviewed: { ...reviewed, customerName: "Second" }, linkOnly: false },
      { reviewed, customerPhone: "+15555550122" },
    ]) {
      const result = await send(body);
      assert.equal(result.status, 409);
      assert.ok(db.calls.every(({ sql }) => sql.startsWith("SELECT")));
      assert.equal(sms.messages.length, 0);
    }
  });

  it("reuses a verified active link on private edits and returns only customer fields", async () => {
    const { db, reviewed, send } = reviewedDraft();
    const first = await send({ reviewed });
    assert.ok(first.status === 201 && first.json.approvalUrl);
    assert.deepEqual(first.json.customerQuote, reviewed);
    const knownToken = first.json.approvalUrl.split("/").at(-1)!;
    db.quote().private_note = "Changed internal note";
    const start = db.calls.length;
    const second = await send({ reviewed, knownToken }, new Date(NOW.getTime() + 500));
    assert.ok(second.status === 200 && second.json.approvalUrl === first.json.approvalUrl);
    assert.equal(second.json.expiresAt, first.json.expiresAt);
    assert.deepEqual(second.json.customerQuote, reviewed);
    assert.ok(db.calls.slice(start).every(({ sql }) => sql.startsWith("SELECT")));
    assert.ok(db.calls.every(({ params }) => !JSON.stringify(params).includes(knownToken)));
  });

  for (const reason of ["missing", "wrong", "expired"] as const) {
    it(`reissues an unchanged reviewed draft when the cached token is ${reason}`, async () => {
      const { db, reviewed, send } = reviewedDraft();
      const first = await send({ reviewed });
      assert.ok(first.status === 201 && first.json.approvalUrl);
      const token = first.json.approvalUrl.split("/").at(-1);
      const knownToken = reason === "wrong" ? generateApprovalToken() : reason === "missing" ? undefined : token;
      const now = new Date(NOW.getTime() + (reason === "expired" ? 1000 : 500));
      const next = await send({ reviewed, knownToken }, now);
      assert.ok(next.status === 200 && next.json.approvalUrl && next.json.approvalUrl !== first.json.approvalUrl);
      assert.ok(db.tokenHash() === hashApprovalToken(next.json.approvalUrl.split("/").at(-1)!));
      assert.equal(next.json.expiresAt, new Date(now.getTime() + 1000).toISOString());
      assert.ok(!db.calls.some(({ sql }) => sql === UPDATE_DRAFT_SNAPSHOT_SQL));
    });
  }

  it("invalidates the prior link after a recipient, scope, tax or business change", async () => {
    const { db, reviewed, send, sms } = reviewedDraft();
    let prior = await send({ reviewed });
    for (const update of [
      () => { reviewed.customerName = db.quote().customer_name = "Second"; },
      () => { reviewed.customerPhone = db.quote().customer_phone = "+15555550122"; },
      () => { reviewed.exclusions = db.quote().exclusions = "No drywall"; },
      () => { reviewed.clientSentence = db.quote().client_sentence = "Install fixture"; },
      () => { reviewed.vatPercent = db.brand.vat_percent = 9; },
      () => { db.brand.display_name = "New Business"; },
    ]) {
      assert.ok((prior.status === 201 || prior.status === 200) && prior.json.approvalUrl);
      const previous = prior.json.approvalUrl;
      const knownToken = previous.split("/").at(-1);
      const stale = structuredClone(reviewed);
      update();
      if (JSON.stringify(stale) !== JSON.stringify(reviewed)) {
        const start = db.calls.length;
        assert.equal((await send({ reviewed: stale, knownToken })).status, 409);
        assert.ok(db.calls.slice(start).every(({ sql }) => sql.startsWith("SELECT")));
      }
      prior = await send({ reviewed, knownToken });
      assert.ok(prior.status === 200 && prior.json.approvalUrl && prior.json.approvalUrl !== previous);
      assert.ok(db.tokenHash() === hashApprovalToken(prior.json.approvalUrl.split("/").at(-1)!));
      assert.deepEqual(prior.json.customerQuote, reviewed);
    }
    assert.equal(sms.messages.length, 0);
    db.quote().status = "sent";
    const start = db.calls.length;
    assert.equal((await send({ reviewed })).status, 409);
    assert.ok(db.calls.slice(start).every(({ sql }) => sql.startsWith("SELECT")));
  });

  it("throws to roll back a changed snapshot if token rotation updates no row", async () => {
    const { db, reviewed, send, sms } = reviewedDraft();
    assert.equal((await send({ reviewed })).status, 201);
    reviewed.jobTitle = db.quote().job_title = "Revised job";
    const before = db.tokenHash();
    await assert.rejects(sendQuoteForApproval(
      (sql, params) => sql === ROTATE_APPROVAL_TOKEN_SQL ? Promise.resolve({ rows: [] }) : db.queryFn(sql, params),
      {
        quoteId: QUOTE_ID, contractorId: CONTRACTOR_ID, sender: sms.sender, now: NOW,
        publicBaseUrl: "https://quotes.example", ttlMs: 1000, body: { linkOnly: true, reviewed },
      },
    ), /could not be refreshed/);
    assert.ok(db.tokenHash() === before);
    assert.equal(sms.messages.length, 0);
  });

  it("does not refresh a draft snapshot when only a private note changes", async () => {
    const db = createDb({
      quote: quoteRow({ customer_phone: null }),
      lines: [lineRow()],
    });
    const rawToken = generateApprovalToken();
    const args = {
      quoteId: QUOTE_ID,
      contractorId: CONTRACTOR_ID,
      body: { linkOnly: true },
      sender: senderSpy().sender,
      now: NOW,
      publicBaseUrl: "https://quotes.example",
      ttlMs: 1000,
      generateToken: () => rawToken,
    };
    const first = await sendQuoteForApproval(db.queryFn, args);
    assert.equal(first.status, 201);
    const original = String(db.snapshot()?.payload);
    db.lines[0]!.private_note = "a different internal note";
    const second = await sendQuoteForApproval(db.queryFn, args);
    assert.equal(second.status, 409);
    if (second.status === 409) {
      assert.equal(second.json.error, SNAPSHOT_EXISTS_ERROR);
    }
    assert.equal(String(db.snapshot()?.payload), original);
    assert.equal(db.calls.some((call) => call.sql === UPDATE_DRAFT_SNAPSHOT_SQL), false);
    assert.equal(db.calls.filter((call) => call.sql === INSERT_APPROVAL_TOKEN_SQL).length, 1);
  });

  it("does not invent a phone or a snapshot when the quote cannot be sent", async () => {
    const empty = createDb({
      quote: quoteRow(),
      lines: [lineRow({ name: "Keep the tub", option_role: "alt", option_group_id: ROOM_ID })],
    });
    const noLines = await sendQuoteForApproval(empty.queryFn, {
      quoteId: QUOTE_ID,
      contractorId: CONTRACTOR_ID,
      body: {},
      sender: senderSpy().sender,
      now: NOW,
      publicBaseUrl: "http://localhost:3000",
      ttlMs: 1000,
      generateToken: () => generateApprovalToken(),
    });
    assert.equal(noLines.status, 400);
    if (noLines.status === 400) {
      assert.equal(noLines.json.error, SEND_EMPTY_QUOTE_ERROR);
    }
    assert.equal(empty.snapshot(), null);

    for (const status of ["approved", "declined", "expired", "failed_send", "ai_processing"] as const) {
      const db = createDb({ quote: quoteRow({ status }), lines: [lineRow()] });
      const outcome = await sendQuoteForApproval(db.queryFn, {
        quoteId: QUOTE_ID,
        contractorId: CONTRACTOR_ID,
        body: {},
        sender: senderSpy().sender,
        now: NOW,
        publicBaseUrl: "http://localhost:3000",
        ttlMs: 1000,
        generateToken: () => generateApprovalToken(),
      });
      assert.equal(outcome.status, 409, status);
      if (outcome.status === 409) {
        assert.equal(outcome.json.error, QUOTE_NOT_SENDABLE_ERROR);
      }
      assert.equal(db.snapshot(), null);
      assert.equal(db.calls.some((call) => call.sql === INSERT_QUOTE_SNAPSHOT_SQL), false);
    }

    const other = createDb({ quote: quoteRow(), lines: [lineRow()] });
    const missing = await sendQuoteForApproval(other.queryFn, {
      quoteId: QUOTE_ID,
      contractorId: OTHER_ID,
      body: {},
      sender: senderSpy().sender,
      now: NOW,
      publicBaseUrl: "http://localhost:3000",
      ttlMs: 1000,
      generateToken: () => generateApprovalToken(),
    });
    assert.equal(missing.status, 404);
  });

  it("stores a fractional sales-tax percent from a numeric column", async () => {
    const db = createDb({
      quote: quoteRow({ total_cents: 112500 }),
      lines: [lineRow({ unit_price_cents: 112500 })],
      brand: {
        display_name: "Ada Electric",
        trade: "electrical",
        currency_code: "USD",
        vat_percent: 8.25,
        country_code: "US",
      },
    });
    const outcome = await sendQuoteForApproval(db.queryFn, {
      quoteId: QUOTE_ID,
      contractorId: CONTRACTOR_ID,
      body: {},
      sender: senderSpy().sender,
      now: NOW,
      publicBaseUrl: "http://localhost:3000",
      ttlMs: 1000,
      generateToken: () => generateApprovalToken(),
    });
    assert.equal(outcome.status, 201);
    const payload = JSON.parse(String(db.snapshot()?.payload));
    assert.equal(payload.vatPercent, 8.25);
    assert.equal(payload.countryCode, "US");
    assert.equal(payload.currencyCode, "USD");
  });

  it("stores 0 when a US contractor row is missing its tax percent", async () => {
    const db = createDb({
      quote: quoteRow(),
      lines: [lineRow()],
      brand: {
        display_name: "Ada Electric",
        trade: "electrical",
        currency_code: "USD",
        country_code: "US",
      },
    });
    const outcome = await sendQuoteForApproval(db.queryFn, {
      quoteId: QUOTE_ID,
      contractorId: CONTRACTOR_ID,
      body: {},
      sender: senderSpy().sender,
      now: NOW,
      publicBaseUrl: "http://localhost:3000",
      ttlMs: 1000,
      generateToken: () => generateApprovalToken(),
    });
    assert.equal(outcome.status, 201);
    const payload = JSON.parse(String(db.snapshot()?.payload));
    assert.equal(payload.vatPercent, 0);
  });

  it("keeps Israel VAT when the stored percent is 18", async () => {
    const db = createDb({
      quote: quoteRow(),
      lines: [lineRow()],
      brand: {
        display_name: "Noa",
        trade: "electrical",
        currency_code: "ILS",
        vat_percent: 18,
        country_code: "IL",
      },
    });
    const outcome = await sendQuoteForApproval(db.queryFn, {
      quoteId: QUOTE_ID,
      contractorId: CONTRACTOR_ID,
      body: {},
      sender: senderSpy().sender,
      now: NOW,
      publicBaseUrl: "http://localhost:3000",
      ttlMs: 1000,
      generateToken: () => generateApprovalToken(),
    });
    assert.equal(outcome.status, 201);
    const payload = JSON.parse(String(db.snapshot()?.payload));
    assert.equal(payload.vatPercent, 18);
    assert.equal(payload.countryCode, "IL");
  });

  it("includes the approval URL only for the dry-run sender", () => {
    const json = sendQuoteJson({
      quoteId: QUOTE_ID,
      sentAt: NOW,
      expiresAt: new Date("2026-10-07T12:00:00.000Z"),
      approvalUrl: "http://localhost:3000/q/token",
      smsMode: "dry-run",
    });
    assert.equal(json.approvalUrl, "http://localhost:3000/q/token");
    assert.equal(json.sms.mode, "dry-run");
  });

  it("is mounted as an authenticated route and the public page is mounted at /q", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const quotes = readFileSync(path.join(here, "../routes/quotes-router.ts"), "utf8");
    const wiring = readFileSync(path.join(here, "../routes/quotes.ts"), "utf8");
    const index = readFileSync(path.join(here, "../index.ts"), "utf8");
    assert.match(quotes, /router\.post\("\/:id\/send", authenticate/);
    assert.match(quotes, /authenticate \?\? authenticateToken/);
    assert.match(quotes, /resolveSmsSender\(process\.env\["SMS_SENDER"\]\)/);
    assert.match(wiring, /createQuotesRouter\(/);
    assert.match(index, /app\.use\("\/quotes", quotesRouter\)/);
    assert.match(index, /app\.use\("\/q", approvalRouter\)/);
  });
});
