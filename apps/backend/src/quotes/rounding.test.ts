import { it } from "node:test";
import assert from "node:assert/strict";
import { validateAndBuildLineItems } from "../workers/voice-validation.js";
import { totalCentsFromLineItems } from "./quote-write.js";
import { approvalPageModel, parseSnapshotPayload } from "./approval-page.js";
import { approvalSeenMoney, toCustomerQuotePayload } from "./customer-payload.js";

const labor = { name: "Labor", unit: "hour", quantity: 0.69, unitPriceCents: 1150 };
it("rounds half up per line in initial and edited drafts", () => {
  const draft = validateAndBuildLineItems([{ ...labor, spokenUnitPriceCents: 1150 }], []);
  assert.equal(draft.totalCents, 794);
  assert.equal(totalCentsFromLineItems([labor, labor, { ...labor, optionRole: "alt" }]), 1588);
  assert.equal(totalCentsFromLineItems([{ quantity: 0.58, unitPriceCents: 25 }]), 15);
});

it("preserves issued approval lines, including the original rounding rule", () => {
  const current = toCustomerQuotePayload({
    customerPhone: null, totalCents: 794, currencyCode: "USD", countryCode: "US", vatPercent: 0, lineItems: [labor],
  });
  const legacy = { ...current, totalCents: 793 };
  delete legacy.rounding;
  for (const [version, amount] of [[legacy, "$7.93"], [current, "$7.94"]] as const) {
    const payload = parseSnapshotPayload(JSON.stringify(version))!;
    const page = approvalPageModel({ payload, contractorDisplayName: null, contractorTrade: null, token: "" });
    assert.equal(page.lines[0]!.amountLabel, amount);
    assert.equal(page.totalLabel, amount);
  }
  const tie = { ...current, totalCents: 10250, vatPercent: 8.2, lineItems: [{ ...current.lineItems[0]!, quantity: 1, unitPriceCents: 10250 }] };
  assert.notEqual(approvalSeenMoney(tie), approvalSeenMoney({ ...tie, rounding: undefined }));
});
