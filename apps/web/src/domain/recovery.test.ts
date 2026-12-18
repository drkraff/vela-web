import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHECKPOINT_TTL_MS,
  clearDraftCheckpoint,
  readDraftCheckpoint,
  saveDraftCheckpoint,
  type DraftCheckpoint,
} from "./recovery";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeCheckpoint(overrides: Partial<DraftCheckpoint> = {}): DraftCheckpoint {
  return {
    quoteLocalId: "q-local-1",
    title: "Kitchen faucet replacement",
    route: "/quotes/q-local-1",
    updatedAt: Date.now(),
    ...overrides,
  };
}

describe("draft recovery checkpoints", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T12:00:00.000Z"));
    vi.stubGlobal("localStorage", createMemoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("exports a 24-hour TTL constant", () => {
    expect(CHECKPOINT_TTL_MS).toBe(24 * 60 * 60 * 1000);
  });

  it("returns null when no checkpoint is saved", () => {
    expect(readDraftCheckpoint()).toBeNull();
  });

  it("saves and reads back a valid checkpoint", () => {
    const cp = makeCheckpoint();
    saveDraftCheckpoint(cp);
    expect(readDraftCheckpoint()).toEqual(cp);
  });

  it("ignores and clears corrupt JSON", () => {
    localStorage.setItem("vela_draft_checkpoint_v1", "{not-valid-json");
    expect(readDraftCheckpoint()).toBeNull();
    expect(localStorage.getItem("vela_draft_checkpoint_v1")).toBeNull();
  });

  it("ignores and clears structurally invalid checkpoint JSON", () => {
    localStorage.setItem(
      "vela_draft_checkpoint_v1",
      JSON.stringify({ quoteLocalId: "", title: "Broken", route: "/x", updatedAt: "bad" }),
    );
    expect(readDraftCheckpoint()).toBeNull();
    expect(localStorage.getItem("vela_draft_checkpoint_v1")).toBeNull();
  });

  it("returns a checkpoint right at the 24-hour boundary and expires entries older than 24 hours", () => {
    const cp = makeCheckpoint({ updatedAt: Date.now() });
    saveDraftCheckpoint(cp);

    vi.advanceTimersByTime(CHECKPOINT_TTL_MS);
    expect(readDraftCheckpoint()).toEqual(cp);

    vi.advanceTimersByTime(1);
    expect(readDraftCheckpoint()).toBeNull();
    expect(localStorage.getItem("vela_draft_checkpoint_v1")).toBeNull();
  });

  it("clears unconditionally when no quoteLocalId is provided", () => {
    saveDraftCheckpoint(makeCheckpoint({ quoteLocalId: "q-1" }));
    clearDraftCheckpoint();
    expect(readDraftCheckpoint()).toBeNull();
  });

  it("clears only matching quoteLocalId when specified", () => {
    const cp = makeCheckpoint({ quoteLocalId: "q-1" });
    saveDraftCheckpoint(cp);

    clearDraftCheckpoint("q-other");
    expect(readDraftCheckpoint()).toEqual(cp);

    clearDraftCheckpoint("q-1");
    expect(readDraftCheckpoint()).toBeNull();
  });
});
