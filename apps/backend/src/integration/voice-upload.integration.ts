import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PgBoss } from "pg-boss";
import pool, { query, withTransaction } from "../db/connection.js";
import { runMigrations } from "../db/migrate.js";
import { enqueueVoiceUpload } from "../voice/enqueue-upload.js";
import { resolveVoiceUploadQuote, type VoiceUploadClaim } from "../voice/upload-quote.js";

const QUEUE = "voice-process";

describe("voice upload claims in PostgreSQL", () => {
  const boss = new PgBoss(process.env["DATABASE_URL"]!);

  before(async () => {
    await runMigrations();
    await boss.start();
    await boss.createQueue(QUEUE);
  });

  after(async () => {
    await boss.stop();
    await pool.end();
  });

  it("grants one claim and rolls back the real queue insert with its quote stamp", async () => {
    const contractor = await query(
      `INSERT INTO contractors (email, password_hash, display_name, trade)
       VALUES ($1, 'integration-pass', 'Synthetic Voice Contractor', 'plumbing') RETURNING id`,
      [`voice-${randomUUID()}@integration.test`],
    );
    const contractorId: string = contractor.rows[0].id;
    const clientKey = randomUUID();
    const submissions = await Promise.all([
      resolveVoiceUploadQuote(query, contractorId, null, clientKey),
      resolveVoiceUploadQuote(query, contractorId, null, clientKey),
    ]);
    const accepted = submissions.find(result => result.ok && "claim" in result);
    assert.ok(accepted?.ok && "claim" in accepted);
    const overlap = submissions.find(result => !result.ok);
    assert.ok(overlap && overlap.status === 503 && overlap.quoteId === accepted.quoteId);

    let enqueuedId = "";
    const puts: string[] = [];
    const deletes: string[] = [];
    const deps: Parameters<typeof enqueueVoiceUpload>[0] = {
      query,
      withTransaction: async (work) => withTransaction(work),
      sendJob: async (queue, data, options) => {
        const jobId = await boss.send(queue, data, options);
        assert.ok(jobId);
        enqueuedId = jobId;
        return jobId;
      },
      uploadAudio: async (key) => { puts.push(key); },
      deleteAudio: async (key) => { deletes.push(key); },
      logCleanupFailure: (error) => { assert.fail(String(error)); },
    };

    async function upload(claim: VoiceUploadClaim, dependencies = deps) {
      return enqueueVoiceUpload(dependencies, contractorId, claim, Buffer.from("synthetic"), "audio/webm");
    }

    await assert.rejects(upload(accepted.claim, {
      ...deps,
      withTransaction: async (work) => withTransaction(async (tx) => {
        await work(tx);
        throw new Error("forced queue rollback");
      }),
    }), /forced queue rollback/);
    assert.ok(enqueuedId);
    assert.equal(await boss.getJobById(QUEUE, enqueuedId), null);
    assert.deepEqual(deletes, puts);

    const retry = await resolveVoiceUploadQuote(query, contractorId, accepted.quoteId, clientKey);
    assert.ok(retry.ok && "claim" in retry);
    const jobId = await upload(retry.claim);
    assert.equal((await boss.getJobById(QUEUE, jobId))?.id, jobId);
    assert.deepEqual(await resolveVoiceUploadQuote(query, contractorId, null, clientKey), {
      ok: true, quoteId: accepted.quoteId, replayJobId: jobId,
    });
    assert.equal(puts.length, 2);
    assert.equal(deletes.length, 1);
  });
});
