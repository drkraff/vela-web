import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { createQuotesRouter } from "../routes/quotes-router.js";

const QUOTE_ID = "11111111-1111-4111-8111-111111111111";
const CONTRACTOR_A = "22222222-2222-4222-8222-222222222222";
const CONTRACTOR_B = "33333333-3333-4333-8333-333333333333";
const R2_KEYS = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
] as const;

async function listen(app: express.Express): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function withR2Env(): () => void {
  const previous = new Map<string, string | undefined>();
  for (const key of R2_KEYS) {
    previous.set(key, process.env[key]);
    process.env[key] = "test-value";
  }
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

describe("POST /quotes/:id/photos rate limit", () => {
  it("caps photo uploads at 60 per contractor, leaves contractor B unaffected, and runs before multer", async () => {
    const restoreEnv = withR2Env();
    const app = express();
    app.use(
      "/quotes",
      createQuotesRouter({
        authenticate: (req, _res, next) => {
          req.contractor = {
            contractorId: req.header("x-contractor-id") ?? CONTRACTOR_A,
            email: null,
            phone: null,
          };
          next();
        },
        query: async () => {
          throw new Error("query should not run without a file");
        },
        withTransaction: async () => {
          throw new Error("transaction should not run");
        },
      }),
    );
    const server = await listen(app);
    try {
      for (let i = 0; i < 60; i += 1) {
        const res = await fetch(`${server.url}/quotes/${QUOTE_ID}/photos`, {
          method: "POST",
          headers: { "x-contractor-id": CONTRACTOR_A },
          body: new FormData(),
        });
        assert.equal(res.status, 400);
      }

      const blocked = await fetch(`${server.url}/quotes/${QUOTE_ID}/photos`, {
        method: "POST",
        headers: { "x-contractor-id": CONTRACTOR_A },
        body: new FormData(),
      });
      assert.equal(blocked.status, 429);
      const blockedBody = (await blocked.json()) as { error?: string };
      assert.match(blockedBody.error ?? "", /too many/i);

      const oversizedForm = new FormData();
      oversizedForm.append(
        "photo",
        new Blob([Buffer.alloc(9 * 1024 * 1024)], { type: "image/jpeg" }),
        "big.jpg",
      );
      const blockedBeforeMulter = await fetch(`${server.url}/quotes/${QUOTE_ID}/photos`, {
        method: "POST",
        headers: { "x-contractor-id": CONTRACTOR_A },
        body: oversizedForm,
      });
      assert.equal(blockedBeforeMulter.status, 429);

      const contractorB = await fetch(`${server.url}/quotes/${QUOTE_ID}/photos`, {
        method: "POST",
        headers: { "x-contractor-id": CONTRACTOR_B },
        body: new FormData(),
      });
      assert.equal(contractorB.status, 400);

      const badId = await fetch(`${server.url}/quotes/not-a-uuid/photos`, {
        method: "POST",
        headers: { "x-contractor-id": CONTRACTOR_A },
        body: new FormData(),
      });
      assert.equal(badId.status, 404);

      restoreEnv();
      const gated = await fetch(`${server.url}/quotes/${QUOTE_ID}/photos`, {
        method: "POST",
        headers: { "x-contractor-id": CONTRACTOR_A },
        body: new FormData(),
      });
      assert.equal(gated.status, 503);
    } finally {
      restoreEnv();
      await server.close();
    }
  });
});
