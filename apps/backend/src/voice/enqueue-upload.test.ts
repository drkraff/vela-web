import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { enqueueVoiceUpload } from "./enqueue-upload.js";
import { claimVoiceJobMarker, resolveVoiceUploadQuote, type VoiceUploadClaim, type VoiceUploadQueryFn } from "./upload-quote.js";
import { readVoiceJobGate } from "./voice-job-guard.js";

const CONTRACTOR_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const QUOTE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PREVIOUS_JOB = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CLAIMED_AT = "2026-12-01 10:01:00.123456+00";
const CLIENT_KEY = "local-quote";
const AUDIO = Buffer.from("synthetic");
const MIME = "audio/webm";
const claim: VoiceUploadClaim = {
  quoteId: QUOTE_ID, updatedAt: CLAIMED_AT, previousJobId: PREVIOUS_JOB, previousFailureStage: "asr",
};

type Quote = {
  id: string;
  status: string;
  voice_job_id: string | null;
  ai_failure_stage: string | null;
  updated_at: string;
};
type Dependencies = Parameters<typeof enqueueVoiceUpload>[0];

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture(initial: VoiceUploadClaim | null, outcome: "commit" | "uncertain commit" | "uncertain rollback" = "commit") {
  const state: { quote: Quote | null; jobs: string[] } = {
    quote: initial ? {
      id: initial.quoteId,
      status: "ai_processing",
      voice_job_id: claimVoiceJobMarker(initial.previousJobId),
      updated_at: initial.updatedAt,
      ai_failure_stage: null,
    } : null,
    jobs: [],
  };
  const uploaded: string[] = [];
  const deleted: string[] = [];

  const queryFor = (store: typeof state): VoiceUploadQueryFn => async (sql, params) => {
    if (sql.startsWith("SELECT")) {
      return { rows: store.quote ? [{ ...store.quote }] : [] };
    }
    if (sql.startsWith("INSERT INTO quotes")) {
      assert.match(sql, /ON CONFLICT \(contractor_id, client_key\) WHERE client_key IS NOT NULL DO NOTHING/);
      assert.deepEqual(params, [CONTRACTOR_ID, CLIENT_KEY]);
      if (store.quote) return { rows: [] };
      store.quote = { id: QUOTE_ID, status: "ai_processing", voice_job_id: null, ai_failure_stage: null, updated_at: CLAIMED_AT };
      return { rows: [{ ...store.quote }] };
    }
    if (sql === "enqueue") {
      const id = params?.[0] as string;
      store.jobs.push(id);
      return { rows: [{ id }] };
    }
    assert.match(sql, /id = \$1 AND contractor_id = \$2 AND status = 'ai_processing'\s+AND updated_at = \$3::timestamptz AND voice_job_id IS NOT DISTINCT FROM \$4::varchar/);
    assert.deepEqual(params?.slice(0, 2), [QUOTE_ID, CONTRACTOR_ID]);
    const row = store.quote;
    if (row?.status !== "ai_processing" || row.updated_at !== params?.[2] || row.voice_job_id !== params?.[3]) {
      return { rows: [] };
    }
    row.voice_job_id = params?.[4] as string | null;
    if (sql.includes("SET status = 'ai_failed'")) {
      row.status = "ai_failed";
      row.ai_failure_stage = params?.[5] as string | null;
    }
    return { rows: [{ id: row.id }] };
  };

  const deps: Dependencies = {
    query: queryFor(state),
    withTransaction: async (work) => {
      const staged = { quote: state.quote && { ...state.quote }, jobs: [...state.jobs] };
      const result = await work(queryFor(staged));
      if (outcome !== "uncertain rollback") {
        state.quote = staged.quote;
        state.jobs = staged.jobs;
      }
      if (outcome !== "commit") throw new Error("COMMIT response lost");
      return result;
    },
    sendJob: async (queue, data, { id, db }) => {
      assert.equal(queue, "voice-process");
      assert.deepEqual(data, { quoteId: QUOTE_ID, contractorId: CONTRACTOR_ID, r2Key: uploaded[0], audioMime: MIME });
      assert.equal(state.jobs.includes(id), false);
      assert.notEqual(state.quote?.voice_job_id, id);
      await db.executeSql("enqueue", [id]);
      return id;
    },
    uploadAudio: async (key, audio, mime) => {
      assert.deepEqual(audio, AUDIO);
      assert.equal(mime, MIME);
      uploaded.push(key);
    },
    deleteAudio: async (key) => { deleted.push(key); },
    logCleanupFailure: (error) => { assert.fail(String(error)); },
  };
  return { deps, state, uploaded, deleted };
}

