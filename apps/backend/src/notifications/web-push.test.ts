import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PUSH_ENDPOINT_MAX_LENGTH,
  buildApprovalPushPayload,
  resolveVapidConfig,
  validatePushSubscription,
  type ApprovalPushPayloadInput,
} from "./web-push.js";

const VALID_SUB = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc-123",
  keys: {
    p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
    auth: "tBHItJI5svbpez7KI4CCXg",
  },
};

describe("validatePushSubscription", () => {
  it("accepts a valid HTTPS push subscription and strips extra fields", () => {
    const result = validatePushSubscription({
      ...VALID_SUB,
      expirationTime: null,
      extra: "ignored",
      keys: {
        ...VALID_SUB.keys,
        extraKey: "ignored",
      },
    });
    assert.deepEqual(result, {
      ok: true,
      subscription: VALID_SUB,
    });
  });

  it("trims whitespace around endpoint and keys", () => {
    const result = validatePushSubscription({
      endpoint: `  ${VALID_SUB.endpoint}  `,
      keys: {
        p256dh: `  ${VALID_SUB.keys.p256dh}  `,
        auth: `  ${VALID_SUB.keys.auth}  `,
      },
    });
    assert.deepEqual(result, {
      ok: true,
      subscription: VALID_SUB,
    });
  });

  it("rejects non-object inputs", () => {
    for (const raw of [null, undefined, "https://example.com", 42, []]) {
      const result = validatePushSubscription(raw);
      assert.equal(result.ok, false);
    }
  });

  it("rejects non-HTTPS or invalid endpoints", () => {
    const badEndpoints = [
      "",
      "   ",
      "http://fcm.googleapis.com/fcm/send/abc",
      "javascript:alert(1)",
      "not-a-url",
      `https://example.com/${"a".repeat(PUSH_ENDPOINT_MAX_LENGTH)}`,
    ];
    for (const endpoint of badEndpoints) {
      const result = validatePushSubscription({
        endpoint,
        keys: VALID_SUB.keys,
      });
      assert.equal(result.ok, false, `expected rejection for endpoint: ${endpoint}`);
    }
  });

  it("rejects missing or empty keys", () => {
    assert.equal(
      validatePushSubscription({ endpoint: VALID_SUB.endpoint }).ok,
      false,
    );
    assert.equal(
      validatePushSubscription({ endpoint: VALID_SUB.endpoint, keys: null }).ok,
      false,
    );
    assert.equal(
      validatePushSubscription({
        endpoint: VALID_SUB.endpoint,
        keys: { p256dh: "", auth: VALID_SUB.keys.auth },
      }).ok,
      false,
    );
    assert.equal(
      validatePushSubscription({
        endpoint: VALID_SUB.endpoint,
        keys: { p256dh: "   ", auth: VALID_SUB.keys.auth },
      }).ok,
      false,
    );
    assert.equal(
      validatePushSubscription({
        endpoint: VALID_SUB.endpoint,
        keys: { p256dh: VALID_SUB.keys.p256dh, auth: "" },
      }).ok,
      false,
    );
    assert.equal(
      validatePushSubscription({
        endpoint: VALID_SUB.endpoint,
        keys: { p256dh: VALID_SUB.keys.p256dh, auth: "   " },
      }).ok,
      false,
    );
  });
});

