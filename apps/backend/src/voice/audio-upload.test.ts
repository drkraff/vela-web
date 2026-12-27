import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import jwt from "jsonwebtoken";
import {
  VOICE_AUDIO_BYTES_ERROR,
  VOICE_MIME_ERROR,
  VOICE_UPLOAD_RATE_LIMIT_MAX,
  VOICE_UPLOAD_RATE_LIMIT_MESSAGE,
  VOICE_UPLOAD_RATE_LIMIT_WINDOW_MS,
  audioBytesMatchMime,
  createVoiceUploadLimiter,
  voiceAudioMimeError,
  voiceAudioR2Key,
} from "./audio-upload.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const CONTRACTOR_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONTRACTOR_B = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CONTRACTOR_C = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CONTRACTOR_D = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const CONTRACTOR_E = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const FILE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TEST_JWT_SECRET = "test-voice-upload-secret-not-for-prod";

const MP4_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18,
  0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d,
]);
const WEBM_BYTES = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
const OGG_BYTES = Buffer.from("OggS\x00\x02\x00\x00", "latin1");
const WAV_BYTES = Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ", "latin1");
const ID3_BYTES = Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x00", "latin1");
const MP3_SYNC_BYTES = Buffer.from([0xff, 0xfb, 0x90, 0x00]);
const ADTS_MPEG4_BYTES = Buffer.from([0xff, 0xf1, 0x50, 0x80]);
const ADTS_MPEG2_BYTES = Buffer.from([0xff, 0xf9, 0x50, 0x80]);
const ADIF_BYTES = Buffer.from("ADIF\x00\x00\x00\x00", "latin1");
const CAF_BYTES = Buffer.from("caff\x00\x01\x00\x00", "latin1");
const HTML_BYTES = Buffer.from("<!doctype html><html><body>x</body></html>");
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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

function signToken(contractorId: string): string {
  return jwt.sign(
    { contractorId, email: null, phone: null },
    TEST_JWT_SECRET,
    { algorithm: "HS256", expiresIn: "15m" },
  );
}

function audioForm(bytes: Buffer, filename: string, mime: string): FormData {
  const form = new FormData();
  form.append("audio", new Blob([new Uint8Array(bytes)], { type: mime }), filename);
  return form;
}

describe("voiceAudioMimeError", () => {
  it("accepts the mobile audio/mp4 upload and rejects HTML", () => {
    assert.equal(voiceAudioMimeError("audio/mp4"), null);
    assert.equal(voiceAudioMimeError("audio/mp4; codecs=mp4a.40.2"), null);
    assert.equal(voiceAudioMimeError("text/html"), VOICE_MIME_ERROR);
    assert.equal(voiceAudioMimeError(""), VOICE_MIME_ERROR);
  });
});

