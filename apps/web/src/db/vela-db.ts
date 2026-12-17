import Dexie, { type Table } from "dexie";
import type {
  CatalogItem,
  LocalVoiceRecording,
  Quote,
  RateCardEntry,
  SyncQueueItem,
} from "../types/models";

export interface KvRecord {
  key: string;
  value: string;
}

class VelaDatabase extends Dexie {
  quotes!: Table<Quote, string>;
  catalog!: Table<CatalogItem, string>;
  rateCard!: Table<RateCardEntry, string>;
  syncQueue!: Table<SyncQueueItem, number>;
  recordings!: Table<LocalVoiceRecording, string>;
  kv!: Table<KvRecord, string>;

  constructor() {
    super("vela-pwa-v1");
    this.version(1).stores({
      quotes: "localId, serverId, status, isArchived, updatedAt, createdAt",
      catalog: "id, serverId, category, isArchived",
      rateCard: "id, name, unit",
      syncQueue: "++id, entityType, entityLocalId, status, nextRetryAt",
      recordings: "quoteLocalId, createdAt",
      kv: "key",
    });
  }
}

export const velaDb = new VelaDatabase();

export async function clearAllLocalData(): Promise<void> {
  await velaDb.transaction(
    "rw",
    [
      velaDb.quotes,
      velaDb.catalog,
      velaDb.rateCard,
      velaDb.syncQueue,
      velaDb.recordings,
      velaDb.kv,
    ],
    async () => {
      await velaDb.quotes.clear();
      await velaDb.catalog.clear();
      await velaDb.rateCard.clear();
      await velaDb.syncQueue.clear();
      await velaDb.recordings.clear();
      await velaDb.kv.clear();
    },
  );
}
