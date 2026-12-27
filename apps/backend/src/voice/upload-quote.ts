import { QUOTE_STATUS_LOCKED_ERROR } from "../quotes/lifecycle-error.js";
import { isFrozenQuoteStatus } from "../quotes/statuses.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLIENT_KEY_MAX_LENGTH = 64;
const CLIENT_KEY_ERROR = `clientKey must be a string of at most ${CLIENT_KEY_MAX_LENGTH} characters`;
const PENDING_JOB_PREFIX = "pending:";

export type VoiceUploadQueryFn = (
  text: string,
  params?: unknown[],
) => Promise<{ rows: unknown[] }>;

export type VoiceUploadClaim = {
  quoteId: string;
  updatedAt: string;
  previousJobId: string | null;
  previousFailureStage: string | null;
};

export type ResolveVoiceUploadQuoteResult =
  | { ok: true; quoteId: string; claim: VoiceUploadClaim }
  | { ok: true; quoteId: string; replayJobId: string }
  | { ok: false; status: 404 | 409; error: string }
  | { ok: false; status: 503; error: string; code: "VOICE_UPLOAD_PENDING"; quoteId: string };

type OwnedVoiceQuoteRow = {
  id: string;
  status: string;
  client_key: string | null;
  voice_job_id: string | null;
  ai_failure_stage: string | null;
  is_archived: boolean;
  updated_at: string;
};

function firstStringField(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

export function parseVoiceClientKey(raw: unknown): { ok: true; clientKey: string | null } | { ok: false; error: string } {
  const value = firstStringField(raw);
  if (value == null) return { ok: true, clientKey: null };
  if (typeof value !== "string") return { ok: false, error: CLIENT_KEY_ERROR };
  const trimmed = value.trim();
  if (trimmed.length > CLIENT_KEY_MAX_LENGTH) return { ok: false, error: CLIENT_KEY_ERROR };
  return { ok: true, clientKey: trimmed || null };
}

export function parseQuoteServerId(raw: unknown): { ok: true; quoteServerId: string | null } | { ok: false; error: string } {
  const value = firstStringField(raw);
  if (value == null) return { ok: true, quoteServerId: null };
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "" || UUID_RE.test(trimmed)) return { ok: true, quoteServerId: trimmed || null };
  }
  return { ok: false, error: "quoteServerId must be a UUID" };
}

export function parsePreviousVoiceJobId(raw: unknown): { ok: true; previousJobId?: string | null } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true };
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "" || UUID_RE.test(trimmed)) return { ok: true, previousJobId: trimmed.toLowerCase() || null };
  }
  return { ok: false, error: "previousJobId must be a UUID" };
}

export function isVoiceJobId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

function pendingPreviousJobId(value: string | null): string | null {
  if (value?.startsWith(PENDING_JOB_PREFIX)) return value.slice(PENDING_JOB_PREFIX.length);
  return null;
}

export function claimVoiceJobMarker(previousJobId: string | null): string | null {
  return previousJobId === null ? null : `${PENDING_JOB_PREFIX}${previousJobId}`;
}

export function publicVoiceJobId(value: string | null, status: string): string | null {
  const previous = pendingPreviousJobId(value);
  if (previous === null) return value;
  return status === "ai_failed" ? previous : null;
}

function pendingUpload(quoteId: string): ResolveVoiceUploadQuoteResult {
  return { ok: false, status: 503, error: "Voice upload is still in progress", code: "VOICE_UPLOAD_PENDING", quoteId };
}

const READ_VOICE_QUOTE_COLUMNS =
  "id, status, client_key, voice_job_id, ai_failure_stage, is_archived, updated_at::text AS updated_at";

export async function resolveVoiceUploadQuote(
  runQuery: VoiceUploadQueryFn,
  contractorId: string,
  quoteServerId: string | null,
  clientKey: string | null = null,
  retryOf?: string | null,
): Promise<ResolveVoiceUploadQuoteResult> {
  const previousJobId = retryOf ?? null;
  const readQuote = async (): Promise<OwnedVoiceQuoteRow | undefined> => {
    if (quoteServerId === null && clientKey === null) return undefined;
    const result = await runQuery(
      quoteServerId
        ? `SELECT ${READ_VOICE_QUOTE_COLUMNS} FROM quotes WHERE id = $1 AND contractor_id = $2`
        : `SELECT ${READ_VOICE_QUOTE_COLUMNS} FROM quotes WHERE contractor_id = $1 AND client_key = $2`,
      quoteServerId ? [quoteServerId, contractorId] : [contractorId, clientKey],
    );
    return result.rows[0] as OwnedVoiceQuoteRow | undefined;
  };

  let row = await readQuote();
  if (!row && quoteServerId === null && previousJobId === null) {
    const inserted = await runQuery(
      `INSERT INTO quotes (contractor_id, status, total_cents, client_key)
       VALUES ($1, 'ai_processing', 0, $2)
       ON CONFLICT (contractor_id, client_key) WHERE client_key IS NOT NULL DO NOTHING
       RETURNING id, updated_at::text AS updated_at`,
      [contractorId, clientKey],
    );
    const created = inserted.rows[0] as Pick<OwnedVoiceQuoteRow, "id" | "updated_at"> | undefined;
    if (created) {
      return {
        ok: true,
        quoteId: created.id,
        claim: { quoteId: created.id, updatedAt: created.updated_at, previousJobId: null, previousFailureStage: null },
      };
    }
    row = await readQuote();
  }

  let attemptedClaim = false;
  while (row) {
    if (clientKey && row.client_key && row.client_key !== clientKey) {
      return { ok: false, status: 409, error: "Quote does not match clientKey" };
    }
    if (isFrozenQuoteStatus(row.status)) {
      return { ok: false, status: 409, error: QUOTE_STATUS_LOCKED_ERROR };
    }
    if (row.is_archived) return { ok: false, status: 409, error: "Quote is archived" };

    const jobId = publicVoiceJobId(row.voice_job_id, row.status);
    if (row.status === "ai_processing" && jobId === null) return pendingUpload(row.id);
    if (row.status === "ai_failed" && jobId && quoteServerId && retryOf === undefined) {
      return { ok: false, status: 409, error: "Update Vela, then retry this recording in Settings." };
    }
    if (jobId !== null && (row.status !== "ai_failed" || jobId !== previousJobId)) {
      return { ok: true, quoteId: row.id, replayJobId: jobId };
    }
    if (attemptedClaim || row.status !== "ai_failed" || jobId !== previousJobId) {
      return { ok: false, status: 409, error: "Quote changed before voice upload" };
    }
    attemptedClaim = true;

    const result = await runQuery(
      `UPDATE quotes SET status = 'ai_processing', voice_job_id = $5, ai_failure_stage = NULL
       WHERE id = $1 AND contractor_id = $2 AND status = 'ai_failed' AND NOT is_archived
         AND updated_at = $3::timestamptz AND voice_job_id IS NOT DISTINCT FROM $4::varchar
       RETURNING updated_at::text AS updated_at`,
      [row.id, contractorId, row.updated_at, row.voice_job_id, claimVoiceJobMarker(previousJobId)],
    );
    const claimed = result.rows[0] as { updated_at: string } | undefined;
    if (claimed) {
      return {
        ok: true,
        quoteId: row.id,
        claim: { quoteId: row.id, updatedAt: claimed.updated_at, previousJobId, previousFailureStage: row.ai_failure_stage },
      };
    }
    row = await readQuote();
  }
  return { ok: false, status: 404, error: "Quote not found" };
}
