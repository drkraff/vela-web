import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import {
  CORS_WILDCARD_IGNORED_MSG,
  PWA_CONTENT_SECURITY_POLICY,
  applyCors,
  isApiPath,
  mountWebApp,
} from "./web-app.js";
import { applyApiHardening } from "./api-hardening.js";
import { audioExtensionForMime, audioMimeAndFilenameForKey, voiceAudioR2Key } from "../voice/audio-upload.js";
import { normalizeJobTitle, parseOptionalJobTitle } from "../quotes/customer-fields.js";

describe("web-app API routing guard", () => {
  it("recognizes API and public approval paths so SPA fallback never intercepts them", () => {
    assert.equal(isApiPath("/auth/login"), true);
    assert.equal(isApiPath("/quotes"), true);
    assert.equal(isApiPath("/quotes/123/send"), true);
    assert.equal(isApiPath("/q/some-token"), true);
    assert.equal(isApiPath("/voice/upload"), true);
    assert.equal(isApiPath("/health"), true);
    assert.equal(isApiPath("/ready"), true);
  });

  it("allows client-side PWA routes to fall back to index.html", () => {
    assert.equal(isApiPath("/"), false);
    assert.equal(isApiPath("/draft/abc"), false);
    assert.equal(isApiPath("/record"), false);
    assert.equal(isApiPath("/my-catalog"), false);
    assert.equal(isApiPath("/settings"), false);
  });
});

describe("browser audio MIME and extension preservation", () => {
  it("maps webm, mp4, ogg, wav and falls back to m4a", () => {
    assert.equal(audioExtensionForMime("audio/webm;codecs=opus"), "webm");
    assert.equal(audioExtensionForMime("audio/mp4"), "mp4");
    assert.equal(audioExtensionForMime("audio/ogg"), "ogg");
    assert.equal(audioExtensionForMime(undefined), "m4a");
  });

  it("preserves extension in R2 key and resolves MIME + filename for STT", () => {
    const cid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const fid = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const webmKey = voiceAudioR2Key(cid, fid, "audio/webm;codecs=opus");
    assert.equal(webmKey, `audio/${cid}/${fid}.webm`);
    assert.deepEqual(audioMimeAndFilenameForKey(webmKey), {
      mime: "audio/webm",
      filename: "audio.webm",
    });
    assert.deepEqual(audioMimeAndFilenameForKey(`audio/${cid}/${fid}.m4a`), {
      mime: "audio/m4a",
      filename: "audio.m4a",
    });
  });
});

describe("jobTitle parsing and normalization", () => {
  it("trims non-empty values and normalizes whitespace to null", () => {
    assert.equal(normalizeJobTitle("  Kitchen + bath rough-in  "), "Kitchen + bath rough-in");
    assert.equal(normalizeJobTitle("   "), null);
    assert.equal(normalizeJobTitle(null), null);
    assert.deepEqual(parseOptionalJobTitle("Water heater swap"), {
      ok: true,
      jobTitle: "Water heater swap",
    });
    assert.deepEqual(parseOptionalJobTitle(null), { ok: true, jobTitle: null });
    assert.equal(parseOptionalJobTitle("x".repeat(201)).ok, false);
  });
});

async function listen(app: express.Express): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    }),
  };
}

describe("PWA CSP headers", () => {
  it("sends the PWA CSP on static files and SPA fallback without overriding API CSP", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vela-web-csp-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "assets"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "index.html"), "<!doctype html><title>Vela</title>");
      fs.writeFileSync(path.join(tmpDir, "sw.js"), "self.addEventListener('fetch', () => {});");
      fs.writeFileSync(path.join(tmpDir, "assets", "app.js"), "console.log('ok');");

      const app = express();
      applyApiHardening(app, "production");
      app.get("/health", (_req, res) => {
        res.json({ ok: true });
      });
      assert.equal(mountWebApp(app, tmpDir), true);

      const server = await listen(app);
      try {
        for (const reqPath of ["/", "/draft/abc", "/sw.js", "/assets/app.js", "/index.html"]) {
          const res = await fetch(`${server.url}${reqPath}`);
          assert.equal(res.status, 200, reqPath);
          const csp = res.headers.get("content-security-policy") ?? "";
          assert.equal(csp, PWA_CONTENT_SECURITY_POLICY, reqPath);
          assert.match(csp, /script-src 'self'/, reqPath);
          assert.match(csp, /connect-src 'self' data:/, reqPath);
          assert.match(csp, /img-src 'self' data: blob:/, reqPath);
          assert.match(csp, /media-src 'self' blob:/, reqPath);
          assert.match(csp, /frame-ancestors 'none'/, reqPath);
          assert.equal(res.headers.get("strict-transport-security"), "max-age=31536000", reqPath);
        }

        const health = await fetch(`${server.url}/health`);
        assert.equal(health.status, 200);
        assert.equal(
          health.headers.get("content-security-policy"),
          "default-src 'none'; frame-ancestors 'none'",
        );
      } finally {
        await server.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("applyCors wildcard handling", () => {
  it("ignores wildcard origins in production while honoring explicit origins", async () => {
    const warnings: string[] = [];
    const wildcardOnly = express();
    applyCors(wildcardOnly, "*", "production", (msg) => warnings.push(msg));
    wildcardOnly.get("/ping", (_req, res) => res.json({ ok: true }));

    const mixed = express();
    applyCors(mixed, "https://app.example, *", "production", (msg) => warnings.push(msg));
    mixed.get("/ping", (_req, res) => res.json({ ok: true }));

    const devWildcard = express();
    applyCors(devWildcard, "*", "development", (msg) => warnings.push(msg));
    devWildcard.get("/ping", (_req, res) => res.json({ ok: true }));

    const s1 = await listen(wildcardOnly);
    const s2 = await listen(mixed);
    const s3 = await listen(devWildcard);
    try {
      const r1 = await fetch(`${s1.url}/ping`, { headers: { origin: "https://evil.example" } });
      assert.equal(r1.status, 200);
      assert.equal(r1.headers.get("access-control-allow-origin"), null);

      const r2Evil = await fetch(`${s2.url}/ping`, { headers: { origin: "https://evil.example" } });
      assert.equal(r2Evil.headers.get("access-control-allow-origin"), null);

      const r2Allowed = await fetch(`${s2.url}/ping`, { headers: { origin: "https://app.example" } });
      assert.equal(r2Allowed.headers.get("access-control-allow-origin"), "https://app.example");

      const r3 = await fetch(`${s3.url}/ping`, { headers: { origin: "https://any.example" } });
      assert.equal(r3.headers.get("access-control-allow-origin"), "*");

      assert.deepEqual(warnings, [CORS_WILDCARD_IGNORED_MSG, CORS_WILDCARD_IGNORED_MSG]);
    } finally {
      await s1.close();
      await s2.close();
      await s3.close();
    }
  });
});
