import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  APPROVAL_UPDATED_MESSAGE,
  MARK_QUOTE_APPROVED_SQL,
  MARK_QUOTE_DECLINED_SQL,
  SELECT_APPROVAL_FOR_UPDATE_SQL,
  SELECT_APPROVAL_LINES_SQL,
  SELECT_APPROVAL_QUOTE_SQL,
  SELECT_APPROVAL_SQL,
  approvalHttpResult,
  classifyApprovalRow,
  decideApproval,
  parseSnapshotPayload,
  renderExpiredPage,
  renderNotFoundPage,
  renderUpdatedPage,
} from "./approval-page.js";
import { generateApprovalToken, hashApprovalToken } from "./approval-token.js";
import { approvalSeenMoney } from "./customer-payload.js";
import type { SnapshotQueryFn } from "./quote-snapshot.js";

const QUOTE_ID = "11111111-1111-4111-8111-111111111111";
const SECRET = "subcontractor check — do not tell the client";
const PHONE = "+15555550999";
const NOW = new Date("2026-10-04T23:04:00.000Z");
const FUTURE = new Date("2026-10-07T23:04:00.000Z");
const PAST = new Date("2026-10-01T00:00:00.000Z");

function payload(overrides: Record<string, unknown> = {}) {
  return {
    customerPhone: PHONE,
    totalCents: 25000,
    clientSentence: "Do not include <script>alert(2)</script>",
    privateNote: SECRET,
    lineItems: [
      {
        name: `Faucet "><script>alert(1)</script>`,
        quantity: 1,
        unitPriceCents: 25000,
        unit: "each",
        roomName: "Kitchen <b>",
      },
      {
        name: "Quartz countertop",
        quantity: 12,
        unitPriceCents: null,
        unit: "foot",
        roomName: null,
      },
    ],
    ...overrides,
  };
}

type Stored = {
  tokenHash: string;
  expires_at: Date;
  quote_id: string;
  payload: unknown;
  contractor_display_name: string | null;
  contractor_trade: string | null;
  status: string;
  approved_at: Date | null;
  declined_at: Date | null;
  sent_at?: Date | null;
  liveUnitPriceCents?: number;
  /** When set, live lines/total differ from the snapshot. */
  liveTotalCents?: number;
};

/** Mirrors MARK_QUOTE_* WHERE: decided and expired rows do not flip. */
function canRecordDecision(status: string): boolean {
  return status !== "approved" && status !== "declined" && status !== "expired";
}

const LIVE_ROOM_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function liveRowsForCompare(row: Stored, sql: string): { rows: unknown[] } {
  if (row.liveTotalCents != null) {
    if (sql === SELECT_APPROVAL_QUOTE_SQL) {
      return {
        rows: [{
          customer_phone: null,
          customer_name: null,
          total_cents: row.liveTotalCents,
          client_sentence: null,
          exclusions: null,
          private_note: null,
          rooms: [],
        }],
      };
    }
    return {
      rows: [{
        id: "line-live",
        quote_id: row.quote_id,
        name: "Edited faucet",
        quantity: 1,
        unit_price_cents: row.liveTotalCents,
        created_at: NOW,
        confidence: null,
        catalog_item_id: null,
        unit: "each",
        private_note: null,
        price_source: null,
        option_group_id: null,
        option_role: null,
        room_id: null,
        client_id: null,
      }],
    };
  }
  const issued = parseSnapshotPayload(row.payload);
  const rooms: Array<{ id: string; name: string }> = [];
  const lines = (issued?.lineItems ?? []).map((item, index) => {
    let roomId: string | null = null;
    if (item.roomName) {
      const existing = rooms.find((room) => room.name === item.roomName);
      roomId = existing?.id ?? LIVE_ROOM_ID;
      if (!existing) rooms.push({ id: roomId, name: item.roomName });
    }
    return {
      id: `line-${index}`,
      quote_id: row.quote_id,
      name: item.name,
      quantity: item.quantity,
      unit_price_cents: item.unitPriceCents ?? 0,
      created_at: new Date(NOW.getTime() + index),
      confidence: null,
      catalog_item_id: null,
      unit: item.unit,
      private_note: null,
      price_source: null,
      option_group_id: null,
      option_role: null,
      room_id: roomId,
      client_id: null,
    };
  });
  if (sql === SELECT_APPROVAL_QUOTE_SQL) {
    return {
      rows: [{
        customer_phone: issued?.customerPhone ?? null,
        customer_name: issued?.customerName ?? null,
        job_title: issued?.jobTitle ?? null,
        currency_code: issued?.currencyCode,
        vat_percent: issued?.vatPercent,
        country_code: issued?.countryCode,
        display_name: row.contractor_display_name,
        trade: row.contractor_trade,
        total_cents: issued?.totalCents ?? 0,
        client_sentence: issued?.clientSentence ?? null,
        exclusions: issued?.exclusions ?? null,
        private_note: null,
        rooms,
      }],
    };
  }
  return { rows: lines };
}

