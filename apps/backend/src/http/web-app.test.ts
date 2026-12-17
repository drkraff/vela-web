import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isApiPath } from "./web-app.js";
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
