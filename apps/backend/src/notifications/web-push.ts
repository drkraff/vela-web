/**
 * Pure core helpers for SMS-08 Web Push (VAPID) approval alerts.
 * No network calls, no database access, no side effects.
 */

import {
  DEFAULT_CURRENCY,
  formatMoneyCents,
  parseCurrencyCode,
  type CurrencyCode,
} from "../money/currency.js";
import {
  normalizeCustomerName,
  normalizeJobTitle,
} from "../quotes/customer-fields.js";

export const PUSH_ENDPOINT_MAX_LENGTH = 2048;

export const VAPID_ENV_KEYS = {
  publicKey: "VAPID_PUBLIC_KEY",
  privateKey: "VAPID_PRIVATE_KEY",
  subject: "VAPID_SUBJECT",
} as const;

export type PushSubscriptionInput = {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
};

export type PushSubscriptionValidationResult =
  | { ok: true; subscription: PushSubscriptionInput }
  | { ok: false; error: string };

export type VapidConfig = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

export type ApprovalDecision = "approved" | "declined";

export type ApprovalPushPayloadInput = {
  quoteId: string;
  decision: ApprovalDecision;
  customerName?: string | null;
  jobTitle?: string | null;
  totalCents: number;
  currencyCode?: CurrencyCode | string | null;
};

export type ApprovalPushPayload = {
  title: string;
  body: string;
  url: string;
  tag: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isBlank(value: string | undefined): boolean {
  return typeof value !== "string" || value.trim() === "";
}

/**
 * Validates and allowlists a browser PushSubscription JSON payload.
 * Requires an HTTPS endpoint URL and non-empty p256dh / auth keys.
 */
export function validatePushSubscription(
  raw: unknown,
): PushSubscriptionValidationResult {
  if (!isRecord(raw)) {
    return { ok: false, error: "subscription must be an object" };
  }

  if (typeof raw.endpoint !== "string") {
    return { ok: false, error: "subscription.endpoint must be a string" };
  }
  const endpoint = raw.endpoint.trim();
  if (endpoint.length === 0) {
    return { ok: false, error: "subscription.endpoint is required" };
  }
  if (endpoint.length > PUSH_ENDPOINT_MAX_LENGTH) {
    return {
      ok: false,
      error: `subscription.endpoint must be at most ${PUSH_ENDPOINT_MAX_LENGTH} characters`,
    };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(endpoint);
  } catch {
    return { ok: false, error: "subscription.endpoint must be a valid URL" };
  }
  if (parsedUrl.protocol !== "https:" || parsedUrl.hostname.length === 0) {
    return { ok: false, error: "subscription.endpoint must use HTTPS" };
  }

  if (!isRecord(raw.keys)) {
    return { ok: false, error: "subscription.keys must be an object" };
  }

  if (typeof raw.keys.p256dh !== "string" || raw.keys.p256dh.trim().length === 0) {
    return { ok: false, error: "subscription.keys.p256dh is required" };
  }
  if (typeof raw.keys.auth !== "string" || raw.keys.auth.trim().length === 0) {
    return { ok: false, error: "subscription.keys.auth is required" };
  }

  return {
    ok: true,
    subscription: {
      endpoint,
      keys: {
        p256dh: raw.keys.p256dh.trim(),
        auth: raw.keys.auth.trim(),
      },
    },
  };
}

/**
 * Reads VAPID configuration from env. Returns null cleanly if any key is missing or blank.
 */
export function resolveVapidConfig(env: NodeJS.ProcessEnv): VapidConfig | null {
  const publicKey = env[VAPID_ENV_KEYS.publicKey];
  const privateKey = env[VAPID_ENV_KEYS.privateKey];
  const subject = env[VAPID_ENV_KEYS.subject];
  if (isBlank(publicKey) || isBlank(privateKey) || isBlank(subject)) {
    return null;
  }
  return {
    publicKey: publicKey!.trim(),
    privateKey: privateKey!.trim(),
    subject: subject!.trim(),
  };
}

/**
 * Builds a minimal, allowlisted Web Push payload for a quote approval or decline.
 * Strictly excludes private notes, phone numbers, and voice transcripts.
 */
export function buildApprovalPushPayload(
  input: ApprovalPushPayloadInput,
): ApprovalPushPayload {
  const quoteId = input.quoteId.trim();
  const isApproved = input.decision === "approved";
  const title = isApproved ? "Quote approved" : "Quote declined";
  const verb = isApproved ? "approved" : "declined";

  const customer = normalizeCustomerName(input.customerName) ?? "Customer";
  const job = normalizeJobTitle(input.jobTitle) ?? "your quote";
  const currency = parseCurrencyCode(input.currencyCode) ?? DEFAULT_CURRENCY;
  const total = formatMoneyCents(input.totalCents, currency);

  return {
    title,
    body: `${customer} ${verb} ${job} — ${total}`,
    url: `/view/${encodeURIComponent(quoteId)}`,
    tag: `quote-approval:${quoteId}`,
  };
}