function createApprovalDb(stored: Stored) {
  const calls: string[] = [];
  let row = { ...stored };
  const queryFn: SnapshotQueryFn = async (sql, params = []) => {
    calls.push(sql);
    if (/UPDATE\s+quote_snapshots/i.test(sql)) {
      throw new Error(`unexpected write: ${sql}`);
    }
    if (/(INSERT|UPDATE|DELETE)\s/i.test(sql) && sql.includes("quote_line_items")) {
      throw new Error(`unexpected write: ${sql}`);
    }
    if (sql === SELECT_APPROVAL_QUOTE_SQL || sql === SELECT_APPROVAL_LINES_SQL) {
      return liveRowsForCompare(row, sql);
    }
    if (sql.includes("FROM quote_approval_tokens")) {
      if (params[0] !== row.tokenHash) {
        return { rows: [] };
      }
      return {
        rows: [{
          expires_at: row.expires_at,
          quote_id: row.quote_id,
          payload: row.payload,
          contractor_display_name: row.contractor_display_name,
          contractor_trade: row.contractor_trade,
          status: row.status,
          approved_at: row.approved_at,
          declined_at: row.declined_at,
          sent_at: row.sent_at ?? null,
          liveUnitPriceCents: 99999,
        }],
      };
    }
    if (sql === MARK_QUOTE_APPROVED_SQL) {
      if (!canRecordDecision(row.status)) {
        return { rows: [] };
      }
      const at = params[1] as Date;
      row = {
        ...row,
        status: "approved",
        approved_at: row.approved_at ?? at,
        sent_at: row.sent_at ?? at,
      };
      return { rows: [{ approved_at: row.approved_at }] };
    }
    if (sql === MARK_QUOTE_DECLINED_SQL) {
      if (!canRecordDecision(row.status)) {
        return { rows: [] };
      }
      const at = params[1] as Date;
      row = {
        ...row,
        status: "declined",
        declined_at: row.declined_at ?? at,
        sent_at: row.sent_at ?? at,
      };
      return { rows: [{ declined_at: row.declined_at }] };
    }
    throw new Error(`unexpected sql: ${sql}`);
  };
  return {
    queryFn,
    calls,
    row: () => row,
  };
}

describe("approval page rendering", () => {
  it("renders the snapshot, escapes output, and leaves blanks blank", async () => {
    const token = generateApprovalToken();
    const db = createApprovalDb({
      tokenHash: hashApprovalToken(token),
      expires_at: FUTURE,
      quote_id: QUOTE_ID,
      payload: payload({ totalCents: 180000 }),
      contractor_display_name: "Sam & Sons <b>",
      contractor_trade: "plumbing",
      status: "sent",
      approved_at: null,
      declined_at: null,
    });
    const result = await approvalHttpResult({
      token,
      queryFn: db.queryFn,
      now: NOW,
    });
    assert.equal(result.status, 200);
    assert.match(result.html, /Sam &amp; Sons &lt;b&gt;/);
    assert.match(result.html, /Plumbing/);
    assert.match(result.html, /Kitchen &lt;b&gt;/);
    assert.match(result.html, /Faucet &quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(result.html, /&lt;script&gt;alert\(2\)&lt;\/script&gt;/);
    assert.equal(result.html.toLowerCase().includes("<script"), false);
    assert.equal(result.html.includes(SECRET), false);
    assert.equal(result.html.includes(PHONE), false);
    assert.equal(result.html.match(/name="seen" value="[0-9a-f]{64}"/g)?.length, 2);
    assert.equal(result.html.includes("$999.99"), false);
    assert.equal(result.html.includes("$0.00"), false);
    assert.match(result.html, /\$250\.00/);
    assert.match(result.html, /\$1,800\.00/);
    assert.match(result.html, /Quartz Countertop/);
    assert.match(result.html, />Approve</);
    assert.match(result.html, />Decline</);
    assert.match(result.html, /name="viewport"/);
    assert.equal(SELECT_APPROVAL_SQL.includes("quote_line_items"), false);
    assert.equal(SELECT_APPROVAL_SQL.includes("contractors"), false);
    assert.match(SELECT_APPROVAL_SQL, /s\.payload/);
  });

  it("uses one not-found page for unknown and malformed tokens", async () => {
    let queries = 0;
    const queryFn: SnapshotQueryFn = async () => {
      queries += 1;
      return { rows: [] };
    };
    const unknown = await approvalHttpResult({
      token: generateApprovalToken(),
      queryFn,
      now: NOW,
    });
    const malformed = await approvalHttpResult({
      token: "<script>alert(1)</script>",
      queryFn,
      now: NOW,
    });
    const short = await approvalHttpResult({
      token: "abc",
      queryFn,
      now: NOW,
    });
    const huge = await approvalHttpResult({
      token: "a".repeat(300),
      queryFn,
      now: NOW,
    });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.html, malformed.html);
    assert.equal(unknown.html, short.html);
    assert.equal(unknown.html, huge.html);
    assert.equal(unknown.html, renderNotFoundPage());
    assert.equal(unknown.html.includes("<script"), false);
    assert.equal(unknown.html.includes("alert(1)"), false);
    assert.equal(unknown.html.includes("invalid"), false);
    assert.equal(unknown.html.includes("malformed"), false);
    assert.notEqual(unknown.html, renderExpiredPage());
    assert.equal(queries, 1);
  });

  it("shows a neutral expired page for a past token and does not approve it", async () => {
    const token = generateApprovalToken();
    const db = createApprovalDb({
      tokenHash: hashApprovalToken(token),
      expires_at: PAST,
      quote_id: QUOTE_ID,
      payload: payload(),
      contractor_display_name: "Sam",
      contractor_trade: "electrical",
      status: "sent",
      approved_at: null,
      declined_at: null,
    });
    const viewed = await approvalHttpResult({ token, queryFn: db.queryFn, now: NOW });
    assert.equal(viewed.status, 200);
    assert.equal(viewed.html, renderExpiredPage());
    assert.match(viewed.html, /This quote has expired/);
    assert.equal(/error/i.test(viewed.html), false);
    assert.equal(viewed.html.includes("Faucet"), false);
    assert.equal(viewed.html.includes("Internal server error"), false);

    const tapped = await approvalHttpResult({
      token,
      action: "approve",
      queryFn: db.queryFn,
      now: NOW,
    });
    assert.equal(tapped.html, renderExpiredPage());
    assert.equal(tapped.status, 200);
    assert.equal(db.calls.some((sql) => sql === MARK_QUOTE_APPROVED_SQL), false);
    assert.equal(db.row().status, "sent");
  });

  it("treats an already-expired status the same way, and keeps a recorded approval", () => {
    const token = generateApprovalToken();
    const base = {
      expires_at: PAST,
      quote_id: QUOTE_ID,
      payload: payload(),
      contractor_display_name: "Sam",
      contractor_trade: null,
      approved_at: NOW,
      declined_at: null,
    };
    const expired = classifyApprovalRow(
      { ...base, status: "expired", approved_at: null },
      NOW,
      token,
    );
    assert.equal(expired.kind, "expired");
    const stillApproved = classifyApprovalRow(
      { ...base, status: "approved" },
      NOW,
      token,
    );
    assert.equal(stillApproved.kind, "approved");
  });
});

