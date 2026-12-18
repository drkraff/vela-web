/**
 * Isolated vision extraction core for Photo-to-Quote (PHOTO-01).
 *
 * Strictly enforces:
 * - Supported image MIME types: image/jpeg, image/png, image/webp
 * - Max image size: 8 MiB
 * - NO invented prices: unitPriceCents is ALWAYS null and priceSource is ALWAYS "unknown"
 *   regardless of what the model emits. The contractor confirms every price.
 * - PII notice in prompt: skip/ignore faces, license plates, addresses, and documents.
 */

import { parseCatalogUnit, type CatalogUnit } from "../catalog/units.js";
import { voiceUnitRule, type UnitSystem } from "../money/currency.js";
import { isStorableHours, isStorableQuantity } from "../quotes/integer-money.js";
import { displayRateCardName } from "../rate-card/normalize.js";
import { canonicalVoiceUnit } from "../rate-card/voice-match.js";
import { isUuid } from "../uuid.js";
import { MAPPING_MODEL, OPENAI_CHAT_URL } from "./voice-provider.js";

export const PHOTO_EXTRACT_TOOL_NAME = "suggest_quote_items_from_photo";
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
export const ALLOWED_PHOTO_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
export type AllowedPhotoMime = (typeof ALLOWED_PHOTO_MIMES)[number];

export const PHOTO_MIME_ERROR = "image must be a jpeg, png, or webp file";
export const PHOTO_EMPTY_ERROR = "image file is empty";
export const PHOTO_SIZE_ERROR = "image exceeds the 8 MB limit";

const ALLOWED_PHOTO_MIME_SET: ReadonlySet<string> = new Set(ALLOWED_PHOTO_MIMES);

export type PhotoCatalogItem = {
  id: string;
  name: string;
  unit?: string | null;
};

export interface PhotoSuggestedLine {
  name: string;
  quantity: number;
  unit: CatalogUnit | null;
  catalogItemId: string | null;
  unitPriceCents: null;
  priceSource: "unknown";
  confidence: number;
}

export type PhotoFetch = typeof fetch;

export interface PhotoAnalysisResult {
  model: string;
  items: PhotoSuggestedLine[];
  raw: unknown;
}

const PHOTO_EXTRACT_TOOL = {
  type: "function",
  function: {
    name: PHOTO_EXTRACT_TOOL_NAME,
    description:
      "Return visible trade work items suggested from a job-site photo. Do NOT invent prices — prices are always confirmed by the contractor.",
    parameters: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              catalogItemId: {
                type: "string",
                description:
                  "Exact catalog UUID when the visible work clearly matches a catalog item. Omit or empty if adhoc.",
              },
              name: {
                type: "string",
                description: "Concise visible work item or material name. Do not include PII.",
              },
              quantity: {
                type: "number",
                exclusiveMinimum: 0,
                description:
                  "Visible count or estimated quantity (> 0). Use 1 when the exact count is unclear.",
              },
              unit: {
                type: "string",
                enum: ["each", "hour", "meter", "sqm", "foot", "sqft", "job"],
                description:
                  "Best unit for the visible item. Imperial prefers foot/sqft; metric prefers meter/sqm.",
              },
              confidence: {
                type: "number",
                minimum: 0,
                maximum: 1,
                description: "How clearly the photo supports this suggested line item.",
              },
            },
            required: ["name", "quantity", "unit", "confidence"],
          },
        },
      },
      required: ["items"],
    },
  },
} as const;

export type PhotoExtractChatBody = {
  model: string;
  messages: [
    { role: "system"; content: string },
    {
      role: "user";
      content: [
        { type: "text"; text: string },
        { type: "image_url"; image_url: { url: string; detail: "auto" } },
      ];
    },
  ];
  tools: [typeof PHOTO_EXTRACT_TOOL];
  tool_choice: { type: "function"; function: { name: typeof PHOTO_EXTRACT_TOOL_NAME } };
  parallel_tool_calls: false;
};

export function normalizePhotoMime(mime: string): string {
  return mime.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function photoMimeError(mime: unknown): string | null {
  if (typeof mime !== "string") return PHOTO_MIME_ERROR;
  const normalized = normalizePhotoMime(mime);
  if (!ALLOWED_PHOTO_MIME_SET.has(normalized)) return PHOTO_MIME_ERROR;
  return null;
}

export function photoBufferError(buffer: unknown): string | null {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) return PHOTO_EMPTY_ERROR;
  if (buffer.byteLength > MAX_PHOTO_BYTES) return PHOTO_SIZE_ERROR;
  return null;
}

