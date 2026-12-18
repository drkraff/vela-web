import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_PHOTO_BYTES,
  PHOTO_EMPTY_ERROR,
  PHOTO_EXTRACT_TOOL_NAME,
  PHOTO_MIME_ERROR,
  PHOTO_SIZE_ERROR,
  analyzeJobPhoto,
  buildPhotoExtractBody,
  parsePhotoSuggestedLines,
  photoBufferError,
  photoMimeError,
  validateJobPhoto,
  type PhotoCatalogItem,
} from "./photo-to-quote.js";
import { OPENAI_CHAT_URL } from "./voice-provider.js";

const SOCKET_UUID = "11111111-1111-4111-8111-111111111111";
const BREAKER_UUID = "22222222-2222-4222-8222-222222222222";
const DUP_UUID_A = "33333333-3333-4333-8333-333333333333";
const DUP_UUID_B = "44444444-4444-4444-8444-444444444444";

const CATALOG: PhotoCatalogItem[] = [
  { id: SOCKET_UUID, name: "Wall Outlet", unit: "each" },
  { id: BREAKER_UUID, name: "20A Circuit Breaker", unit: "each" },
  { id: DUP_UUID_A, name: "Junction Box", unit: "each" },
  { id: DUP_UUID_B, name: "Junction Box", unit: "each" },
];

function toolCompletion(args: unknown, name: string = PHOTO_EXTRACT_TOOL_NAME) {
  return {
    choices: [
      {
        message: {
          tool_calls: [
            {
              type: "function",
              function: {
                name,
                arguments: typeof args === "string" ? args : JSON.stringify(args),
              },
            },
          ],
        },
      },
    ],
  };
}

describe("photo MIME and size validation", () => {
  it("accepts jpeg, png, and webp (case-insensitive and with charset)", () => {
    assert.equal(photoMimeError("image/jpeg"), null);
    assert.equal(photoMimeError("IMAGE/PNG"), null);
    assert.equal(photoMimeError("image/webp; charset=binary"), null);
    assert.deepEqual(validateJobPhoto(Buffer.from([0xff, 0xd8, 0xff]), "image/jpeg"), {
      mime: "image/jpeg",
    });
  });

  it("rejects unsupported MIME types", () => {
    assert.equal(photoMimeError("image/gif"), PHOTO_MIME_ERROR);
    assert.equal(photoMimeError("image/svg+xml"), PHOTO_MIME_ERROR);
    assert.equal(photoMimeError("application/pdf"), PHOTO_MIME_ERROR);
    assert.equal(photoMimeError(""), PHOTO_MIME_ERROR);
    assert.equal(photoMimeError(undefined), PHOTO_MIME_ERROR);
    assert.throws(() => validateJobPhoto(Buffer.from("x"), "image/heic"), /jpeg, png, or webp/);
  });

  it("rejects empty images and images larger than 8 MB", () => {
    assert.equal(photoBufferError(Buffer.alloc(0)), PHOTO_EMPTY_ERROR);
    assert.equal(photoBufferError(Buffer.alloc(MAX_PHOTO_BYTES)), null);
    assert.equal(photoBufferError(Buffer.alloc(MAX_PHOTO_BYTES + 1)), PHOTO_SIZE_ERROR);
    assert.throws(() => validateJobPhoto(Buffer.alloc(0), "image/png"), /empty/);
    assert.throws(
      () => validateJobPhoto(Buffer.alloc(MAX_PHOTO_BYTES + 1), "image/png"),
      /8 MB/,
    );
  });
});

describe("buildPhotoExtractBody", () => {
  it("builds an OpenAI vision chat completions payload with no-price and PII prompt rules", () => {
    const body = buildPhotoExtractBody({
      model: "gpt-4o",
      imageBase64: "ZmFrZS1pbWFnZQ==",
      imageMime: "image/webp",
      catalogItems: CATALOG,
      unitSystem: "imperial",
    });

    assert.equal(body.model, "gpt-4o");
    assert.equal(body.parallel_tool_calls, false);
    assert.deepEqual(body.tool_choice, {
      type: "function",
      function: { name: PHOTO_EXTRACT_TOOL_NAME },
    });

    const systemPrompt = body.messages[0].content;
    assert.match(systemPrompt, /Do NOT invent prices/i);
    assert.match(systemPrompt, /unitPriceCents null/i);
    assert.match(systemPrompt, /PII/i);
    assert.match(systemPrompt, /faces/i);
    assert.match(systemPrompt, /license plates/i);
    assert.match(systemPrompt, /Prefer foot/i);
    assert.ok(systemPrompt.includes(SOCKET_UUID));

    const userContent = body.messages[1].content;
    assert.equal(userContent[0].type, "text");
    assert.match(userContent[0].text, /Do not invent prices/i);
    assert.match(userContent[0].text, /license plates/i);
    assert.deepEqual(userContent[1], {
      type: "image_url",
      image_url: {
        url: "data:image/webp;base64,ZmFrZS1pbWFnZQ==",
        detail: "auto",
      },
    });
  });

  it("rejects invalid MIME or blank base64", () => {
    assert.throws(
      () =>
        buildPhotoExtractBody({
          model: "gpt-4o",
          imageBase64: "abc",
          imageMime: "image/tiff",
          catalogItems: [],
          unitSystem: "metric",
        }),
      /jpeg, png, or webp/,
    );
    assert.throws(
      () =>
        buildPhotoExtractBody({
          model: "gpt-4o",
          imageBase64: "   ",
          imageMime: "image/jpeg",
          catalogItems: [],
          unitSystem: "metric",
        }),
      /empty/,
    );
  });
});