describe("audioBytesMatchMime", () => {
  it("accepts matching container headers and normalizes codec parameters", () => {
    assert.equal(audioBytesMatchMime(MP4_BYTES, "audio/mp4"), true);
    assert.equal(audioBytesMatchMime(MP4_BYTES, "audio/mp4; codecs=mp4a.40.2"), true);
    assert.equal(audioBytesMatchMime(MP4_BYTES, "audio/m4a"), true);
    assert.equal(audioBytesMatchMime(MP4_BYTES, "audio/x-m4a"), true);
    assert.equal(audioBytesMatchMime(WEBM_BYTES, "audio/webm"), true);
    assert.equal(audioBytesMatchMime(WEBM_BYTES, "audio/webm;codecs=opus"), true);
    assert.equal(audioBytesMatchMime(OGG_BYTES, "audio/ogg"), true);
    assert.equal(audioBytesMatchMime(OGG_BYTES, "audio/ogg; codecs=opus"), true);
    assert.equal(audioBytesMatchMime(WAV_BYTES, "audio/wav"), true);
    assert.equal(audioBytesMatchMime(WAV_BYTES, "audio/x-wav"), true);
    assert.equal(audioBytesMatchMime(ID3_BYTES, "audio/mpeg"), true);
    assert.equal(audioBytesMatchMime(MP3_SYNC_BYTES, "audio/mp3"), true);
    assert.equal(audioBytesMatchMime(MP3_SYNC_BYTES, "audio/mpeg; charset=binary"), true);
    assert.equal(audioBytesMatchMime(ADTS_MPEG4_BYTES, "audio/aac"), true);
    assert.equal(audioBytesMatchMime(ADTS_MPEG2_BYTES, "audio/aac"), true);
    assert.equal(audioBytesMatchMime(ADIF_BYTES, "audio/aac"), true);
    assert.equal(audioBytesMatchMime(ID3_BYTES, "audio/aac"), true);
    assert.equal(audioBytesMatchMime(MP4_BYTES, "audio/aac"), true);
    assert.equal(audioBytesMatchMime(CAF_BYTES, "audio/x-caf"), true);
  });

  it("rejects empty buffers, spoofed bytes, reserved MPEG sync, and unknown mimes", () => {
    for (const mime of [
      "audio/mp4",
      "audio/m4a",
      "audio/x-m4a",
      "audio/webm",
      "audio/ogg",
      "audio/wav",
      "audio/x-wav",
      "audio/mpeg",
      "audio/mp3",
      "audio/aac",
      "audio/x-caf",
    ]) {
      assert.equal(audioBytesMatchMime(Buffer.alloc(0), mime), false, `empty ${mime}`);
      assert.equal(audioBytesMatchMime(HTML_BYTES, mime), false, `html ${mime}`);
      assert.equal(audioBytesMatchMime(PNG_BYTES, mime), false, `png ${mime}`);
    }
    assert.equal(audioBytesMatchMime(WAV_BYTES, "audio/mp4"), false);
    assert.equal(audioBytesMatchMime(WEBM_BYTES, "audio/ogg"), false);
    assert.equal(audioBytesMatchMime(Buffer.from([0xff, 0xff, 0xff, 0xff]), "audio/mpeg"), false);
    assert.equal(audioBytesMatchMime(Buffer.from([0xff, 0xe8, 0x90, 0x00]), "audio/mpeg"), false);
    assert.equal(audioBytesMatchMime(Buffer.from([0xff, 0xf8, 0x90, 0x00]), "audio/mpeg"), false);
    assert.equal(audioBytesMatchMime(Buffer.from([0xff, 0xfb, 0xf0, 0x00]), "audio/mpeg"), false);
    assert.equal(audioBytesMatchMime(Buffer.from([0xff, 0xfb, 0x0c, 0x00]), "audio/mpeg"), false);
    assert.equal(audioBytesMatchMime(MP4_BYTES, "text/html"), false);
    assert.equal(audioBytesMatchMime(MP4_BYTES, ""), false);
  });
});

describe("createVoiceUploadLimiter", () => {
  it("uses 20 uploads per 15 minutes and limits per contractor", async () => {
    assert.equal(VOICE_UPLOAD_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000);
    assert.equal(VOICE_UPLOAD_RATE_LIMIT_MAX, 20);
    const app = express();
    app.post(
      "/voice/upload",
      (req, _res, next) => {
        req.contractor = {
          contractorId: req.header("x-contractor-id") ?? CONTRACTOR_ID,
          email: null,
          phone: null,
        };
        next();
      },
      createVoiceUploadLimiter({ max: 2, validate: false }),
      (_req, res) => {
        res.status(202).json({ ok: true });
      },
    );
    const server = await listen(app);
    try {
      for (let i = 0; i < 2; i += 1) {
        const res = await fetch(`${server.url}/voice/upload`, {
          method: "POST",
          headers: { "x-contractor-id": CONTRACTOR_ID },
        });
        assert.equal(res.status, 202);
      }
      const blocked = await fetch(`${server.url}/voice/upload`, {
        method: "POST",
        headers: { "x-contractor-id": CONTRACTOR_ID },
      });
      assert.equal(blocked.status, 429);
      assert.deepEqual(await blocked.json(), VOICE_UPLOAD_RATE_LIMIT_MESSAGE);

      const other = await fetch(`${server.url}/voice/upload`, {
        method: "POST",
        headers: { "x-contractor-id": CONTRACTOR_B },
      });
      assert.equal(other.status, 202);
    } finally {
      await server.close();
    }
  });
});

describe("voiceAudioR2Key", () => {
  it("builds an audio key only from UUIDs", () => {
    assert.equal(
      voiceAudioR2Key(CONTRACTOR_ID, FILE_ID),
      `audio/${CONTRACTOR_ID}/${FILE_ID}.m4a`,
    );
    assert.throws(() => voiceAudioR2Key("../evil", FILE_ID), /invalid audio key/);
    assert.throws(() => voiceAudioR2Key(CONTRACTOR_ID, "not-a-uuid"), /invalid audio key/);
  });
});

describe("voice upload route", () => {
  it("checks the mime and builds the key before uploadToR2", () => {
    const source = readFileSync(path.join(here, "../routes/voice.ts"), "utf8");
    const route = source.slice(source.indexOf("'/upload'"));
    const mimeAt = route.indexOf("voiceAudioMimeError(");
    const keyAt = route.indexOf("voiceAudioR2Key(");
    const uploadAt = route.indexOf("uploadToR2(");
    assert.ok(mimeAt >= 0);
    assert.ok(keyAt > mimeAt);
    assert.ok(uploadAt > keyAt);
  });
});