export function validateJobPhoto(
  imageBuffer: Buffer,
  imageMime: string,
): { mime: AllowedPhotoMime } {
  const mimeErr = photoMimeError(imageMime);
  if (mimeErr) throw new Error(mimeErr);
  const bufferErr = photoBufferError(imageBuffer);
  if (bufferErr) throw new Error(bufferErr);
  return { mime: normalizePhotoMime(imageMime) as AllowedPhotoMime };
}

export function photoExtractSystemPrompt(
  catalogItems: PhotoCatalogItem[],
  unitSystem: UnitSystem | null,
): string {
  const catalogJson = JSON.stringify(
    catalogItems.map((item) => ({
      id: item.id,
      name: item.name,
      unit: item.unit ?? null,
    })),
  );
  return `You inspect a trade contractor's job-site photo and suggest draft quote line items for visible work. Catalog (map to these IDs only when the visible work clearly matches): ${catalogJson}.
Rules:
- Return only distinct work items or materials clearly visible in the photo. If no billable work items are visible, return an empty items array.
- Do NOT invent prices, rates, totals, or cost estimates. Every suggested line leaves unitPriceCents null so the contractor confirms prices before sending.
- Reject and skip any personally identifiable information (PII): ignore faces, people, license plates, street addresses, phone numbers, email addresses, and personal documents. Do NOT describe, transcribe, or include PII in item names.
- When an item clearly matches a catalog item, set catalogItemId to that exact UUID. Otherwise omit catalogItemId and provide a short descriptive name.
- quantity must be a positive number (> 0). Default to 1 if an exact count cannot be determined from the image.
- ${voiceUnitRule(unitSystem)}
- confidence is a number from 0 to 1 reflecting how clearly the photo supports the suggestion.`;
}

export function buildPhotoExtractBody(input: {
  model: string;
  imageBase64: string;
  imageMime: string;
  catalogItems: PhotoCatalogItem[];
  unitSystem: UnitSystem | null;
}): PhotoExtractChatBody {
  const mimeErr = photoMimeError(input.imageMime);
  if (mimeErr) throw new Error(mimeErr);
  const mime = normalizePhotoMime(input.imageMime) as AllowedPhotoMime;
  const base64 = input.imageBase64.trim();
  if (!base64) throw new Error(PHOTO_EMPTY_ERROR);

  return {
    model: input.model,
    messages: [
      {
        role: "system",
        content: photoExtractSystemPrompt(input.catalogItems, input.unitSystem),
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "List the visible trade work items from this job-site photo. Do not invent prices (unitPriceCents: null) and skip any faces, license plates, or other PII.",
          },
          {
            type: "image_url",
            image_url: {
              url: `data:${mime};base64,${base64}`,
              detail: "auto",
            },
          },
        ],
      },
    ],
    tools: [PHOTO_EXTRACT_TOOL],
    tool_choice: { type: "function", function: { name: PHOTO_EXTRACT_TOOL_NAME } },
    parallel_tool_calls: false,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function toolName(call: Record<string, unknown>): string | undefined {
  const fn = call["function"];
  if (isRecord(fn) && typeof fn["name"] === "string") return fn["name"];
  if (typeof call["name"] === "string") return call["name"];
  return undefined;
}

function toolArguments(call: Record<string, unknown>): unknown {
  const fn = call["function"];
  if (isRecord(fn) && "arguments" in fn) return fn["arguments"];
  if ("arguments" in call) return call["arguments"];
  return undefined;
}

function readPhotoToolPayload(completion: unknown): Record<string, unknown> {
  if (!isRecord(completion) || !Array.isArray(completion["choices"])) {
    throw new Error("Vision model returned no tool call");
  }
  const choice = completion["choices"][0];
  const message = isRecord(choice) ? choice["message"] : undefined;
  const toolCalls = isRecord(message) ? message["tool_calls"] : undefined;
  if (!Array.isArray(toolCalls)) {
    throw new Error("Vision model returned no tool call");
  }
  const calls = toolCalls.filter(isRecord);
  const match =
    calls.find((call) => toolName(call) === PHOTO_EXTRACT_TOOL_NAME) ??
    calls.find((call) => toolName(call) !== undefined);
  if (!match) {
    throw new Error("Vision model returned no tool call");
  }
  const args = toolArguments(match);
  let parsed: unknown;
  if (typeof args === "string") {
    try {
      parsed = JSON.parse(args) as unknown;
    } catch {
      throw new Error("Vision model returned a tool call that is not JSON");
    }
  } else if (isRecord(args)) {
    parsed = args;
  } else {
    throw new Error("Vision model returned a tool call that is not JSON");
  }
  if (!isRecord(parsed)) {
    throw new Error("Vision model returned a tool call that is not JSON");
  }
  return parsed;
}

