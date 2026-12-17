import { isUuid } from "../uuid.js";

export const VOICE_MIME_ERROR =
  "audio must be an m4a, aac, mp3, wav, webm, ogg, or caf file";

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
