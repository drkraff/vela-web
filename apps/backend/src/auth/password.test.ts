import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import bcrypt from "bcrypt";
import {
  DISPLAY_NAME_MAX_LENGTH,
  DUMMY_BCRYPT_HASH,
  PASSWORD_TOO_LONG,
  PASSWORD_TOO_SHORT,
  parseRegisterDisplayName,
  passwordExceedsBcryptLimit,
  passwordPolicyError,
} from "./password.js";
import { createAuthLimiter, createLogoutLimiter } from "./auth-limiter.js";
import { createAuthRouter, type AuthRouteQuery } from "../routes/auth.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** bcrypt only hashes the first 72 bytes. A longer password compares equal. */
const PREFIX = "a".repeat(72);
const TAIL = "EXTRA-SECRET";

describe("bcrypt 72-byte truncation", () => {
  it("treats a password and its 72-byte prefix as the same secret", async () => {
    const hash = await bcrypt.hash(PREFIX + TAIL, 4);
    assert.equal(await bcrypt.compare(PREFIX, hash), true);
    assert.equal(Buffer.byteLength(PREFIX), 72);
    assert.equal(passwordExceedsBcryptLimit(PREFIX), false);
    assert.equal(passwordExceedsBcryptLimit(PREFIX + TAIL), true);
  });
});

describe("passwordPolicyError", () => {
  it("keeps the short-password message and rejects more than 72 bytes", () => {
    assert.equal(passwordPolicyError("short"), PASSWORD_TOO_SHORT);
    assert.equal(passwordPolicyError(PREFIX), null);
    assert.equal(passwordPolicyError(PREFIX + "x"), PASSWORD_TOO_LONG);
  });
});

