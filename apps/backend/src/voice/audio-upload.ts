import { rateLimit, type Options, type RateLimitRequestHandler } from "express-rate-limit";
import { sendRateLimitKey } from "../quotes/send-limiter.js";
import { isUuid } from "../uuid.js";

export const VOICE_MIME_ERROR =
  "audio must be an m4a, aac, mp3, wav, webm, ogg, or caf file";

export const VOICE_AUDIO_BYTES_ERROR =
  "audio contents do not match the declared audio type";

export const VOICE_UPLOAD_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const VOICE_UPLOAD_RATE_LIMIT_MAX = 20;
export const VOICE_UPLOAD_RATE_LIMIT_MESSAGE = {
  error: "Too many voice uploads, please try again later",
} as const;

const ALLOWED_AUDIO_MIMES = new Set([
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/aac",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/webm",
  "audio/ogg",
  "audio/x-caf",
]);

export function normalizeAudioMime(mime: string): string {
  return mime.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function voiceAudioMimeError(mime: unknown): string | null {
  if (typeof mime !== "string" || normalizeAudioMime(mime) === "") {
    return VOICE_MIME_ERROR;
  }
  if (!ALLOWED_AUDIO_MIMES.has(normalizeAudioMime(mime))) {
    return VOICE_MIME_ERROR;
  }
  return null;
}

const AUDIO_MIME_TO_EXT: Record<string, string> = {
  "audio/mp4": "mp4",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "aac",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/x-caf": "caf",
};

const AUDIO_EXT_TO_MIME: Record<string, string> = {
  mp4: "audio/mp4",
  m4a: "audio/m4a",
  aac: "audio/aac",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  webm: "audio/webm",
  ogg: "audio/ogg",
  caf: "audio/x-caf",
};

export function audioExtensionForMime(mime?: string | null): string {
  const normalized = typeof mime === "string" ? normalizeAudioMime(mime) : "";
  return AUDIO_MIME_TO_EXT[normalized] ?? "m4a";
}

export function audioMimeAndFilenameForKey(
  r2Key: string,
  explicitMime?: string | null,
): { mime: string; filename: string } {
  const normalizedExplicit =
    typeof explicitMime === "string" ? normalizeAudioMime(explicitMime) : "";
  if (normalizedExplicit && AUDIO_MIME_TO_EXT[normalizedExplicit]) {
    const ext = AUDIO_MIME_TO_EXT[normalizedExplicit]!;
    return { mime: normalizedExplicit, filename: `audio.${ext}` };
  }
  const match = /\.([a-z0-9]+)$/i.exec(r2Key);
  const ext = match?.[1]?.toLowerCase() ?? "m4a";
  const mime = AUDIO_EXT_TO_MIME[ext] ?? "audio/m4a";
  return { mime, filename: `audio.${ext}` };
}

export function voiceAudioR2Key(
  contractorId: string,
  fileId: string,
  mime?: string | null,
): string {
  if (!isUuid(contractorId) || !isUuid(fileId)) {
    throw new Error("invalid audio key");
  }
  const ext = audioExtensionForMime(mime);
  return `audio/${contractorId}/${fileId}.${ext}`;
}

function startsWithAscii(buffer: Buffer, value: string, offset = 0): boolean {
  return (
    buffer.length >= offset + value.length &&
    buffer.subarray(offset, offset + value.length).toString("ascii") === value
  );
}

function isFtyp(buffer: Buffer): boolean {
  return buffer.length >= 12 && startsWithAscii(buffer, "ftyp", 4);
}

function isEbml(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  );
}

function isWav(buffer: Buffer): boolean {
  return (
    buffer.length >= 12 &&
    startsWithAscii(buffer, "RIFF", 0) &&
    startsWithAscii(buffer, "WAVE", 8)
  );
}

function isMpegFrameSync(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0xff &&
    (buffer[1]! & 0xe0) === 0xe0 &&
    (buffer[1]! & 0x18) !== 0x08 &&
    (buffer[1]! & 0x06) !== 0x00 &&
    (buffer[2]! & 0xf0) !== 0xf0 &&
    (buffer[2]! & 0x0c) !== 0x0c
  );
}

function isAdtsFrameSync(buffer: Buffer): boolean {
  return buffer.length >= 2 && buffer[0] === 0xff && (buffer[1]! & 0xf6) === 0xf0;
}

export function audioBytesMatchMime(buffer: Buffer, mime: string): boolean {
  if (buffer.length === 0) return false;
  switch (normalizeAudioMime(mime)) {
    case "audio/mp4":
    case "audio/m4a":
    case "audio/x-m4a":
      return isFtyp(buffer);
    case "audio/webm":
      return isEbml(buffer);
    case "audio/ogg":
      return startsWithAscii(buffer, "OggS");
    case "audio/wav":
    case "audio/x-wav":
      return isWav(buffer);
    case "audio/mpeg":
    case "audio/mp3":
      return startsWithAscii(buffer, "ID3") || isMpegFrameSync(buffer);
    case "audio/aac":
      return (
        isAdtsFrameSync(buffer) ||
        startsWithAscii(buffer, "ADIF") ||
        startsWithAscii(buffer, "ID3") ||
        isFtyp(buffer)
      );
    case "audio/x-caf":
      return startsWithAscii(buffer, "caff");
    default:
      return false;
  }
}

export type VoiceUploadLimiterOverrides = Pick<
  Partial<Options>,
  "windowMs" | "limit" | "max" | "validate" | "store"
>;

export function createVoiceUploadLimiter(
  overrides: VoiceUploadLimiterOverrides = {},
): RateLimitRequestHandler {
  return rateLimit({
    windowMs: VOICE_UPLOAD_RATE_LIMIT_WINDOW_MS,
    max: VOICE_UPLOAD_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: VOICE_UPLOAD_RATE_LIMIT_MESSAGE,
    keyGenerator: (req) => sendRateLimitKey(req.contractor?.contractorId),
    validate: { keyGeneratorIpFallback: false },
    ...overrides,
  });
}
