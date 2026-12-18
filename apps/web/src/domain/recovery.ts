export const CHECKPOINT_TTL_MS = 24 * 60 * 60 * 1000;

const STORAGE_KEY = "vela_draft_checkpoint_v1";

export type DraftCheckpoint = {
  quoteLocalId: string;
  title: string;
  route: string;
  updatedAt: number;
};

function getStorage(): Storage | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function isValidCheckpoint(value: unknown): value is DraftCheckpoint {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.quoteLocalId === "string" &&
    candidate.quoteLocalId.trim().length > 0 &&
    typeof candidate.title === "string" &&
    typeof candidate.route === "string" &&
    candidate.route.trim().length > 0 &&
    typeof candidate.updatedAt === "number" &&
    Number.isFinite(candidate.updatedAt)
  );
}

export function saveDraftCheckpoint(cp: DraftCheckpoint): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(cp));
  } catch {
    // Ignore storage quota or access errors.
  }
}

export function readDraftCheckpoint(): DraftCheckpoint | null {
  const storage = getStorage();
  if (!storage) return null;

  let raw: string | null;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    try {
      storage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore cleanup errors.
    }
    return null;
  }

  if (!isValidCheckpoint(parsed)) {
    try {
      storage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore cleanup errors.
    }
    return null;
  }

  if (Date.now() - parsed.updatedAt > CHECKPOINT_TTL_MS) {
    try {
      storage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore cleanup errors.
    }
    return null;
  }

  return {
    quoteLocalId: parsed.quoteLocalId,
    title: parsed.title,
    route: parsed.route,
    updatedAt: parsed.updatedAt,
  };
}

export function clearDraftCheckpoint(quoteLocalId?: string): void {
  const storage = getStorage();
  if (!storage) return;

  try {
    if (quoteLocalId === undefined) {
      storage.removeItem(STORAGE_KEY);
      return;
    }

    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return;

    const parsed: unknown = JSON.parse(raw);
    if (!isValidCheckpoint(parsed) || parsed.quoteLocalId === quoteLocalId) {
      storage.removeItem(STORAGE_KEY);
    }
  } catch {
    try {
      storage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore cleanup errors.
    }
  }
}
