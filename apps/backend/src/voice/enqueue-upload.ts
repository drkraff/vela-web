import { randomUUID } from "node:crypto";
import type { VoiceJobData } from "../types/voice.js";
import { voiceAudioR2Key } from "./audio-upload.js";
import { VOICE_PROCESS_QUEUE } from "./cancel-voice-job.js";
import { claimVoiceJobMarker, type VoiceUploadClaim, type VoiceUploadQueryFn } from "./upload-quote.js";

type VoiceEnqueueDependencies = {
  query: VoiceUploadQueryFn;
  withTransaction: <T>(fn: (query: VoiceUploadQueryFn) => Promise<T>) => Promise<T>;
  sendJob: (
    name: typeof VOICE_PROCESS_QUEUE,
    data: VoiceJobData,
    options: { id: string; db: { executeSql: VoiceUploadQueryFn } },
  ) => Promise<string | null>;
  uploadAudio: (key: string, audio: Buffer, mime: string) => Promise<void>;
  deleteAudio: (key: string) => Promise<void>;
  logCleanupFailure: (error: unknown, message: string) => void;
};

const OWNED_VOICE_CLAIM = `id = $1 AND contractor_id = $2 AND status = 'ai_processing'
  AND updated_at = $3::timestamptz AND voice_job_id IS NOT DISTINCT FROM $4::varchar`;

export async function enqueueVoiceUpload(
  deps: VoiceEnqueueDependencies,
  contractorId: string,
  claim: VoiceUploadClaim,
  audio: Buffer,
  audioMime: string,
): Promise<string> {
  const jobId = randomUUID();
  const r2Key = voiceAudioR2Key(contractorId, randomUUID(), audioMime);
  const claimParams = [claim.quoteId, contractorId, claim.updatedAt, claimVoiceJobMarker(claim.previousJobId)];
  let commitMayHaveSucceeded = false;
  try {
    await deps.uploadAudio(r2Key, audio, audioMime);

    return await deps.withTransaction(async (query) => {
      const stamped = await query(
        `UPDATE quotes SET voice_job_id = $5 WHERE ${OWNED_VOICE_CLAIM} RETURNING id`,
        [...claimParams, jobId],
      );
      if (!stamped.rows.length) throw new Error("Voice upload claim expired");

      const queued = await deps.sendJob(
        VOICE_PROCESS_QUEUE,
        { quoteId: claim.quoteId, contractorId, r2Key, audioMime },
        { id: jobId, db: { executeSql: query } },
      );
      if (queued !== jobId) throw new Error("Voice job enqueue did not return the expected id");
      commitMayHaveSucceeded = true;
      return jobId;
    });
  } catch (error) {
    let released = false;
    try {
      const failed = await deps.query(
        `UPDATE quotes SET status = 'ai_failed', voice_job_id = $5, ai_failure_stage = $6
         WHERE ${OWNED_VOICE_CLAIM} RETURNING id`,
        [...claimParams, claim.previousJobId, claim.previousFailureStage],
      );
      released = failed.rows.length > 0;
    } catch (markError) {
      deps.logCleanupFailure(markError, "Failed to release the voice upload claim");
    }
    if (!commitMayHaveSucceeded || released) {
      try {
        await deps.deleteAudio(r2Key);
      } catch (deleteError) {
        deps.logCleanupFailure(deleteError, "Failed to delete unused voice audio");
      }
    }
    throw error;
  }
}