describe("resolveVapidConfig", () => {
  it("returns trimmed config when all VAPID env vars are present", () => {
    const config = resolveVapidConfig({
      VAPID_PUBLIC_KEY: "  pub-key  ",
      VAPID_PRIVATE_KEY: "  priv-key  ",
      VAPID_SUBJECT: "  mailto:alerts@vela.app  ",
    });
    assert.deepEqual(config, {
      publicKey: "pub-key",
      privateKey: "priv-key",
      subject: "mailto:alerts@vela.app",
    });
  });

  it("returns null cleanly when any VAPID env var is missing or blank", () => {
    assert.equal(resolveVapidConfig({}), null);
    assert.equal(
      resolveVapidConfig({
        VAPID_PUBLIC_KEY: "pub",
        VAPID_PRIVATE_KEY: "priv",
      }),
      null,
    );
    assert.equal(
      resolveVapidConfig({
        VAPID_PUBLIC_KEY: "pub",
        VAPID_PRIVATE_KEY: "   ",
        VAPID_SUBJECT: "mailto:alerts@vela.app",
      }),
      null,
    );
    assert.equal(
      resolveVapidConfig({
        VAPID_PUBLIC_KEY: "",
        VAPID_PRIVATE_KEY: "priv",
        VAPID_SUBJECT: "mailto:alerts@vela.app",
      }),
      null,
    );
  });
});

describe("buildApprovalPushPayload", () => {
  const QUOTE_ID = "11111111-1111-4111-8111-111111111111";

  it("builds approved payload with USD currency formatting", () => {
    const payload = buildApprovalPushPayload({
      quoteId: QUOTE_ID,
      decision: "approved",
      customerName: "Maria Alvarez",
      jobTitle: "Kitchen rough-in",
      totalCents: 125000,
      currencyCode: "USD",
    });
    assert.deepEqual(payload, {
      title: "Quote approved",
      body: "Maria Alvarez approved Kitchen rough-in — $1,250.00",
      url: `/view/${QUOTE_ID}`,
      tag: `quote-approval:${QUOTE_ID}`,
    });
  });

  it("builds declined payload with ILS currency formatting", () => {
    const payload = buildApprovalPushPayload({
      quoteId: QUOTE_ID,
      decision: "declined",
      customerName: "Dana Levi",
      jobTitle: "Panel upgrade",
      totalCents: 45050,
      currencyCode: "ILS",
    });
    assert.deepEqual(payload, {
      title: "Quote declined",
      body: "Dana Levi declined Panel upgrade — ₪450.50",
      url: `/view/${QUOTE_ID}`,
      tag: `quote-approval:${QUOTE_ID}`,
    });
  });

  it("falls back cleanly when customerName, jobTitle, or currencyCode are missing", () => {
    const payload = buildApprovalPushPayload({
      quoteId: QUOTE_ID,
      decision: "approved",
      customerName: "   ",
      jobTitle: null,
      totalCents: 8900,
    });
    assert.deepEqual(payload, {
      title: "Quote approved",
      body: "Customer approved your quote — ₪89.00",
      url: `/view/${QUOTE_ID}`,
      tag: `quote-approval:${QUOTE_ID}`,
    });
  });

  it("never leaks private notes, phone numbers, or transcripts", () => {
    const noisyInput = {
      quoteId: QUOTE_ID,
      decision: "approved",
      customerName: "Alex Rivera",
      jobTitle: "Bath remodel",
      totalCents: 210000,
      currencyCode: "USD",
      privateNote: "SECRET_PRIVATE_NOTE_42",
      internalNote: "SECRET_INTERNAL_NOTE_99",
      customerPhone: "+15551234567",
      phone: "555-987-6543",
      transcript: "SECRET_VOICE_TRANSCRIPT_TEXT",
    } as ApprovalPushPayloadInput;

    const payload = buildApprovalPushPayload(noisyInput);
    assert.deepEqual(Object.keys(payload).sort(), ["body", "tag", "title", "url"]);
    const serialized = JSON.stringify(payload);
    assert.equal(serialized.includes("SECRET_PRIVATE_NOTE_42"), false);
    assert.equal(serialized.includes("SECRET_INTERNAL_NOTE_99"), false);
    assert.equal(serialized.includes("+15551234567"), false);
    assert.equal(serialized.includes("555-987-6543"), false);
    assert.equal(serialized.includes("SECRET_VOICE_TRANSCRIPT_TEXT"), false);
  });
});
