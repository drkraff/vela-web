import { afterEach, describe, expect, it, vi } from "vitest";
import type { Quote, QuoteLineItem } from "../types/models";
import { buildQuotesCsv, downloadQuotesCsv, escapeCsvCell } from "./export-csv";

function sampleLine(overrides: Partial<QuoteLineItem> = {}): QuoteLineItem {
  return {
    id: "l1",
    clientId: "l1",
    name: "Garbage disposal swap",
    quantity: 1,
    unitPriceCents: 24000,
    unit: "each",
    confidence: 0.94,
    catalogItemId: null,
    privateNote: "Secret subcontractor note",
    priceSource: "learned",
    quantitySource: "heard",
    optionGroupId: null,
    optionRole: null,
    roomId: "r1",
    ...overrides,
  };
}

function sampleQuote(overrides: Partial<Quote> = {}): Quote {
  return {
    localId: "q-local-1",
    serverId: "q-server-1",
    clientKey: "q-local-1",
    status: "sent",
    customerName: "Maria Alvarez",
    jobTitle: "Kitchen rough-in",
    customerPhone: "(555) 013-2044",
    totalCents: 24000,
    createdAt: "2026-10-05T14:20:00.000Z",
    updatedAt: "2026-10-05T15:00:00.000Z",
    serverRevision: "1",
    sentAt: "2026-10-06T09:30:00.000Z",
    voiceJobId: null,
    isArchived: false,
    privateNote: "TOP_SECRET_JOB_NOTE",
    clientSentence: "Standard fittings included.",
    exclusions: "No drywall work.",
    rooms: [{ id: "r1", name: "Kitchen", privateNote: "TOP_SECRET_ROOM_NOTE" }],
    lineItems: [sampleLine()],
    photos: [
      {
        id: "p1",
        clientId: "p1",
        mime: "image/jpeg",
        roomId: null,
        lineClientId: "l1",
        uploaded: true,
        localDataUrl: "data:image/jpeg;base64,SECRET_PHOTO_BYTES",
      },
    ],
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("escapeCsvCell", () => {
  it("handles null, undefined, and numbers cleanly", () => {
    expect(escapeCsvCell(null)).toBe("");
    expect(escapeCsvCell(undefined)).toBe("");
    expect(escapeCsvCell(0)).toBe("0");
    expect(escapeCsvCell(42.5)).toBe("42.5");
    expect(escapeCsvCell(-12)).toBe("-12");
    expect(escapeCsvCell(Number.NaN)).toBe("");
    expect(escapeCsvCell(Number.POSITIVE_INFINITY)).toBe("");
  });

  it("applies RFC 4180 quoting for commas, quotes, and newlines", () => {
    expect(escapeCsvCell("plain text")).toBe("plain text");
    expect(escapeCsvCell("Kitchen, bath")).toBe('"Kitchen, bath"');
    expect(escapeCsvCell('He said "hi"')).toBe('"He said ""hi"""');
    expect(escapeCsvCell("Line 1\nLine 2")).toBe('"Line 1\nLine 2"');
    expect(escapeCsvCell("Line 1\r\nLine 2")).toBe('"Line 1\r\nLine 2"');
  });

  it("neutralizes spreadsheet formula injection on strings", () => {
    expect(escapeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell("+15550132044")).toBe("'+15550132044");
    expect(escapeCsvCell("-100")).toBe("'-100");
    expect(escapeCsvCell("@cmd")).toBe("'@cmd");
    expect(escapeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(escapeCsvCell("\r=1+1")).toBe('"\'\r=1+1"');
    expect(escapeCsvCell('=HYPERLINK("https://evil.example","click")')).toBe(
      '"\'=HYPERLINK(""https://evil.example"",""click"")"',
    );
  });
});

describe("buildQuotesCsv", () => {
  it("writes the exact header row even when quote list is empty", () => {
    expect(buildQuotesCsv([], "USD")).toBe(
      "Date,Status,Customer,Job Title,Lines,Total,Currency,Archived,Sent At,Quote ID",
    );
  });

  it("formats quote rows with active line counts, totals, currency, archived, sent date, and ID fallback", () => {
    const active = sampleQuote({
      lineItems: [
        sampleLine({ id: "l1", optionRole: "base" }),
        sampleLine({ id: "l2", optionRole: null }),
        sampleLine({ id: "l3", optionRole: "alt", unitPriceCents: 99900 }),
      ],
      totalCents: 48000,
    });
    const archivedLocal = sampleQuote({
      localId: "q-local-only",
      serverId: null,
      status: "draft_local",
      customerName: null,
      jobTitle: '=Job, "Special"',
      totalCents: 12550,
      createdAt: "2026-10-01T00:00:00.000Z",
      sentAt: null,
      isArchived: true,
      lineItems: [sampleLine()],
    });

    const csv = buildQuotesCsv([active, archivedLocal], "ILS");
    const rows = csv.split("\r\n");

    expect(rows).toHaveLength(3);
    expect(rows[0]).toBe(
      "Date,Status,Customer,Job Title,Lines,Total,Currency,Archived,Sent At,Quote ID",
    );
    expect(rows[1]).toBe(
      "2026-10-05,sent,Maria Alvarez,Kitchen rough-in,2,480.00,ILS,No,2026-10-06,q-server-1",
    );
    expect(rows[2]).toBe(
      `2026-10-01,draft_local,,"'=Job, ""Special""",1,125.50,ILS,Yes,,q-local-only`,
    );
  });

  it("strictly excludes private notes, photos, and internal provenance fields", () => {
    const csv = buildQuotesCsv([sampleQuote()], "USD");
    expect(csv).not.toContain("TOP_SECRET_JOB_NOTE");
    expect(csv).not.toContain("TOP_SECRET_ROOM_NOTE");
    expect(csv).not.toContain("Secret subcontractor note");
    expect(csv).not.toContain("SECRET_PHOTO_BYTES");
    expect(csv).not.toContain("base64");
    expect(csv).not.toContain("priceSource");
    expect(csv).not.toContain("quantitySource");
    expect(csv).not.toContain("learned");
    expect(csv).not.toContain("heard");
  });

  it("handles invalid dates gracefully", () => {
    const csv = buildQuotesCsv(
      [sampleQuote({ createdAt: "not-a-date", sentAt: "also-invalid" })],
      "USD",
    );
    const row = csv.split("\r\n")[1]!;
    expect(row.startsWith(",sent,")).toBe(true);
    expect(row.endsWith(",No,,q-server-1")).toBe(true);
  });
});

describe("downloadQuotesCsv", () => {
  it("downloads vela-quotes-YYYY-MM-DD.csv and revokes the object URL", () => {
    vi.useFakeTimers();

    const createObjectURL = vi.fn(() => "blob:mock-csv-url");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });

    const click = vi.fn();
    const remove = vi.fn();
    const link = {
      href: "",
      download: "",
      click,
      remove,
    };
    const appendChild = vi.fn();
    vi.stubGlobal("document", {
      createElement: vi.fn(() => link),
      body: { appendChild },
    });

    downloadQuotesCsv([sampleQuote()], "USD", new Date("2026-12-18T12:00:00.000Z"));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blobArg = (createObjectURL.mock.calls as unknown[][])[0]?.[0];
    expect(blobArg).toBeInstanceOf(Blob);
    expect(link.href).toBe("blob:mock-csv-url");
    expect(link.download).toBe("vela-quotes-2026-12-18.csv");
    expect(appendChild).toHaveBeenCalledWith(link);
    expect(click).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);

    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-csv-url");
  });
});