describe("decideApproval", () => {
  it("records the first approval timestamp and ignores a later decline or second tap", async () => {
    const token = generateApprovalToken();
    const issuedPayload = payload({ clientSentence: null, lineItems: payload().lineItems });
    const seen = approvalSeenMoney(issuedPayload);
    const db = createApprovalDb({
      tokenHash: hashApprovalToken(token),
      expires_at: FUTURE,
      quote_id: QUOTE_ID,
      payload: issuedPayload,
      contractor_display_name: "Sam",
      contractor_trade: "hvac",
      status: "sent",
      approved_at: null,
      declined_at: null,
    });

    const approved = await decideApproval(db.queryFn, token, "approve", NOW, seen);
    assert.equal(approved.kind, "approved");
    if (approved.kind !== "approved") return;
    assert.equal(approved.decidedAt, "4 Oct 2026, 23:04 UTC");
    assert.equal(db.row().status, "approved");
    assert.equal(db.row().approved_at?.toISOString(), NOW.toISOString());
    const repeat = await approvalHttpResult({
      token,
      action: "decline",
      queryFn: db.queryFn,
      now: new Date("2026-10-05T01:00:00.000Z"),
    });
    assert.equal(repeat.status, 409);
    const approvedHtml = repeat.html;
    assert.match(approvedHtml, /You approved this quote\./);
    assert.match(approvedHtml, /4 Oct 2026, 23:04 UTC/);
    assert.equal(approvedHtml.includes("You declined this quote"), false);
    assert.equal(approvedHtml.includes(">Approve<"), false);
    assert.equal(approvedHtml.includes(">Decline<"), false);
    assert.equal(db.row().status, "approved");
    assert.equal(db.row().approved_at?.toISOString(), NOW.toISOString());
    assert.equal(db.calls.filter((sql) => sql === MARK_QUOTE_APPROVED_SQL).length, 1);
    assert.equal(db.calls.filter((sql) => sql === MARK_QUOTE_DECLINED_SQL).length, 0);
    assert.match(approvedHtml, /HVAC/);
    assert.match(approvedHtml, /\$250\.00/);
  });

  it("does not flip a decline into an approval", async () => {
    const token = generateApprovalToken();
    const issuedPayload = payload();
    const seen = approvalSeenMoney(issuedPayload);
    const db = createApprovalDb({
      tokenHash: hashApprovalToken(token),
      expires_at: FUTURE,
      quote_id: QUOTE_ID,
      payload: issuedPayload,
      contractor_display_name: "Sam",
      contractor_trade: "electrical",
      status: "sent",
      approved_at: null,
      declined_at: null,
    });
    const declined = await decideApproval(db.queryFn, token, "decline", NOW, seen);
    assert.equal(declined.kind, "declined");
    const again = await decideApproval(
      db.queryFn,
      token,
      "approve",
      new Date("2026-10-05T01:00:00.000Z"),
    );
    assert.equal(again.kind, "declined");
    if (again.kind !== "declined") return;
    assert.equal(again.decidedAt, "4 Oct 2026, 23:04 UTC");
    assert.equal(db.row().status, "declined");
    assert.equal(db.calls.filter((sql) => sql === MARK_QUOTE_APPROVED_SQL).length, 0);
    assert.equal(db.calls.filter((sql) => sql === MARK_QUOTE_DECLINED_SQL).length, 1);
    const repeat = await approvalHttpResult({
      token,
      action: "approve",
      queryFn: db.queryFn,
      now: NOW,
    });
    assert.equal(repeat.status, 409);
    const html = repeat.html;
    assert.match(html, /You declined this quote\./);
    assert.equal(html.includes("You approved this quote"), false);
  });

  it("returns 409 for a repeat POST and 200 for GET, without changing the decision", async () => {
    const token = generateApprovalToken();
    const issuedPayload = payload();
    const seen = approvalSeenMoney(issuedPayload);
    const db = createApprovalDb({
      tokenHash: hashApprovalToken(token),
      expires_at: FUTURE,
      quote_id: QUOTE_ID,
      payload: issuedPayload,
      contractor_display_name: "Sam",
      contractor_trade: "electrical",
      status: "sent",
      approved_at: null,
      declined_at: null,
    });
    const later = new Date("2026-10-05T01:00:00.000Z");

    const decided = await approvalHttpResult({
      token,
      action: "decline",
      seen,
      queryFn: db.queryFn,
      now: NOW,
    });
    assert.equal(decided.status, 200);
    assert.match(decided.html, /You declined this quote\./);
    assert.match(decided.html, /4 Oct 2026, 23:04 UTC/);

    const viewed = await approvalHttpResult({
      token,
      queryFn: db.queryFn,
      now: later,
    });
    assert.equal(viewed.status, 200);
    assert.equal(viewed.html, decided.html);

    const opposite = await approvalHttpResult({
      token,
      action: "approve",
      queryFn: db.queryFn,
      now: later,
    });
    const same = await approvalHttpResult({
      token,
      action: "decline",
      queryFn: db.queryFn,
      now: later,
    });
    assert.equal(opposite.status, 409);
    assert.equal(same.status, 409);
    assert.equal(opposite.html, decided.html);
    assert.equal(same.html, decided.html);
    assert.equal(opposite.html.includes(">Approve<"), false);
    assert.equal(opposite.html.includes(">Decline<"), false);
    assert.equal(db.row().status, "declined");
    assert.equal(db.row().approved_at, null);
    assert.equal(db.row().declined_at?.toISOString(), NOW.toISOString());
    assert.equal(db.calls.filter((sql) => sql === MARK_QUOTE_DECLINED_SQL).length, 1);
    assert.equal(db.calls.filter((sql) => sql === MARK_QUOTE_APPROVED_SQL).length, 0);
  });

  it("lets one of two overlapping taps win and shows that same decision to both", async () => {
    const token = generateApprovalToken();
    const issuedPayload = payload();
    const seen = approvalSeenMoney(issuedPayload);
    const db = createApprovalDb({
      tokenHash: hashApprovalToken(token),
      expires_at: FUTURE,
      quote_id: QUOTE_ID,
      payload: issuedPayload,
      contractor_display_name: "Sam",
      contractor_trade: "plumbing",
      status: "sent",
      approved_at: null,
      declined_at: null,
    });
    let lockedReads = 0;
    let releaseReads: () => void = () => {};
    const bothRead = new Promise<void>((resolve) => {
      releaseReads = resolve;
    });
    const queryFn: SnapshotQueryFn = async (sql, params) => {
      const lockedRead = sql.includes("FOR UPDATE");
      const result = await db.queryFn(sql, params);
      if (lockedRead) {
        lockedReads += 1;
        if (lockedReads === 2) releaseReads();
        await bothRead;
      }
      return result;
    };

    const [left, right] = await Promise.all([
      decideApproval(queryFn, token, "approve", NOW, seen),
      decideApproval(queryFn, token, "decline", NOW, seen),
    ]);

    assert.equal(lockedReads, 2);
    const winner = db.row().status;
    assert.ok(winner === "approved" || winner === "declined");
    assert.equal(left.kind, winner);
    assert.equal(right.kind, winner);
    const already = [left, right].filter(
      (view) =>
        (view.kind === "approved" || view.kind === "declined") && view.alreadyDecided === true,
    );
    assert.equal(already.length, 1);
    const stamps = [db.row().approved_at, db.row().declined_at].filter((value) => value != null);
    assert.equal(stamps.length, 1);
    assert.equal(stamps[0]?.toISOString(), NOW.toISOString());
    assert.equal(db.calls.some((sql) => /UPDATE\s+quote_snapshots/i.test(sql)), false);
    assert.equal(db.calls.filter((sql) => sql === MARK_QUOTE_APPROVED_SQL).length, 1);
    assert.equal(db.calls.filter((sql) => sql === MARK_QUOTE_DECLINED_SQL).length, 1);
  });
});