describe("POST /voice/upload HTTP behavior", () => {
  const envOverrides: Record<string, string> = {
    DATABASE_URL: "postgres://user:pass@127.0.0.1:1/test",
    JWT_ACCESS_SECRET: TEST_JWT_SECRET,
    VOICE_PROVIDER: "openai",
    OPENAI_API_KEY: "test-key",
    R2_ACCOUNT_ID: "test-account",
    R2_ACCESS_KEY_ID: "test-access",
    R2_SECRET_ACCESS_KEY: "test-secret",
    R2_BUCKET: "test-bucket",
  };

  async function withVoiceServer(run: (url: string) => Promise<void>): Promise<void> {
    const previous = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(envOverrides)) {
      previous.set(key, process.env[key]);
      process.env[key] = value;
    }
    const { router } = await import("../routes/voice.js");
    const app = express();
    app.use("/voice", router);
    const server = await listen(app);
    try {
      await run(server.url);
    } finally {
      await server.close();
      for (const [key, value] of previous.entries()) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  it("rejects empty and mismatched audio files with 400 before storage or DB", async () => {
    await withVoiceServer(async (url) => {
      const auth = { authorization: `Bearer ${signToken(CONTRACTOR_C)}` };

      const emptyRes = await fetch(`${url}/voice/upload`, {
        method: "POST",
        headers: auth,
        body: audioForm(Buffer.alloc(0), "empty.m4a", "audio/mp4"),
      });
      assert.equal(emptyRes.status, 400);

      const spoofMp4 = await fetch(`${url}/voice/upload`, {
        method: "POST",
        headers: auth,
        body: audioForm(HTML_BYTES, "fake.m4a", "audio/mp4"),
      });
      assert.equal(spoofMp4.status, 400);
      assert.deepEqual(await spoofMp4.json(), { error: VOICE_AUDIO_BYTES_ERROR });

      const spoofWebm = await fetch(`${url}/voice/upload`, {
        method: "POST",
        headers: auth,
        body: audioForm(HTML_BYTES, "fake.webm", "audio/webm;codecs=opus"),
      });
      assert.equal(spoofWebm.status, 400);
      assert.deepEqual(await spoofWebm.json(), { error: VOICE_AUDIO_BYTES_ERROR });

      const spoofOgg = await fetch(`${url}/voice/upload`, {
        method: "POST",
        headers: auth,
        body: audioForm(PNG_BYTES, "fake.ogg", "audio/ogg"),
      });
      assert.equal(spoofOgg.status, 400);
      assert.deepEqual(await spoofOgg.json(), { error: VOICE_AUDIO_BYTES_ERROR });
    });
  });

  it("returns 429 before multer parses a malformed multipart body and scopes per contractor", async () => {
    await withVoiceServer(async (url) => {
      const authD = { authorization: `Bearer ${signToken(CONTRACTOR_D)}` };
      const authE = { authorization: `Bearer ${signToken(CONTRACTOR_E)}` };
      const malformedHeaders = {
        ...authD,
        "content-type": "multipart/form-data; boundary=broken",
      };

      const firstMalformed = await fetch(`${url}/voice/upload`, {
        method: "POST",
        headers: malformedHeaders,
        body: "--broken\r\nContent-Disposition: form-data; name=\"audio\"\r\n\r\ntruncated",
      });
      assert.equal(firstMalformed.status, 500);

      for (let i = 1; i < VOICE_UPLOAD_RATE_LIMIT_MAX; i += 1) {
        const res = await fetch(`${url}/voice/upload`, {
          method: "POST",
          headers: authD,
          body: new FormData(),
        });
        assert.equal(res.status, 400);
      }

      const limitedMalformed = await fetch(`${url}/voice/upload`, {
        method: "POST",
        headers: malformedHeaders,
        body: "--broken\r\nContent-Disposition: form-data; name=\"audio\"\r\n\r\ntruncated",
      });
      assert.equal(limitedMalformed.status, 429);
      assert.deepEqual(await limitedMalformed.json(), VOICE_UPLOAD_RATE_LIMIT_MESSAGE);

      const otherContractor = await fetch(`${url}/voice/upload`, {
        method: "POST",
        headers: authE,
        body: new FormData(),
      });
      assert.equal(otherContractor.status, 400);
    });
  });
});