describe("voice upload enqueue", () => {
  it("refuses an invalid storage key before writing audio or queuing any work", async () => {
    const { deps, uploaded, state } = fixture(claim);
    await assert.rejects(enqueueVoiceUpload(deps, "invalid", claim, AUDIO, MIME), /invalid audio key/);
    assert.deepEqual(uploaded, []);
    assert.deepEqual(state.jobs, []);
  });

  it("runs only one PUT and queues only one visible job for overlapping client-key requests", async () => {
    const { deps, state, uploaded, deleted } = fixture(null);
    const started = deferred();
    const unblock = deferred();
    const put = deps.uploadAudio;
    deps.uploadAudio = async (...params) => {
      await put(...params);
      started.resolve();
      await unblock.promise;
    };
    const post = async () => {
      const result = await resolveVoiceUploadQuote(deps.query, CONTRACTOR_ID, null, CLIENT_KEY);
      if (!result.ok) return result;
      const jobId = "claim" in result
        ? await enqueueVoiceUpload(deps, CONTRACTOR_ID, result.claim, AUDIO, MIME)
        : result.replayJobId;
      return { quoteId: result.quoteId, jobId };
    };

    const first = post();
    const second = post();
    await started.promise;
    try {
      assert.deepEqual(await second, {
        ok: false, status: 503, code: "VOICE_UPLOAD_PENDING",
        error: "Voice upload is still in progress", quoteId: QUOTE_ID,
      });
      assert.equal(state.quote?.voice_job_id, null);
      assert.deepEqual(state.jobs, []);
      assert.match(uploaded[0]!, new RegExp(`^audio/${CONTRACTOR_ID}/[\\da-f-]{36}\\.webm$`));
    } finally {
      unblock.resolve();
    }

    const accepted = await first;
    assert.deepEqual(accepted, { quoteId: QUOTE_ID, jobId: state.quote?.voice_job_id });
    assert.deepEqual(state.jobs, [state.quote?.voice_job_id]);
    assert.equal(await readVoiceJobGate(deps.query, QUOTE_ID, state.jobs[0]!), "current");
    assert.deepEqual(await post(), accepted);
    assert.deepEqual(deleted, []);
    assert.equal(uploaded.length, 1);
  });

  it("fences the old worker while an explicit retry is reserved", async () => {
    const { deps, state } = fixture(claim);
    assert.equal(await readVoiceJobGate(deps.query, QUOTE_ID, PREVIOUS_JOB), "stale");
    const jobId = await enqueueVoiceUpload(deps, CONTRACTOR_ID, claim, AUDIO, MIME);
    assert.deepEqual(state.jobs, [jobId]);
    assert.equal(await readVoiceJobGate(deps.query, QUOTE_ID, jobId), "current");
    assert.equal(await readVoiceJobGate(deps.query, QUOTE_ID, PREVIOUS_JOB), "stale");
  });

  it("releases the original reservation and cleans up the unique key after losing a PUT response", async () => {
    const { deps, state, deleted, uploaded } = fixture(claim);
    const put = deps.uploadAudio;
    deps.uploadAudio = async (...params) => {
      await put(...params);
      throw new Error("R2 error");
    };
    await assert.rejects(enqueueVoiceUpload(deps, CONTRACTOR_ID, claim, AUDIO, MIME), /R2 error/);
    assert.equal(state.quote?.status, "ai_failed");
    assert.equal(state.quote?.voice_job_id, PREVIOUS_JOB);
    assert.equal(state.quote?.ai_failure_stage, "asr");
    assert.deepEqual(state.jobs, []);
    assert.equal(uploaded.length, 1);
    assert.deepEqual(deleted, uploaded);
  });

  it("rolls back the stamp and deletes unused audio if pg-boss returns no job id", async () => {
    const { deps, state, uploaded, deleted } = fixture(claim);
    deps.sendJob = async () => null;
    await assert.rejects(enqueueVoiceUpload(deps, CONTRACTOR_ID, claim, AUDIO, MIME), /expected id/);
    assert.deepEqual(state.jobs, []);
    assert.equal(state.quote?.voice_job_id, PREVIOUS_JOB);
    assert.deepEqual(deleted, uploaded);
    assert.equal(uploaded.length, 1);
  });

  it("never queues after a newer claim takes over the quote", async () => {
    const { deps, state, uploaded, deleted } = fixture(claim);
    const put = deps.uploadAudio;
    deps.uploadAudio = async (...params) => {
      await put(...params);
      state.quote!.updated_at = "2026-12-01 10:20:00.234567+00";
    };
    await assert.rejects(enqueueVoiceUpload(deps, CONTRACTOR_ID, claim, AUDIO, MIME), /claim expired/);
    assert.equal(state.quote?.status, "ai_processing");
    assert.equal(state.quote?.voice_job_id, `pending:${PREVIOUS_JOB}`);
    assert.deepEqual(state.jobs, []);
    assert.deepEqual(deleted, uploaded);
  });

  it("retains audio when a lost COMMIT response left a real pg-boss job", async () => {
    const { deps, state, uploaded, deleted } = fixture(claim, "uncertain commit");
    await assert.rejects(enqueueVoiceUpload(deps, CONTRACTOR_ID, claim, AUDIO, MIME), /COMMIT response lost/);
    assert.equal(state.quote?.status, "ai_processing");
    assert.deepEqual(state.jobs, [state.quote?.voice_job_id]);
    assert.equal(uploaded.length, 1);
    assert.deepEqual(deleted, []);
    assert.notEqual(state.quote?.voice_job_id, PREVIOUS_JOB);
  });

  it("releases the original claim and deletes unused audio when COMMIT rolled back", async () => {
    const { deps, state, uploaded, deleted } = fixture(claim, "uncertain rollback");
    await assert.rejects(enqueueVoiceUpload(deps, CONTRACTOR_ID, claim, AUDIO, MIME), /COMMIT response lost/);
    assert.equal(state.quote?.status, "ai_failed");
    assert.equal(state.quote?.voice_job_id, PREVIOUS_JOB);
    assert.deepEqual(state.jobs, []);
    assert.deepEqual(deleted, uploaded);
  });
});