describe("parsePhotoSuggestedLines", () => {
  it("strictly forces unitPriceCents: null and priceSource: unknown even if the model emits prices", () => {
    const completion = toolCompletion({
      items: [
        {
          catalogItemId: SOCKET_UUID,
          name: "ignored-alias",
          quantity: 3,
          unit: "each",
          unitPriceCents: 4500,
          spokenUnitPriceCents: 9900,
          priceSource: "spoken",
          confidence: 0.92,
        },
        {
          name: "Conduit Run",
          quantity: 12,
          unit: "feet",
          unitPriceCents: 1200,
          price: 99,
          confidence: 1.5,
        },
      ],
    });

    const lines = parsePhotoSuggestedLines(completion, CATALOG);
    assert.deepEqual(lines, [
      {
        name: "Wall Outlet",
        quantity: 3,
        unit: "each",
        catalogItemId: SOCKET_UUID,
        unitPriceCents: null,
        priceSource: "unknown",
        confidence: 0.92,
      },
      {
        name: "Conduit Run",
        quantity: 12,
        unit: "foot",
        catalogItemId: null,
        unitPriceCents: null,
        priceSource: "unknown",
        confidence: 1,
      },
    ]);
  });

  it("matches catalog items by UUID or unique case-insensitive name, skipping ambiguous names", () => {
    const completion = toolCompletion({
      items: [
        {
          catalogItemId: "not-a-valid-uuid",
          name: "20a circuit breaker",
          quantity: 2,
          unit: "each",
          confidence: 0.8,
        },
        {
          catalogItemId: "00000000-0000-4000-8000-000000000000",
          name: "Junction Box",
          quantity: 1,
          unit: "each",
          confidence: 0.7,
        },
        {
          name: "   ",
          quantity: 1,
          unit: "each",
          confidence: 0.5,
        },
        {
          name: "Troubleshooting Labor",
          quantity: 0.5,
          unit: "hours",
          confidence: -0.2,
        },
      ],
    });

    const lines = parsePhotoSuggestedLines(completion, CATALOG);
    assert.deepEqual(lines, [
      {
        name: "20A Circuit Breaker",
        quantity: 2,
        unit: "each",
        catalogItemId: BREAKER_UUID,
        unitPriceCents: null,
        priceSource: "unknown",
        confidence: 0.8,
      },
      {
        name: "Junction Box",
        quantity: 1,
        unit: "each",
        catalogItemId: null,
        unitPriceCents: null,
        priceSource: "unknown",
        confidence: 0.7,
      },
      {
        name: "Troubleshooting Labor",
        quantity: 0.5,
        unit: "hour",
        catalogItemId: null,
        unitPriceCents: null,
        priceSource: "unknown",
        confidence: 0,
      },
    ]);
  });

  it("throws when the completion has no tool call or invalid JSON", () => {
    assert.throws(() => parsePhotoSuggestedLines({}, CATALOG), /no tool call/);
    assert.throws(
      () => parsePhotoSuggestedLines(toolCompletion("{bad-json"), CATALOG),
      /not JSON/,
    );
  });
});

describe("analyzeJobPhoto", () => {
  it("posts base64 image to OpenAI chat completions and returns unpriced suggestions", async () => {
    let capturedUrl = "";
    let capturedAuth = "";
    let capturedBody: Record<string, unknown> | null = null;
    const imageBuffer = Buffer.from("fake-jpeg-bytes");

    const fetchImpl: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get("Authorization") ?? "";
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify(
          toolCompletion({
            items: [
              {
                catalogItemId: SOCKET_UUID,
                name: "Wall Outlet",
                quantity: 4,
                unit: "each",
                unitPriceCents: 5000,
                confidence: 0.88,
              },
            ],
          }),
        ),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const result = await analyzeJobPhoto({
      apiKey: "sk-test-key",
      imageBuffer,
      imageMime: "image/jpeg",
      catalogItems: CATALOG,
      unitSystem: "metric",
      fetchImpl,
    });

    assert.equal(capturedUrl, OPENAI_CHAT_URL);
    assert.equal(capturedAuth, "Bearer sk-test-key");
    assert.equal(capturedBody?.["model"], "gpt-4o");
    const messages = capturedBody?.["messages"] as Array<{ content: Array<{ image_url?: { url: string } }> }>;
    assert.equal(
      messages[1]?.content[1]?.image_url?.url,
      `data:image/jpeg;base64,${imageBuffer.toString("base64")}`,
    );

    assert.equal(result.model, "gpt-4o");
    assert.deepEqual(result.items, [
      {
        name: "Wall Outlet",
        quantity: 4,
        unit: "each",
        catalogItemId: SOCKET_UUID,
        unitPriceCents: null,
        priceSource: "unknown",
        confidence: 0.88,
      },
    ]);
  });

  it("rejects blank API key and surfaces non-OK HTTP errors", async () => {
    await assert.rejects(
      () =>
        analyzeJobPhoto({
          apiKey: "  ",
          imageBuffer: Buffer.from("img"),
          imageMime: "image/png",
          catalogItems: [],
          unitSystem: "metric",
        }),
      /API key/,
    );

    const fetchImpl: typeof fetch = async () =>
      new Response("rate limited", { status: 429 });
    await assert.rejects(
      () =>
        analyzeJobPhoto({
          apiKey: "sk-test-key",
          imageBuffer: Buffer.from("img"),
          imageMime: "image/png",
          catalogItems: [],
          unitSystem: "metric",
          fetchImpl,
        }),
      /OpenAI vision failed \(429\): rate limited/,
    );
  });
});