describe("draft approval links", () => {
  const OPEN_STATUSES = [
    "draft_local",
    "draft_queued",
    "ai_failed",
    "ai_processing",
    "sent",
    "failed_send",
  ];

  function completeDraftPayload() {
    return payload({ lineItems: payload().lineItems.slice(0, 1), currencyCode: "USD", countryCode: "US", vatPercent: 0 });
  }

  function draftDb(token: string, status: string, sentAt: Date | null = null) {
    return createApprovalDb({
      tokenHash: hashApprovalToken(token),
      expires_at: FUTURE,
      quote_id: QUOTE_ID,
      payload: completeDraftPayload(),
      contractor_display_name: "Sam",
      contractor_trade: "plumbing",
      status,
      approved_at: null,
      declined_at: null,
      sent_at: sentAt,
    });
  }

  it("requires the exact seen version on open decisions, including sent quotes", async () => {
    for (const status of ["draft_local", "sent"]) {
      const token = generateApprovalToken();
      const db = draftDb(token, status);
      const seen = approvalSeenMoney(completeDraftPayload());
      for (const action of ["approve", "decline"] as const) {
        for (const invalid of [undefined, "", 123, [seen, seen], "old version", "0".repeat(64)]) {
          const result = await approvalHttpResult({
            token, action, now: NOW, queryFn: db.queryFn, seen: invalid as string | undefined,
          });
          assert.equal(result.status, 409);
          assert.ok(result.html === renderUpdatedPage());
        }
      }
      assert.equal(db.row().status, status);
      assert.ok(db.calls.every((sql) => sql.startsWith("SELECT")));
    }
  });

  it("rechecks the token after waiting for the quote lock", async () => {
    const token = generateApprovalToken();
    const db = draftDb(token, "draft_local");
    let locked = false;
    const queryFn: SnapshotQueryFn = async (sql, params) => {
      if (sql === SELECT_APPROVAL_FOR_UPDATE_SQL) locked = true;
      if (locked && sql === SELECT_APPROVAL_SQL) return { rows: [] };
      return db.queryFn(sql, params);
    };
    const result = await approvalHttpResult({
      token, queryFn, action: "approve", now: NOW, seen: approvalSeenMoney(completeDraftPayload()),
    });
    assert.equal(result.status, 404);
    assert.ok(result.html === renderNotFoundPage());
    assert.equal(db.row().status, "draft_local");
    assert.ok(db.calls.every((sql) => sql.startsWith("SELECT")));
  });

  it("blocks an unchanged total after a recipient, scope, brand or tax change", async () => {
    for (const edit of [
      { customer_name: "Sam" }, { customer_phone: null }, { job_title: "New job" },
      { client_sentence: "More work" }, { exclusions: "Disposal" },
      { currency_code: "ILS" }, { country_code: "IL" }, { vat_percent: "8.250" },
      { display_name: "New business" }, { trade: "electrical" },
    ]) {
      const token = generateApprovalToken();
      const db = draftDb(token, "draft_local");
      const queryFn: SnapshotQueryFn = async (sql, params) => {
        const result = await db.queryFn(sql, params);
        if (sql !== SELECT_APPROVAL_QUOTE_SQL) return result;
        return { rows: [{ ...(result.rows[0] as object), ...edit }] };
      };
      const args = { token, queryFn, now: NOW };
      const page = await approvalHttpResult(args);
      assert.ok(page.html === renderUpdatedPage(), Object.keys(edit)[0]);
      for (const action of ["approve", "decline"] as const) {
        const result = await approvalHttpResult({ ...args, action, seen: approvalSeenMoney(completeDraftPayload()) });
        assert.equal(result.status, 409);
        assert.ok(result.html === renderUpdatedPage());
      }
      assert.ok(db.calls.every((sql) => sql.startsWith("SELECT")));
    }
  });

  it("serves an issued token for drafts and other open statuses", async () => {
    assert.match(MARK_QUOTE_APPROVED_SQL, /sent_at = COALESCE\(sent_at, \$2\)/);
    assert.match(MARK_QUOTE_DECLINED_SQL, /sent_at = COALESCE\(sent_at, \$2\)/);
    assert.match(MARK_QUOTE_APPROVED_SQL, /status NOT IN \('approved', 'declined', 'expired'\)/);
    assert.match(MARK_QUOTE_DECLINED_SQL, /status NOT IN \('approved', 'declined', 'expired'\)/);
    assert.equal(MARK_QUOTE_APPROVED_SQL.includes("quote_line_items"), false);
    assert.equal(MARK_QUOTE_APPROVED_SQL.includes("quote_snapshots"), false);
    assert.equal(SELECT_APPROVAL_SQL.includes("quote_line_items"), false);

    for (const status of OPEN_STATUSES) {
      const token = generateApprovalToken();
      const db = draftDb(token, status);
      const viewed = await approvalHttpResult({ token, queryFn: db.queryFn, now: NOW });
      assert.equal(viewed.status, 200, status);
      assert.match(viewed.html, />Approve</);
      assert.match(viewed.html, />Decline</);
      assert.match(viewed.html, /\$250\.00/);
      assert.equal(viewed.html.includes("$999.99"), false, status);
      assert.equal(db.row().status, status);
      assert.equal(db.calls.some((sql) => sql === MARK_QUOTE_APPROVED_SQL), false);
    }
  });

  for (const example of [
    { reason: "a missing price", status: "draft_local", issued: payload() },
    {
      reason: "a zero price",
      status: "draft_queued",
      issued: payload({
        lineItems: payload().lineItems.map((line) => ({ ...line, unitPriceCents: line.unitPriceCents ?? 0 })),
      }),
    },
    { reason: "no items", status: "draft_local", issued: payload({ lineItems: [], totalCents: 0 }) },
    {
      reason: "a legacy draft with a corrected half-cent line", status: "draft_local",
      issued: payload({ totalCents: 793, vatPercent: 0, lineItems: [
        { name: "Labor", quantity: 0.69, unitPriceCents: 1150 },
      ] }),
    },
    {
      reason: "a legacy draft whose tax differed in the PDF", status: "draft_local",
      issued: payload({ totalCents: 10250, vatPercent: 8.2, lineItems: [
        { name: "Labor", quantity: 1, unitPriceCents: 10250 },
      ] }),
    },
    { reason: "a price removed after issue", status: "draft_queued", issued: completeDraftPayload(), liveTotalCents: 0 },
  ]) {
    it(`hides the draft and blocks both decisions for ${example.reason}`, async () => {
      const token = generateApprovalToken();
      const db = createApprovalDb({
        tokenHash: hashApprovalToken(token),
        expires_at: FUTURE,
        quote_id: QUOTE_ID,
        payload: example.issued,
        contractor_display_name: "Sam",
        contractor_trade: "plumbing",
        status: example.status,
        approved_at: null,
        declined_at: null,
        sent_at: null,
        liveTotalCents: example.liveTotalCents,
      });
      const issued = parseSnapshotPayload(example.issued);
      assert.ok(issued);
      const args = { token, queryFn: db.queryFn, now: NOW };
      const viewed = await approvalHttpResult(args);
      assert.equal(viewed.status, 200);
      assert.ok(viewed.html === renderUpdatedPage());
      for (const action of ["approve", "decline"] as const) {
        const result = await approvalHttpResult({ ...args, action, seen: approvalSeenMoney(issued) });
        assert.equal(result.status, 409);
        assert.ok(result.html === renderUpdatedPage());
      }
      assert.ok(db.calls.every((sql) => sql.startsWith("SELECT")));
      assert.equal(db.row().status, example.status);
      assert.equal(db.row().sent_at, null);
      assert.equal(db.row().approved_at, null);
      assert.equal(db.row().declined_at, null);
    });
  }

  it("shows a notice and refuses a decision when a draft no longer matches the snapshot", async () => {
    const token = generateApprovalToken();
    const db = createApprovalDb({
      tokenHash: hashApprovalToken(token),
      expires_at: FUTURE,
      quote_id: QUOTE_ID,
      payload: completeDraftPayload(),
      contractor_display_name: "Sam",
      contractor_trade: "plumbing",
      status: "draft_local",
      approved_at: null,
      declined_at: null,
      sent_at: null,
      liveTotalCents: 99999,
    });
    const viewed = await approvalHttpResult({ token, queryFn: db.queryFn, now: NOW });
    assert.equal(viewed.status, 200);
    assert.equal(viewed.html, renderUpdatedPage());
    assert.match(viewed.html, /This quote was updated, ask your contractor for the latest version/);
    assert.equal(viewed.html.includes(APPROVAL_UPDATED_MESSAGE), true);
    assert.equal(viewed.html.includes(">Approve<"), false);
    assert.equal(viewed.html.includes(">Decline<"), false);
    assert.equal(viewed.html.includes("$250.00"), false);
    assert.equal(viewed.html.includes("$999.99"), false);
    assert.equal(db.calls.includes(SELECT_APPROVAL_LINES_SQL), true);

    const tapped = await approvalHttpResult({
      token,
      action: "approve",
      queryFn: db.queryFn,
      now: NOW,
    });
    assert.equal(tapped.status, 409);
    assert.equal(tapped.html, viewed.html);
    const declined = await approvalHttpResult({
      token,
      action: "decline",
      queryFn: db.queryFn,
      now: NOW,
    });
    assert.equal(declined.status, 409);
    assert.equal(db.row().status, "draft_local");
    assert.equal(db.row().sent_at, null);
    assert.equal(db.row().approved_at, null);
    assert.equal(db.calls.includes(MARK_QUOTE_APPROVED_SQL), false);
    assert.equal(db.calls.includes(MARK_QUOTE_DECLINED_SQL), false);
    assert.equal(db.calls.some((sql) => /UPDATE\s+quote_snapshots/i.test(sql)), false);
  });

  it("keeps a sent quote on the snapshot when live lines differ", async () => {
    const token = generateApprovalToken();
    const db = createApprovalDb({
      tokenHash: hashApprovalToken(token),
      expires_at: FUTURE,
      quote_id: QUOTE_ID,
      payload: payload(),
      contractor_display_name: "Sam",
      contractor_trade: "plumbing",
      status: "sent",
      approved_at: null,
      declined_at: null,
      sent_at: NOW,
      liveTotalCents: 99999,
    });
    const viewed = await approvalHttpResult({ token, queryFn: db.queryFn, now: NOW });
    assert.equal(viewed.status, 200);
    assert.match(viewed.html, />Approve</);
    assert.match(viewed.html, /\$250\.00/);
    assert.equal(viewed.html.includes(APPROVAL_UPDATED_MESSAGE), false);
    assert.equal(viewed.html.includes("$999.99"), false);
    assert.equal(db.calls.includes(SELECT_APPROVAL_LINES_SQL), false);
    assert.equal(db.calls.includes(SELECT_APPROVAL_QUOTE_SQL), false);
  });

  it("approves a draft, stamps sent_at once, and keeps a repeat tap at 409", async () => {
    const token = generateApprovalToken();
    const db = draftDb(token, "draft_local");
    const seen = approvalSeenMoney(completeDraftPayload());
    const approved = await approvalHttpResult({
      token,
      action: "approve",
      seen,
      queryFn: db.queryFn,
      now: NOW,
    });
    assert.equal(approved.status, 200);
    assert.match(approved.html, /You approved this quote\./);
    assert.match(approved.html, /\$250\.00/);
    assert.equal(approved.html.includes(">Approve<"), false);
    assert.equal(db.row().status, "approved");
    assert.equal(db.row().approved_at?.toISOString(), NOW.toISOString());
    assert.equal(db.row().sent_at?.toISOString(), NOW.toISOString());
    assert.equal(db.row().declined_at, null);
    assert.equal(db.calls.some((sql) => /UPDATE\s+quote_snapshots/i.test(sql)), false);
    assert.equal(db.calls.includes(SELECT_APPROVAL_LINES_SQL), true);
    assert.equal(
      db.calls.some((sql) => /(INSERT|UPDATE|DELETE)/i.test(sql) && sql.includes("quote_line_items")),
      false,
    );

    const later = new Date("2026-10-05T01:00:00.000Z");
    const again = await approvalHttpResult({
      token,
      action: "decline",
      queryFn: db.queryFn,
      now: later,
    });
    assert.equal(again.status, 409);
    assert.match(again.html, /You approved this quote\./);
    assert.equal(again.html.includes("You declined this quote"), false);
    assert.equal(db.row().status, "approved");
    assert.equal(db.row().sent_at?.toISOString(), NOW.toISOString());
    assert.equal(db.row().approved_at?.toISOString(), NOW.toISOString());

    const viewed = await approvalHttpResult({ token, queryFn: db.queryFn, now: later });
    assert.equal(viewed.status, 200);
    assert.equal(viewed.html, again.html);
  });

  it("declines a draft and does not rewrite an existing sent_at on a sent quote", async () => {
    const draftToken = generateApprovalToken();
    const draft = draftDb(draftToken, "draft_queued");
    const seen = approvalSeenMoney(completeDraftPayload());
    const declined = await approvalHttpResult({
      token: draftToken,
      action: "decline",
      seen,
      queryFn: draft.queryFn,
      now: NOW,
    });
    assert.equal(declined.status, 200);
    assert.match(declined.html, /You declined this quote\./);
    assert.equal(draft.row().status, "declined");
    assert.equal(draft.row().declined_at?.toISOString(), NOW.toISOString());
    assert.equal(draft.row().sent_at?.toISOString(), NOW.toISOString());
    assert.equal(draft.row().approved_at, null);

    const repeat = await approvalHttpResult({
      token: draftToken,
      action: "approve",
      queryFn: draft.queryFn,
      now: new Date("2026-10-05T01:00:00.000Z"),
    });
    assert.equal(repeat.status, 409);
    assert.equal(draft.row().status, "declined");
    assert.equal(draft.row().sent_at?.toISOString(), NOW.toISOString());

    const alreadySent = new Date("2026-10-02T12:00:00.000Z");
    const sentToken = generateApprovalToken();
    const sent = draftDb(sentToken, "sent", alreadySent);
    const approved = await decideApproval(sent.queryFn, sentToken, "approve", NOW, seen);
    assert.equal(approved.kind, "approved");
    assert.equal(sent.row().status, "approved");
    assert.equal(sent.row().sent_at?.toISOString(), alreadySent.toISOString());
    assert.equal(sent.row().approved_at?.toISOString(), NOW.toISOString());
  });

  it("keeps an expired draft closed and an unknown token at 404", async () => {
    const token = generateApprovalToken();
    const db = createApprovalDb({
      tokenHash: hashApprovalToken(token),
      expires_at: PAST,
      quote_id: QUOTE_ID,
      payload: payload(),
      contractor_display_name: "Sam",
      contractor_trade: "plumbing",
      status: "draft_local",
      approved_at: null,
      declined_at: null,
      sent_at: null,
    });
    const viewed = await approvalHttpResult({ token, queryFn: db.queryFn, now: NOW });
    assert.equal(viewed.status, 200);
    assert.equal(viewed.html, renderExpiredPage());
    const tapped = await approvalHttpResult({
      token,
      action: "approve",
      queryFn: db.queryFn,
      now: NOW,
    });
    assert.equal(tapped.status, 200);
    assert.equal(tapped.html, renderExpiredPage());
    assert.equal(db.row().status, "draft_local");
    assert.equal(db.row().sent_at, null);
    assert.equal(db.calls.some((sql) => sql === MARK_QUOTE_APPROVED_SQL), false);

    const missing = await approvalHttpResult({
      token: generateApprovalToken(),
      queryFn: db.queryFn,
      now: NOW,
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.html, renderNotFoundPage());
    assert.equal(db.row().status, "draft_local");
  });
});

describe("approval page PDF v1 parity", () => {
  it("rounds fractional quantity line totals, renders jobTitle, TBD disclaimer, and print CSS", async () => {
    const token = generateApprovalToken();
    const db = createApprovalDb({
      tokenHash: hashApprovalToken(token),
      expires_at: FUTURE,
      quote_id: QUOTE_ID,
      payload: payload({
        customerName: "Jordan Miller",
        jobTitle: "Kitchen remodel phase 1",
        totalCents: 500,
        lineItems: [
          {
            name: "Copper pipe",
            quantity: 1.5,
            unitPriceCents: 333,
            unit: "foot",
            roomName: null,
          },
          {
            name: "Permit fee",
            quantity: 1,
            unitPriceCents: null,
            unit: "each",
            roomName: null,
          },
        ],
      }),
      contractor_display_name: "Acme Plumbing",
      contractor_trade: "plumbing",
      status: "sent",
      approved_at: null,
      declined_at: null,
    });
    const result = await approvalHttpResult({ token, queryFn: db.queryFn, now: NOW });
    assert.equal(result.status, 200);
    // Math.round(1.5 * 333) === 500 cents === $5.00
    assert.match(result.html, /\$5\.00/);
    assert.equal(result.html.includes("4.995"), false);
    assert.match(result.html, /Jordan Miller/);
    assert.match(result.html, /Kitchen remodel phase 1/);
    assert.match(result.html, /<div class="card-amt tbd">TBD<\/div>/);
    assert.match(result.html, /Excludes 1 TBD item/);
    assert.match(result.html, /@media print/);
    assert.match(result.html, /\.actions\{display:none!important\}/);
    assert.match(result.html, /<html lang="en">/);
  });

  it("sets lang=he and dir=rtl when snapshot contains Hebrew text", async () => {
    const token = generateApprovalToken();
    const db = createApprovalDb({
      tokenHash: hashApprovalToken(token),
      expires_at: FUTURE,
      quote_id: QUOTE_ID,
      payload: payload({
        customerName: "דנה כהן",
        jobTitle: "התקנת מזגן בסלון",
        currencyCode: "ILS",
        countryCode: "IL",
        vatPercent: 18,
        totalCents: 100000,
        lineItems: [
          {
            name: "מזגן עילי",
            quantity: 1,
            unitPriceCents: 100000,
            unit: "each",
            roomName: "סלון",
          },
        ],
      }),
      contractor_display_name: "אבי מיזוג",
      contractor_trade: "hvac",
      status: "sent",
      approved_at: null,
      declined_at: null,
    });
    const result = await approvalHttpResult({ token, queryFn: db.queryFn, now: NOW });
    assert.equal(result.status, 200);
    assert.match(result.html, /<html lang="he" dir="rtl">/);
    assert.match(result.html, /₪1,180\.00/);
    assert.match(result.html, /התקנת מזגן בסלון/);
  });

  it("stays backward-compatible with older snapshots missing optional fields", () => {
    const parsed = parseSnapshotPayload({
      totalCents: 12000,
      lineItems: [{ name: "Valve", quantity: "2.00", unitPriceCents: 6000 }],
    });
    assert.ok(parsed);
    assert.equal(parsed.jobTitle, null);
    assert.equal(parsed.customerName, null);
    assert.equal(parsed.currencyCode, "USD");
    assert.equal(parsed.countryCode, null);
    assert.equal(parsed.vatPercent, null);
    assert.equal(parsed.lineItems[0]?.quantity, 2);
  });
});
