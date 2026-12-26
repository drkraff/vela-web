export type CountryCode = "US" | "IL";
export type CurrencyCode = "USD" | "ILS";
export type UnitSystem = "imperial" | "metric";
export type TradeType = "plumbing" | "electrical" | "hvac";

export type QuoteStatus =
  | "ai_processing"
  | "ai_failed"
  | "draft_local"
  | "draft_queued"
  | "sent"
  | "approved"
  | "declined"
  | "expired"
  | "failed_send";

export type PriceSource =
  | "spoken"
  | "catalog"
  | "learned"
  | "computed"
  | "unknown"
  | "known";

export type QuantitySource = "heard" | "typed" | "defaulted";
export type OptionRole = "base" | "alt";

export interface ContractorProfile {
  id: string;
  email: string | null;
  phone: string | null;
  displayName: string | null;
  trade: TradeType | string | null;
  hourlyRateCents: number | null;
  markupPercent: number | null;
  countryCode: CountryCode | null;
  currencyCode: CurrencyCode;
  unitSystem: UnitSystem;
  vatPercent: number;
  onboardingCompleted?: boolean;
}

export interface CatalogItem {
  id: string;
  serverId?: string | null;
  clientKey?: string | null;
  name: string;
  unit: string;
  unitPriceCents: number;
  category: string;
  isArchived: boolean;
  updatedAt: string;
}

export interface RateCardEntry {
  id: string;
  name: string;
  unit: string;
  unitPriceCents: number;
  trade: string | null;
  useCount: number;
  source: string;
  updatedAt: string;
}

export interface QuoteRoom {
  id: string;
  name: string;
  privateNote: string | null;
}

export interface QuotePhoto {
  id: string;
  clientId: string;
  mime: string;
  roomId: string | null;
  lineClientId: string | null;
  uploaded: boolean;
  /** Local object URL or base64 data URL stored in IndexedDB before/after upload */
  localDataUrl?: string | null;
}

export interface QuoteLineItem {
  id: string;
  clientId: string;
  name: string;
  quantity: number;
  /** null or 0 means unknown/unpriced yet */
  unitPriceCents: number | null;
  unit: string | null;
  confidence: number | null;
  catalogItemId: string | null;
  privateNote: string | null;
  priceSource: PriceSource | null;
  quantitySource: QuantitySource | null;
  optionGroupId: string | null;
  optionRole: OptionRole | null;
  roomId: string | null;
}

export interface CustomerQuotePayload {
  rounding?: "half-up";
  customerPhone: string | null;
  customerName: string | null;
  jobTitle: string | null;
  totalCents: number;
  clientSentence: string | null;
  exclusions: string | null;
  currencyCode: CurrencyCode;
  vatPercent: number | null;
  countryCode: CountryCode | null;
  lineItems: Array<{
    name: string;
    quantity: number;
    unitPriceCents: number | null;
    unit: string | null;
    roomName: string | null;
  }>;
}

export interface Quote {
  /** Local primary key (UUID). Matches serverId once synced when created from server, or linked via serverId. */
  localId: string;
  serverId: string | null;
  clientKey: string;
  status: QuoteStatus;
  customerName: string | null;
  jobTitle: string | null;
  customerPhone: string | null;
  totalCents: number;
  createdAt: string;
  updatedAt: string;
  serverRevision: string | null;
  sentAt: string | null;
  voiceJobId: string | null;
  isArchived: boolean;
  privateNote: string | null;
  clientSentence: string | null;
  exclusions: string | null;
  rooms: QuoteRoom[];
  lineItems: QuoteLineItem[];
  photos: QuotePhoto[];
  customerQuote?: CustomerQuotePayload | null;
  failureStage?: "asr" | "mapping" | "timeout" | null;
  /** Local-only fields (matching mobile Watermelon columns) */
  approvalUrl?: string | null;
  followedUpAt?: string | null;
  followUpDismissed?: boolean;
  needsReviewConflict?: boolean;
  localDirty?: boolean;
}

export type SyncEntityType =
  | "profile_update"
  | "quote_create"
  | "quote_update"
  | "quote_archive"
  | "quote_delete"
  | "voice_upload"
  | "photo_upload"
  | "catalog_upsert"
  | "catalog_archive";

export type SyncItemStatus = "pending" | "dead_letter";

export interface SyncQueueItem {
  id?: number;
  entityType: SyncEntityType;
  entityLocalId: string;
  payloadJson: string;
  status: SyncItemStatus;
  attempts: number;
  nextRetryAt: number;
  lastError: string | null;
  createdAt: number;
}

export interface LocalVoiceRecording {
  quoteLocalId: string;
  blob: Blob;
  mime: string;
  durationSec: number;
  createdAt: number;
}
