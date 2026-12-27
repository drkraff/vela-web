import { Router, Request, Response } from 'express';
import multer from 'multer';
import { authenticateToken } from '../middleware/auth.js';
import { logRequestFailure } from '../log/logger.js';
import { uploadToR2, deleteFromR2 } from '../services/r2.js';
import { boss } from '../workers/voice-processor.js';
import { query, withTransaction } from '../db/connection.js';
import type { VoiceStatusResponse } from '../types/voice.js';
import { quoteLifecycleConflict } from '../quotes/lifecycle-error.js';
import {
  isVoiceJobId,
  parsePreviousVoiceJobId,
  parseQuoteServerId,
  parseVoiceClientKey,
  resolveVoiceUploadQuote,
} from '../voice/upload-quote.js';
import { enqueueVoiceUpload } from '../voice/enqueue-upload.js';
import { cancelSupersededVoiceJob } from '../voice/cancel-voice-job.js';
import { normalizeAudioMime, voiceAudioMimeError } from '../voice/audio-upload.js';
import { failedVoiceStatusPayload, voiceJobStateIsFailed } from '../voice/ai-failure.js';
import { voiceFeatureGate } from '../env/optional-features.js';
import { createVoiceDraftHandler } from './voice-draft.js';

export const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

type QuoteRow = {
  id: string;
  contractor_id: string;
  status: string;
  ai_failure_stage?: string | null;
};

// POST /upload — upload audio, reuse or create ai_processing quote, send pg-boss job
router.post(
  '/upload',
  authenticateToken,
  voiceFeatureGate,
  upload.single('audio'),
  async (req: Request, res: Response): Promise<void> => {
    let quoteId: string | undefined;
    try {
      const contractorId = req.contractor!.contractorId;

      if (!req.file) {
        res.status(400).json({ error: 'Audio file required' });
        return;
      }

      const mimeError = voiceAudioMimeError(req.file.mimetype);
      if (mimeError) {
        res.status(400).json({ error: mimeError });
        return;
      }

      const body = req.body as { quoteServerId?: unknown; clientKey?: unknown; previousJobId?: unknown } | undefined;
      const parsedParent = parseQuoteServerId(body?.quoteServerId);
      if (!parsedParent.ok) {
        res.status(400).json({ error: parsedParent.error });
        return;
      }

      const parsedKey = parseVoiceClientKey(body?.clientKey);
      if (!parsedKey.ok) {
        res.status(400).json({ error: parsedKey.error });
        return;
      }

      const parsedAttempt = parsePreviousVoiceJobId(body?.previousJobId);
      if (!parsedAttempt.ok) {
        res.status(400).json({ error: parsedAttempt.error });
        return;
      }
      if (parsedAttempt.previousJobId && !parsedParent.quoteServerId && !parsedKey.clientKey) {
        res.status(400).json({ error: 'A retry requires quoteServerId or clientKey' });
        return;
      }

      const resolved = await resolveVoiceUploadQuote(
        query,
        contractorId,
        parsedParent.quoteServerId,
        parsedKey.clientKey,
        parsedAttempt.previousJobId,
      );
      if (!resolved.ok) {
        res.status(resolved.status).json(resolved.status === 503
          ? { error: resolved.error, code: resolved.code, quoteId: resolved.quoteId }
          : { error: resolved.error });
        return;
      }
      quoteId = resolved.quoteId;
      if ('replayJobId' in resolved) {
        res.status(202).json({ jobId: resolved.replayJobId, quoteId });
        return;
      }

      const jobId = await enqueueVoiceUpload(
        {
          query,
          withTransaction,
          sendJob: (queue, data, options) => boss.send(queue, data, options),
          uploadAudio: uploadToR2,
          deleteAudio: deleteFromR2,
          logCleanupFailure: (error, message) => logRequestFailure(req, error, message),
        },
        contractorId,
        resolved.claim,
        req.file.buffer,
        normalizeAudioMime(req.file.mimetype),
      );
      await cancelSupersededVoiceJob((queue, id) => boss.cancel(queue, id), resolved.claim.previousJobId);
      res.status(202).json({ jobId, quoteId });
    } catch (err) {
      const locked = quoteLifecycleConflict(err);
      if (locked) {
        res.status(409).json({ error: locked });
        return;
      }
      logRequestFailure(req, err, 'POST /voice/upload error');
      // Include quoteId so a client that never got 202 can stamp serverId and
      // retry against the same row instead of INSERT-ing a duplicate.
      res.status(500).json(
        quoteId
          ? { error: 'Internal server error', quoteId }
          : { error: 'Internal server error' },
      );
    }
  }
);

// GET /status/:jobId — poll voice processing status
router.get('/status/:jobId', authenticateToken, async (req: Request, res: Response): Promise<void> => {
  try {
    const contractorId = req.contractor!.contractorId;
    const { jobId } = req.params as { jobId: string };
    if (!isVoiceJobId(jobId)) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }

    // Verify the quote belongs to the requesting contractor
    const ownershipResult = await query(
      `SELECT id, status, ai_failure_stage FROM quotes WHERE voice_job_id = $1 AND contractor_id = $2`,
      [jobId, contractorId]
    );

    if (ownershipResult.rows.length === 0) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }

    const quoteRow = ownershipResult.rows[0] as QuoteRow;
    const quoteId = quoteRow.id;

    // Reaper (and worker catch) write ai_failed on the quote even when the
    // pg-boss job is still active or already gone — stop the mobile poller.
    if (quoteRow.status === 'ai_failed') {
      res.json(failedVoiceStatusPayload(quoteId, quoteRow.ai_failure_stage));
      return;
    }

    // Fetch job from pg-boss
    const job = await boss.getJobById('voice-process', jobId);

    if (!job || (quoteRow.status === 'draft_local' && job.state !== 'completed')) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }

    let response: VoiceStatusResponse;

    if (job.state === 'completed') {
      response = { status: 'complete', draftId: quoteId };
    } else if (voiceJobStateIsFailed(job.state, {
      startedOn: job.startedOn,
      expireInSeconds: job.expireInSeconds,
    })) {
      response = failedVoiceStatusPayload(quoteId, quoteRow.ai_failure_stage);
    } else {
      response = { status: 'processing' };
    }

    res.json(response);
  } catch (err) {
    logRequestFailure(req, err, 'GET /voice/status/:jobId error');
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /draft/:quoteId — return AI-generated line items with confidence scores
router.get('/draft/:quoteId', authenticateToken, createVoiceDraftHandler(query));
