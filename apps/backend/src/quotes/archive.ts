import { parseArchivePatchBody } from "../catalog/archive.js";
import { deleteFromR2 as deleteFromR2Default } from "../services/r2.js";
import { deleteOrphanedPhotoObject } from "./photo-upload.js";

export type QuoteArchivePatchPlan =
  | { ok: false; status: 400; error: string }
  | { ok: true; archived: boolean; sql: string; params: [string, string] };

export type QuoteArchiveQueryFn = (
  text: string,
  params?: unknown[],
) => Promise<{ rows: unknown[] }>;

export function quoteArchiveUpdateSql(archived: boolean): string {
  if (archived) {
    // Idempotent so a retried queue item does not 404 after a successful archive.
    return `UPDATE quotes
       SET is_archived = TRUE
       WHERE id = $1 AND contractor_id = $2
       RETURNING id`;
  }
  return `UPDATE quotes
       SET is_archived = FALSE
       WHERE id = $1 AND contractor_id = $2
       RETURNING id`;
}

export function planQuoteArchivePatch(
  quoteId: string,
  contractorId: string,
  body: unknown,
): QuoteArchivePatchPlan {
  const parsed = parseArchivePatchBody(body);
  if (!parsed.ok) {
    return { ok: false, status: 400, error: parsed.error };
  }
  return {
    ok: true,
    archived: parsed.archived,
    sql: quoteArchiveUpdateSql(parsed.archived),
    params: [quoteId, contractorId],
  };
}

export async function applyQuoteArchivePatch(
  queryFn: QuoteArchiveQueryFn,
  args: { quoteId: string; contractorId: string; body: unknown },
): Promise<{ status: number; json: { archived: boolean } | { error: string } }> {
  const plan = planQuoteArchivePatch(args.quoteId, args.contractorId, args.body);
  if (!plan.ok) {
    return { status: 400, json: { error: plan.error } };
  }
  const result = await queryFn(plan.sql, plan.params);
  if (result.rows.length === 0) {
    return { status: 404, json: { error: "Quote not found" } };
  }
  return { status: 200, json: { archived: plan.archived } };
}

export async function applyQuoteDelete(
  queryFn: QuoteArchiveQueryFn,
  args: { quoteId: string; contractorId: string },
  deps: {
    deleteFromR2?: (key: string) => Promise<void>;
    warnOrphan?: (fields: {
      msg: string;
      r2Key: string;
      error: { name: string; message: string };
    }) => void;
  } = {},
): Promise<{ status: 200 | 404 | 409; json: { deleted: true } | { error: string } }> {
  const deleteFromR2 = deps.deleteFromR2 ?? deleteFromR2Default;
  const attachments = await queryFn(
    `SELECT r2_key FROM quote_attachments
       WHERE quote_id = $1 AND contractor_id = $2`,
    [args.quoteId, args.contractorId],
  );
  const r2Keys = (attachments.rows as Array<{ r2_key?: unknown }>)
    .map((row) => row.r2_key)
    .filter((key): key is string => typeof key === "string" && key.length > 0);
  const deleted = await queryFn(
    `DELETE FROM quotes
       WHERE id = $1 AND contractor_id = $2 AND is_archived = TRUE
       RETURNING id`,
    [args.quoteId, args.contractorId],
  );
  if (deleted.rows.length > 0) {
    for (const r2Key of r2Keys) {
      await deleteOrphanedPhotoObject(r2Key, deleteFromR2, deps.warnOrphan);
    }
    return { status: 200, json: { deleted: true } };
  }
  const existing = await queryFn(
    `SELECT is_archived FROM quotes WHERE id = $1 AND contractor_id = $2`,
    [args.quoteId, args.contractorId],
  );
  if (existing.rows.length === 0) {
    return { status: 404, json: { error: "Quote not found" } };
  }
  return { status: 409, json: { error: "Only archived quotes can be deleted" } };
}