function parseConfidence(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function parsePhotoName(value: unknown): string {
  if (typeof value !== "string") return "";
  return displayRateCardName(value).slice(0, 200);
}

function parsePhotoQuantity(value: unknown, unit: CatalogUnit | null): number {
  if (unit === "hour" && isStorableHours(value)) {
    return value;
  }
  if (isStorableQuantity(value)) {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value) && value >= 1) {
    const rounded = Math.round(value);
    if (isStorableQuantity(rounded)) {
      return rounded;
    }
  }
  return 1;
}

/**
 * Parse OpenAI vision tool output into suggested draft lines.
 * Strictly forces `unitPriceCents: null` and `priceSource: "unknown"` on every
 * returned item, ignoring any price fields the model might emit.
 */
export function parsePhotoSuggestedLines(
  completion: unknown,
  validCatalogItems: PhotoCatalogItem[],
): PhotoSuggestedLine[] {
  const payload = readPhotoToolPayload(completion);
  const rawItems = payload["items"];
  if (!Array.isArray(rawItems)) return [];

  const catalogById = new Map<string, PhotoCatalogItem>(
    validCatalogItems.map((item) => [item.id, item]),
  );
  const catalogByExactName = new Map<string, PhotoCatalogItem | null>();
  for (const item of validCatalogItems) {
    const key = item.name.trim().toLowerCase();
    if (!key) continue;
    catalogByExactName.set(key, catalogByExactName.has(key) ? null : item);
  }

  const lines: PhotoSuggestedLine[] = [];
  for (const entry of rawItems) {
    if (!isRecord(entry)) continue;

    const rawName = parsePhotoName(entry["name"]);
    const rawId = entry["catalogItemId"];
    let catalogItem: PhotoCatalogItem | undefined =
      typeof rawId === "string" && isUuid(rawId) ? catalogById.get(rawId) : undefined;
    if (!catalogItem && rawName) {
      const byName = catalogByExactName.get(rawName.trim().toLowerCase());
      if (byName) catalogItem = byName;
    }

    const name = catalogItem?.name ?? rawName;
    if (!name) continue;

    const catalogUnit = catalogItem ? parseCatalogUnit(catalogItem.unit) : null;
    const suggestedUnit = canonicalVoiceUnit(entry["unit"]);
    const unit = catalogUnit ?? suggestedUnit;

    lines.push({
      name,
      quantity: parsePhotoQuantity(entry["quantity"], unit),
      unit,
      catalogItemId: catalogItem ? catalogItem.id : null,
      unitPriceCents: null,
      priceSource: "unknown",
      confidence: parseConfidence(entry["confidence"]),
    });
  }

  return lines;
}

async function visionProviderError(response: Response): Promise<Error> {
  let detail = "";
  try {
    const text = (await response.text()).replace(/\s+/g, " ").trim().slice(0, 180);
    if (text) detail = `: ${text}`;
  } catch {
    detail = "";
  }
  return new Error(`OpenAI vision failed (${response.status})${detail}`);
}

export async function analyzeJobPhoto(input: {
  apiKey: string;
  model?: string;
  imageBuffer: Buffer;
  imageMime: string;
  catalogItems: PhotoCatalogItem[];
  unitSystem: UnitSystem | null;
  fetchImpl?: PhotoFetch;
}): Promise<PhotoAnalysisResult> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    throw new Error("OpenAI API key is required for photo analysis");
  }
  const { mime } = validateJobPhoto(input.imageBuffer, input.imageMime);
  const model = input.model?.trim() || MAPPING_MODEL;
  const imageBase64 = input.imageBuffer.toString("base64");
  const body = buildPhotoExtractBody({
    model,
    imageBase64,
    imageMime: mime,
    catalogItems: input.catalogItems,
    unitSystem: input.unitSystem,
  });

  const doFetch = input.fetchImpl ?? fetch;
  const response = await doFetch(OPENAI_CHAT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw await visionProviderError(response);
  }
  const text = await response.text();
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    throw new Error("OpenAI vision returned a response that is not JSON");
  }

  return {
    model,
    items: parsePhotoSuggestedLines(raw, input.catalogItems),
    raw,
  };
}
