import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import {
  AUTH_RATE_LIMIT_MAX,
  AUTH_RATE_LIMIT_MESSAGE,
  AUTH_RATE_LIMIT_WINDOW_MS,
  LOGOUT_RATE_LIMIT_MAX,
  createAuthLimiter,
  createLogoutLimiter,
} from "./auth-limiter.js";
import { createAuthRouter, type AuthRouteQuery } from "../routes/auth.js";

async function withLimitedApp(
  max: number,
  fn: (url: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.post(
    "/auth/register",
    createAuthLimiter({ max, validate: false }),
    (_req, res) => {
      res.status(201).json({ ok: true });
    },
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const { port } = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${port}/auth/register`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

async function post(url: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, { method: "POST" });
  return { status: res.status, body: await res.json() };
}

describe("authLimiter config", () => {
  it("matches the existing login/refresh cap (6 per 15 minutes)", () => {
    assert.equal(AUTH_RATE_LIMIT_MAX, 6);
    assert.equal(AUTH_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000);
    assert.deepEqual(AUTH_RATE_LIMIT_MESSAGE, {
      error: "Too many attempts, please try again later",
    });
  });
});

describe("createAuthLimiter", () => {
  it("allows requests up to the cap", async () => {
    await withLimitedApp(3, async (url) => {
      for (let i = 0; i < 3; i++) {
        const res = await post(url);
        assert.equal(res.status, 201);
        assert.deepEqual(res.body, { ok: true });
      }
    });
  });

  it("returns 429 with the auth message after the cap, including successful signups", async () => {
    await withLimitedApp(3, async (url) => {
      for (let i = 0; i < 3; i++) {
        const res = await post(url);
        assert.equal(res.status, 201);
      }

      const blocked = await post(url);
      assert.equal(blocked.status, 429);
      assert.deepEqual(blocked.body, AUTH_RATE_LIMIT_MESSAGE);
    });
  });

  it("does not share a store across limiter instances", async () => {
    const app = express();
    app.post("/a", createAuthLimiter({ max: 1, validate: false }), (_req, res) => {
      res.status(201).json({ bucket: "a" });
    });
    app.post("/b", createAuthLimiter({ max: 1, validate: false }), (_req, res) => {
      res.status(201).json({ bucket: "b" });
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });

    try {
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      assert.equal((await post(`${base}/a`)).status, 201);
      assert.equal((await post(`${base}/b`)).status, 201);
      assert.equal((await post(`${base}/a`)).status, 429);
      assert.equal((await post(`${base}/b`)).status, 429);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});

async function postJson(
  url: string,
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function withAuthRouter(
  router: express.Router,
  fn: (base: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use("/auth", router);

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
  }
}

describe("logoutLimiter config", () => {
  it("uses its own 30-per-15-minute cap", () => {
    assert.equal(LOGOUT_RATE_LIMIT_MAX, 30);
  });
});

describe("auth router rate-limit buckets", () => {
  it("keeps logout and auth limits in separate default buckets", async () => {
    const query: AuthRouteQuery = async () => ({ rows: [] });
    const router = createAuthRouter({
      query,
      withTransaction: async (fn) => fn(query),
    });

    await withAuthRouter(router, async (base) => {
      for (let i = 0; i < LOGOUT_RATE_LIMIT_MAX; i++) {
        const res = await postJson(`${base}/logout`, {});
        assert.equal(res.status, 200);
      }

      const blockedLogout = await postJson(`${base}/logout`, {});
      assert.equal(blockedLogout.status, 429);
      assert.deepEqual(blockedLogout.body, AUTH_RATE_LIMIT_MESSAGE);

      for (let i = 0; i < AUTH_RATE_LIMIT_MAX; i++) {
        const res = await postJson(`${base}/login`, { email: "a@b.com", password: "" });
        assert.equal(res.status, 400);
      }

      const blockedLogin = await postJson(`${base}/login`, { email: "a@b.com", password: "" });
      assert.equal(blockedLogin.status, 429);
      assert.deepEqual(blockedLogin.body, AUTH_RATE_LIMIT_MESSAGE);

      const blockedRegister = await postJson(`${base}/register`, {});
      assert.equal(blockedRegister.status, 429);

      const blockedRefresh = await postJson(`${base}/refresh`, {});
      assert.equal(blockedRefresh.status, 429);
    });
  });

  it("does not lock logout when login attempts hit authLimiter", async () => {
    const query: AuthRouteQuery = async () => ({ rows: [] });
    const router = createAuthRouter({
      query,
      withTransaction: async (fn) => fn(query),
      authLimiter: createAuthLimiter({ max: 2, validate: false }),
      logoutLimiter: createLogoutLimiter({ max: 2, validate: false }),
    });

    await withAuthRouter(router, async (base) => {
      assert.equal((await postJson(`${base}/login`, { email: "a@b.com", password: "" })).status, 400);
      assert.equal((await postJson(`${base}/login`, { email: "a@b.com", password: "" })).status, 400);
      assert.equal((await postJson(`${base}/login`, { email: "a@b.com", password: "" })).status, 429);

      assert.equal((await postJson(`${base}/logout`, {})).status, 200);
      assert.equal((await postJson(`${base}/logout`, {})).status, 200);
      const blockedLogout = await postJson(`${base}/logout`, {});
      assert.equal(blockedLogout.status, 429);
      assert.deepEqual(blockedLogout.body, AUTH_RATE_LIMIT_MESSAGE);
    });
  });
});