describe("auth routes enforce the bcrypt byte limit", () => {
  it("register uses passwordPolicyError and login rejects an overlong password before bcrypt.compare", () => {
    const source = readFileSync(path.join(here, "../routes/auth.ts"), "utf8");
    assert.match(source, /passwordPolicyError\(/);
    const login = source.slice(source.indexOf("POST /login"));
    const limitAt = login.indexOf("passwordExceedsBcryptLimit");
    const compareAt = login.indexOf("bcrypt.compare");
    assert.ok(limitAt >= 0);
    assert.ok(compareAt > limitAt);
  });
});

async function withAuthServer(
  deps: {
    query: AuthRouteQuery;
    withTransaction?: <T>(fn: (q: AuthRouteQuery) => Promise<T>) => Promise<T>;
  },
  fn: (base: string) => Promise<void>,
): Promise<void> {
  const prevSecret = process.env["JWT_ACCESS_SECRET"];
  process.env["JWT_ACCESS_SECRET"] = "test-secret-for-auth-routes-only";
  const app = express();
  app.use(express.json());
  app.use(
    "/auth",
    createAuthRouter({
      query: deps.query,
      withTransaction: deps.withTransaction ?? (async (work) => work(deps.query)),
      authLimiter: createAuthLimiter({ max: 100, validate: false }),
      logoutLimiter: createLogoutLimiter({ max: 100, validate: false }),
    }),
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const { port } = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${port}/auth`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    if (prevSecret === undefined) {
      delete process.env["JWT_ACCESS_SECRET"];
    } else {
      process.env["JWT_ACCESS_SECRET"] = prevSecret;
    }
  }
}

async function postJson(
  url: string,
  body: unknown,
): Promise<{ status: number; body: Record<string, unknown>; ms: number }> {
  const start = performance.now();
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const ms = performance.now() - start;
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, ms };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function contractorRow(passwordHash: string) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    email: "known@example.com",
    phone: null,
    display_name: "Known",
    trade: null,
    hourly_rate_cents: null,
    markup_percent: null,
    currency_code: "USD",
    unit_system: "imperial",
    vat_percent: 0,
    country_code: "US",
    password_hash: passwordHash,
  };
}

describe("DUMMY_BCRYPT_HASH and parseRegisterDisplayName", () => {
  it("uses a valid cost-12 bcrypt hash", () => {
    assert.equal(bcrypt.getRounds(DUMMY_BCRYPT_HASH), 12);
    assert.equal(DISPLAY_NAME_MAX_LENGTH, 120);
  });

  it("validates and trims register displayName", () => {
    assert.deepEqual(parseRegisterDisplayName(undefined), { ok: true, value: null });
    assert.deepEqual(parseRegisterDisplayName(null), { ok: true, value: null });
    assert.deepEqual(parseRegisterDisplayName("   "), { ok: true, value: null });
    assert.deepEqual(parseRegisterDisplayName("  Acme Plumbing  "), {
      ok: true,
      value: "Acme Plumbing",
    });
    assert.deepEqual(parseRegisterDisplayName("a".repeat(120)), {
      ok: true,
      value: "a".repeat(120),
    });
    assert.equal(parseRegisterDisplayName("a".repeat(121)).ok, false);
    assert.equal(parseRegisterDisplayName(123).ok, false);
    assert.equal(parseRegisterDisplayName({}).ok, false);
    assert.equal(parseRegisterDisplayName([]).ok, false);
  });
});

describe("auth routes input validation and timing guard", () => {
  it("rejects non-string password on login with 400 without querying", async () => {
    let calls = 0;
    await withAuthServer(
      {
        query: async () => {
          calls += 1;
          return { rows: [] };
        },
      },
      async (base) => {
        for (const bad of [123, {}, [], true, false, null, ""]) {
          const res = await postJson(`${base}/login`, {
            email: "known@example.com",
            password: bad,
          });
          assert.equal(res.status, 400);
          assert.equal(res.body["error"], "Password is required");
        }
        assert.equal(calls, 0);
      },
    );
  });

  it("runs a cost-12 dummy compare on unknown-account login", async () => {
    const knownHash = await bcrypt.hash("correct-password", 12);
    await withAuthServer(
      {
        query: async (_sql, params) => {
          if (params?.[0] === "known@example.com") {
            return { rows: [contractorRow(knownHash)] };
          }
          return { rows: [] };
        },
      },
      async (base) => {
        const knownTimes: number[] = [];
        const unknownTimes: number[] = [];
        for (let i = 0; i < 3; i++) {
          const known = await postJson(`${base}/login`, {
            email: "known@example.com",
            password: "wrong-password",
          });
          assert.equal(known.status, 401);
          assert.deepEqual(known.body, { error: "Invalid credentials" });
          knownTimes.push(known.ms);

          const unknown = await postJson(`${base}/login`, {
            email: "missing@example.com",
            password: "wrong-password",
          });
          assert.equal(unknown.status, 401);
          assert.deepEqual(unknown.body, { error: "Invalid credentials" });
          unknownTimes.push(unknown.ms);
        }
        const ratio = median(unknownTimes) / median(knownTimes);
        assert.ok(ratio >= 0.5 && ratio <= 2.0, `unexpected timing ratio ${ratio}`);
      },
    );
  });

  it("handles missing, empty, and non-string refreshToken on refresh and logout", async () => {
    let calls = 0;
    await withAuthServer(
      {
        query: async () => {
          calls += 1;
          return { rows: [] };
        },
      },
      async (base) => {
        for (const body of [{}, { refreshToken: null }, { refreshToken: "" }]) {
          const res = await postJson(`${base}/refresh`, body);
          assert.equal(res.status, 400);
          assert.deepEqual(res.body, { error: "refreshToken is required" });
        }
        for (const bad of [123, 0, false, true, {}, []]) {
          const refreshRes = await postJson(`${base}/refresh`, { refreshToken: bad });
          assert.equal(refreshRes.status, 400);
          const logoutRes = await postJson(`${base}/logout`, { refreshToken: bad });
          assert.equal(logoutRes.status, 400);
        }
        for (const body of [{}, { refreshToken: null }, { refreshToken: "" }]) {
          const res = await postJson(`${base}/logout`, body);
          assert.equal(res.status, 200);
          assert.deepEqual(res.body, { message: "Logged out" });
        }
        assert.equal(calls, 0);

        const validLogout = await postJson(`${base}/logout`, { refreshToken: "opaque-token" });
        assert.equal(validLogout.status, 200);
        assert.deepEqual(validLogout.body, { message: "Logged out" });
        assert.equal(calls, 1);
      },
    );
  });

  it("caps register displayName at 120 characters and keeps 409 Account already exists", async () => {
    const insertedDisplayNames: unknown[] = [];
    let duplicate = false;
    await withAuthServer(
      {
        query: async (sql, params) => {
          if (sql.includes("INSERT INTO contractors")) {
            if (duplicate) {
              const err = new Error("duplicate") as Error & { code?: string };
              err.code = "23505";
              throw err;
            }
            insertedDisplayNames.push(params?.[3]);
            return { rows: [contractorRow("hash")] };
          }
          return { rows: [] };
        },
      },
      async (base) => {
        for (const bad of ["a".repeat(121), 123, {}, [], true]) {
          const res = await postJson(`${base}/register`, {
            email: "new@example.com",
            password: "strong-password",
            displayName: bad,
          });
          assert.equal(res.status, 400);
        }
        assert.equal(insertedDisplayNames.length, 0);

        const missing = await postJson(`${base}/register`, {
          email: "new@example.com",
          password: "strong-password",
        });
        assert.equal(missing.status, 201);

        const maxName = "a".repeat(120);
        const ok = await postJson(`${base}/register`, {
          email: "new2@example.com",
          password: "strong-password",
          displayName: `  ${maxName}  `,
        });
        assert.equal(ok.status, 201);
        assert.deepEqual(insertedDisplayNames, [null, maxName]);

        duplicate = true;
        const conflict = await postJson(`${base}/register`, {
          email: "new2@example.com",
          password: "strong-password",
        });
        assert.equal(conflict.status, 409);
        assert.deepEqual(conflict.body, { error: "Account already exists" });
      },
    );
  });
});
