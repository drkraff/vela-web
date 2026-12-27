import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { QUOTE_STATUS_LOCKED_ERROR } from "../quotes/lifecycle-error.js";
import {
  isVoiceJobId,
  parsePreviousVoiceJobId,
  parseQuoteServerId,
  parseVoiceClientKey,
  publicVoiceJobId,
  resolveVoiceUploadQuote,
  type VoiceUploadQueryFn,
} from "./upload-quote.js";

const CONTRACTOR_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const QUOTE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const JOB_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const NEW_JOB = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const UPDATED_AT = "2026-12-01 10:00:00.123456+00";
const CLAIMED_AT = "2026-12-01 10:01:00.123456+00";
const CLIENT_KEY = "local-quote-1";

function failedRow() {
  return {
    id: QUOTE_ID, status: "ai_failed", voice_job_id: JOB_ID as string | null,
    ai_failure_stage: "asr", is_archived: false, updated_at: UPDATED_AT, client_key: CLIENT_KEY,
  };
}

function claim(when: string, previousJobId: string | null = null, previousFailureStage: string | null = null) {
  return { ok: true, quoteId: QUOTE_ID, claim: { quoteId: QUOTE_ID, updatedAt: when, previousJobId, previousFailureStage } };
}

const pending = {
  ok: false, status: 503, error: "Voice upload is still in progress",
  code: "VOICE_UPLOAD_PENDING", quoteId: QUOTE_ID,
};

describe("upload fields", () => {
  it("accepts omitted, null, and blank quoteServerId", () => {
    for (const value of [undefined, null, "", "   "]) {
      assert.deepEqual(parseQuoteServerId(value), { ok: true, quoteServerId: null });
    }
  });

  it("trims and takes the first quoteServerId when multer duplicates the field", () => {
    assert.deepEqual(parseQuoteServerId([`  ${QUOTE_ID.toUpperCase()}  `, OTHER_ID]), {
      ok: true, quoteServerId: QUOTE_ID.toUpperCase(),
    });
  });

  it("validates quoteServerId and clientKey", () => {
    for (const value of ["not-a-uuid", 12]) {
      assert.deepEqual(parseQuoteServerId(value), { ok: false, error: "quoteServerId must be a UUID" });
    }
    assert.equal(parseVoiceClientKey(12).ok, false);
    assert.equal(parseVoiceClientKey("x".repeat(65)).ok, false);
    assert.deepEqual(parseVoiceClientKey("  "), { ok: true, clientKey: null });
    assert.deepEqual(parseVoiceClientKey(` ${CLIENT_KEY}  `), { ok: true, clientKey: CLIENT_KEY });
  });

  it("requires an unambiguous previous attempt UUID and excludes reservation markers", () => {
    assert.deepEqual(parsePreviousVoiceJobId(undefined), { ok: true });
    assert.deepEqual(parsePreviousVoiceJobId(""), { ok: true, previousJobId: null });
    assert.deepEqual(parsePreviousVoiceJobId(` ${JOB_ID.toUpperCase()} `), { ok: true, previousJobId: JOB_ID });
    for (const value of [[JOB_ID, NEW_JOB], 42, "wrong", `pending:${JOB_ID}`]) {
      assert.equal(parsePreviousVoiceJobId(value).ok, false);
      assert.equal(isVoiceJobId(value), false);
    }
  });
});

