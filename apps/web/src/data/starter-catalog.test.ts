import { describe, expect, it } from "vitest";
import { getStarterCatalogForTrade } from "./starter-catalog";

describe("getStarterCatalogForTrade", () => {
  it("returns the plumbing starter catalog matching backend seed data", () => {
    const items = getStarterCatalogForTrade("plumbing");
    expect(items).toHaveLength(10);
    expect(items[0]).toEqual({
      name: "Faucet Repair",
      unit: "each",
      unitPriceCents: 8500,
      category: "plumbing",
    });
    expect(items.find((i) => i.name === "Pipe Repair")).toEqual({
      name: "Pipe Repair",
      unit: "foot",
      unitPriceCents: 4500,
      category: "plumbing",
    });
    expect(items.every((i) => i.category === "plumbing")).toBe(true);
    expect(items.every((i) => Number.isInteger(i.unitPriceCents) && i.unitPriceCents > 0)).toBe(
      true,
    );
  });

  it("returns the electrical starter catalog matching backend seed data", () => {
    const items = getStarterCatalogForTrade("electrical");
    expect(items).toHaveLength(10);
    expect(items[0]).toEqual({
      name: "Outlet Install",
      unit: "each",
      unitPriceCents: 17500,
      category: "electrical",
    });
    expect(items.find((i) => i.name === "Panel Upgrade")).toEqual({
      name: "Panel Upgrade",
      unit: "each",
      unitPriceCents: 175000,
      category: "electrical",
    });
    expect(items.every((i) => i.category === "electrical")).toBe(true);
    expect(items.every((i) => Number.isInteger(i.unitPriceCents) && i.unitPriceCents > 0)).toBe(
      true,
    );
  });

  it("returns the hvac starter catalog matching backend seed data", () => {
    const items = getStarterCatalogForTrade("hvac");
    expect(items).toHaveLength(10);
    expect(items[0]).toEqual({
      name: "AC Tune-Up",
      unit: "each",
      unitPriceCents: 12500,
      category: "hvac",
    });
    expect(items.find((i) => i.name === "AC Install")).toEqual({
      name: "AC Install",
      unit: "each",
      unitPriceCents: 450000,
      category: "hvac",
    });
    expect(items.every((i) => i.category === "hvac")).toBe(true);
    expect(items.every((i) => Number.isInteger(i.unitPriceCents) && i.unitPriceCents > 0)).toBe(
      true,
    );
  });

  it("normalizes trade casing and surrounding whitespace", () => {
    expect(getStarterCatalogForTrade("  HVAC ")).toEqual(getStarterCatalogForTrade("hvac"));
    expect(getStarterCatalogForTrade("Plumbing")).toEqual(getStarterCatalogForTrade("plumbing"));
  });

  it("returns an empty array for unknown or blank trades", () => {
    expect(getStarterCatalogForTrade("carpentry")).toEqual([]);
    expect(getStarterCatalogForTrade("")).toEqual([]);
  });

  it("returns fresh item copies so caller mutations do not corrupt defaults", () => {
    const first = getStarterCatalogForTrade("plumbing");
    first[0]!.name = "Mutated";
    expect(getStarterCatalogForTrade("plumbing")[0]?.name).toBe("Faucet Repair");
  });
});
