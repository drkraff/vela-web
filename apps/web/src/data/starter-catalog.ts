import type { TradeType } from "../types/models";

export interface StarterCatalogItem {
  name: string;
  unit: string;
  unitPriceCents: number;
  category: string;
}

/**
 * Local mirror of `apps/backend/src/data/trade-templates.ts` for offline onboarding fallback.
 * Keep in sync with backend seed definitions verbatim.
 */
const STARTER_CATALOG_BY_TRADE: Readonly<Record<TradeType, ReadonlyArray<StarterCatalogItem>>> = {
  plumbing: [
    { name: "Faucet Repair", unit: "each", unitPriceCents: 8500, category: "plumbing" },
    { name: "Toilet Install", unit: "each", unitPriceCents: 35000, category: "plumbing" },
    { name: "Drain Cleaning", unit: "each", unitPriceCents: 17500, category: "plumbing" },
    { name: "Water Heater Install", unit: "each", unitPriceCents: 125000, category: "plumbing" },
    { name: "Pipe Repair", unit: "foot", unitPriceCents: 4500, category: "plumbing" },
    { name: "Garbage Disposal Install", unit: "each", unitPriceCents: 27500, category: "plumbing" },
    { name: "Sump Pump Install", unit: "each", unitPriceCents: 65000, category: "plumbing" },
    { name: "Water Line Repair", unit: "each", unitPriceCents: 45000, category: "plumbing" },
    { name: "Fixture Replacement", unit: "each", unitPriceCents: 15000, category: "plumbing" },
    { name: "Emergency Service Call", unit: "each", unitPriceCents: 15000, category: "plumbing" },
  ],
  electrical: [
    { name: "Outlet Install", unit: "each", unitPriceCents: 17500, category: "electrical" },
    { name: "Light Fixture Install", unit: "each", unitPriceCents: 12500, category: "electrical" },
    { name: "Panel Upgrade", unit: "each", unitPriceCents: 175000, category: "electrical" },
    { name: "Ceiling Fan Install", unit: "each", unitPriceCents: 22500, category: "electrical" },
    { name: "Switch Replacement", unit: "each", unitPriceCents: 8500, category: "electrical" },
    { name: "Circuit Breaker Replace", unit: "each", unitPriceCents: 25000, category: "electrical" },
    { name: "Recessed Lighting", unit: "each", unitPriceCents: 15000, category: "electrical" },
    { name: "Whole-House Surge Protector", unit: "each", unitPriceCents: 45000, category: "electrical" },
    { name: "Smoke Detector Install", unit: "each", unitPriceCents: 7500, category: "electrical" },
    { name: "Emergency Service Call", unit: "each", unitPriceCents: 15000, category: "electrical" },
  ],
  hvac: [
    { name: "AC Tune-Up", unit: "each", unitPriceCents: 12500, category: "hvac" },
    { name: "Furnace Repair", unit: "each", unitPriceCents: 35000, category: "hvac" },
    { name: "Thermostat Install", unit: "each", unitPriceCents: 22500, category: "hvac" },
    { name: "Duct Cleaning", unit: "each", unitPriceCents: 4500, category: "hvac" },
    { name: "AC Refrigerant Recharge", unit: "each", unitPriceCents: 25000, category: "hvac" },
    { name: "Filter Replacement", unit: "each", unitPriceCents: 7500, category: "hvac" },
    { name: "Blower Motor Repair", unit: "each", unitPriceCents: 45000, category: "hvac" },
    { name: "AC Install", unit: "each", unitPriceCents: 450000, category: "hvac" },
    { name: "Furnace Install", unit: "each", unitPriceCents: 350000, category: "hvac" },
    { name: "Emergency Service Call", unit: "each", unitPriceCents: 15000, category: "hvac" },
  ],
};

export function getStarterCatalogForTrade(trade: string): StarterCatalogItem[] {
  const normalized = trade.trim().toLowerCase() as TradeType;
  const items = STARTER_CATALOG_BY_TRADE[normalized];
  if (!items) {
    return [];
  }
  return items.map((item) => ({ ...item }));
}