describe("resolveVoiceUploadQuote", () => {
  it("creates a claimed ai_processing quote without a locator for older clients", async () => {
    const runQuery: VoiceUploadQueryFn = async (sql, params) => {
      assert.match(sql, /INSERT INTO quotes[\s\S]+'ai_processing'/);
      assert.deepEqual(params, [CONTRACTOR_ID, null]);
      return { rows: [{ id: QUOTE_ID, updated_at: CLAIMED_AT }] };
    };
    assert.deepEqual(await resolveVoiceUploadQuote(runQuery, CONTRACTOR_ID, null), claim(CLAIMED_AT));
  });

  it("hands exactly one overlapping retry the failed generation", async () => {
    const row = failedRow();
    let wins = 0;
    const runQuery: VoiceUploadQueryFn = async (sql, params) => {
      if (sql.startsWith("SELECT")) {
        assert.match(sql, /WHERE id = \$1 AND contractor_id = \$2/);
        assert.deepEqual(params, [QUOTE_ID, CONTRACTOR_ID]);
        return { rows: [{ ...row }] };
      }
      assert.match(sql, /status = 'ai_failed'[\s\S]+updated_at = \$3::timestamptz AND voice_job_id IS NOT DISTINCT FROM \$4::varchar/);
      assert.deepEqual(params, [QUOTE_ID, CONTRACTOR_ID, UPDATED_AT, JOB_ID, `pending:${JOB_ID}`]);
      if (row.status !== "ai_failed") return { rows: [] };
      wins++;
      row.status = "ai_processing";
      row.voice_job_id = `pending:${JOB_ID}`;
      row.updated_at = CLAIMED_AT;
      return { rows: [{ updated_at: CLAIMED_AT }] };
    };
    const attempts = await Promise.all([
      resolveVoiceUploadQuote(runQuery, CONTRACTOR_ID, QUOTE_ID, CLIENT_KEY, JOB_ID),
      resolveVoiceUploadQuote(runQuery, CONTRACTOR_ID, QUOTE_ID, CLIENT_KEY, JOB_ID),
    ]);
    assert.deepEqual(attempts, [claim(CLAIMED_AT, JOB_ID, "asr"), pending]);
    assert.equal(wins, 1);
    assert.equal(publicVoiceJobId(row.voice_job_id, row.status), null);

    for (const status of ["ai_processing", "ai_failed", "draft_local"]) {
      row.status = status;
      row.voice_job_id = NEW_JOB;
      const replay = { ok: true, quoteId: QUOTE_ID, replayJobId: NEW_JOB };
      assert.deepEqual(await resolveVoiceUploadQuote(runQuery, CONTRACTOR_ID, QUOTE_ID, CLIENT_KEY, JOB_ID), replay);
      assert.deepEqual(await resolveVoiceUploadQuote(runQuery, CONTRACTOR_ID, QUOTE_ID, CLIENT_KEY, null), replay);
    }
    assert.equal(wins, 1);
  });

  it("asks an older app to update before retrying a failed job without a predecessor", async () => {
    const query: VoiceUploadQueryFn = async sql => {
      assert.match(sql, /^SELECT/);
      return { rows: [failedRow()] };
    };
    assert.deepEqual(await resolveVoiceUploadQuote(query, CONTRACTOR_ID, QUOTE_ID, CLIENT_KEY), {
      ok: false, status: 409, error: "Update Vela, then retry this recording in Settings.",
    });
    assert.deepEqual(await resolveVoiceUploadQuote(query, CONTRACTOR_ID, null, CLIENT_KEY), {
      ok: true, quoteId: QUOTE_ID, replayJobId: JOB_ID,
    });
  });

  it("lets only the matching predecessor reclaim a retry abandoned to the reaper", async () => {
    const row = { ...failedRow(), voice_job_id: `pending:${JOB_ID}`, ai_failure_stage: "timeout" };
    const runQuery: VoiceUploadQueryFn = async (sql, params) => {
      if (sql.startsWith("SELECT")) return { rows: [row] };
      assert.deepEqual(params, [QUOTE_ID, CONTRACTOR_ID, UPDATED_AT, `pending:${JOB_ID}`, `pending:${JOB_ID}`]);
      return { rows: [{ updated_at: CLAIMED_AT }] };
    };
    assert.equal(publicVoiceJobId(row.voice_job_id, row.status), JOB_ID);
    assert.deepEqual(await resolveVoiceUploadQuote(runQuery, CONTRACTOR_ID, QUOTE_ID, CLIENT_KEY, OTHER_ID), {
      ok: true, quoteId: QUOTE_ID, replayJobId: JOB_ID,
    });
    assert.deepEqual(await resolveVoiceUploadQuote(runQuery, CONTRACTOR_ID, QUOTE_ID, CLIENT_KEY, JOB_ID),
      claim(CLAIMED_AT, JOB_ID, "timeout"));
  });

  it("recovers an abandoned initial upload with a blank precondition only", async () => {
    const row = { ...failedRow(), voice_job_id: null, ai_failure_stage: "timeout" };
    const runQuery: VoiceUploadQueryFn = async (sql, params) => {
      if (sql.startsWith("SELECT")) return { rows: [row] };
      assert.deepEqual(params, [QUOTE_ID, CONTRACTOR_ID, UPDATED_AT, null, null]);
      return { rows: [{ updated_at: CLAIMED_AT }] };
    };
    const stale = await resolveVoiceUploadQuote(runQuery, CONTRACTOR_ID, QUOTE_ID, CLIENT_KEY, JOB_ID);
    assert.deepEqual(stale, { ok: false, status: 409, error: "Quote changed before voice upload" });
    assert.deepEqual(await resolveVoiceUploadQuote(runQuery, CONTRACTOR_ID, QUOTE_ID, CLIENT_KEY),
      claim(CLAIMED_AT, null, "timeout"));
  });

  it("scopes reads by tenant and cannot insert for a missing retry target", async () => {
    const runQuery: VoiceUploadQueryFn = async (sql, params) => {
      assert.match(sql, /WHERE (?:id = \$1 AND contractor_id = \$2|contractor_id = \$1 AND client_key = \$2)/);
      assert.deepEqual(params, sql.includes("WHERE id") ? [QUOTE_ID, OTHER_ID] : [OTHER_ID, CLIENT_KEY]);
      return { rows: [] };
    };
    const missing = { ok: false, status: 404, error: "Quote not found" };
    assert.deepEqual(await resolveVoiceUploadQuote(runQuery, OTHER_ID, QUOTE_ID), missing);
    assert.deepEqual(await resolveVoiceUploadQuote(runQuery, OTHER_ID, null, CLIENT_KEY, JOB_ID), missing);
  });

  it("protects frozen, manually edited, archived and mismatched quotes", async () => {
    for (const status of ["sent", "approved", "declined", "expired", "failed_send"]) {
      const query: VoiceUploadQueryFn = async (sql) => {
        assert.match(sql, /^SELECT/);
        return { rows: [{ ...failedRow(), status }] };
      };
      const locked = { ok: false, status: 409, error: QUOTE_STATUS_LOCKED_ERROR };
      assert.deepEqual(await resolveVoiceUploadQuote(query, CONTRACTOR_ID, QUOTE_ID, CLIENT_KEY, JOB_ID), locked);
      assert.deepEqual(await resolveVoiceUploadQuote(query, CONTRACTOR_ID, null, CLIENT_KEY), locked);
    }

    const refusedRows = [
      { row: { ...failedRow(), status: "draft_local", voice_job_id: null }, error: "Quote changed before voice upload" },
      { row: { ...failedRow(), is_archived: true }, error: "Quote is archived" },
      { row: { ...failedRow(), client_key: "wrong-key" }, error: "Quote does not match clientKey" },
    ];
    for (const { row, error } of refusedRows) {
      const query: VoiceUploadQueryFn = async (sql) => {
        assert.match(sql, /^SELECT/);
        return { rows: [row] };
      };
      assert.deepEqual(await resolveVoiceUploadQuote(query, CONTRACTOR_ID, QUOTE_ID, CLIENT_KEY, JOB_ID), {
        ok: false, status: 409, error,
      });
    }
  });

  it("rechecks status when the quote freezes before the retry claims it", async () => {
    let status = "ai_failed";
    const query: VoiceUploadQueryFn = async (sql) => {
      if (sql.startsWith("SELECT")) return { rows: [{ ...failedRow(), status }] };
      assert.match(sql, /WHERE id = \$1 AND contractor_id = \$2 AND status = 'ai_failed'/);
      status = "sent";
      return { rows: [] };
    };
    assert.deepEqual(await resolveVoiceUploadQuote(query, CONTRACTOR_ID, QUOTE_ID, CLIENT_KEY, JOB_ID), {
      ok: false, status: 409, error: QUOTE_STATUS_LOCKED_ERROR,
    });
  });

  it("rechecks the tenant and frozen status when the first insert loses a client-key race", async () => {
    let reads = 0;
    const query: VoiceUploadQueryFn = async (sql, params) => {
      assert.deepEqual(params, [CONTRACTOR_ID, CLIENT_KEY]);
      if (sql.startsWith("INSERT")) {
        assert.match(sql, /ON CONFLICT .* DO NOTHING/);
        return { rows: [] };
      }
      assert.match(sql, /WHERE contractor_id = \$1 AND client_key = \$2/);
      return { rows: ++reads === 1 ? [] : [{ ...failedRow(), status: "sent" }] };
    };
    assert.deepEqual(await resolveVoiceUploadQuote(query, CONTRACTOR_ID, null, CLIENT_KEY), {
      ok: false, status: 409, error: QUOTE_STATUS_LOCKED_ERROR,
    });
    assert.equal(reads, 2);
  });

  it("does not claim again after a concurrent edit changed the quote timestamp", async () => {
    const row = failedRow();
    let attempts = 0;
    const query: VoiceUploadQueryFn = async (sql) => {
      if (sql.startsWith("SELECT")) return { rows: [{ ...row }] };
      attempts++;
      row.updated_at = CLAIMED_AT;
      return { rows: [] };
    };
    assert.deepEqual(await resolveVoiceUploadQuote(query, CONTRACTOR_ID, QUOTE_ID, CLIENT_KEY, JOB_ID), {
      ok: false, status: 409, error: "Quote changed before voice upload",
    });
    assert.equal(attempts, 1);
  });
});
