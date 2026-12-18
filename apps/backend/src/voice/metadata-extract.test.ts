import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CUSTOMER_NAME_MAX_LENGTH,
  JOB_TITLE_MAX_LENGTH,
} from "../quotes/customer-fields.js";
import {
  resolveVoiceQuoteMetadata,
  sanitizeVoiceCustomerName,
  sanitizeVoiceJobTitle,
} from "./metadata-extract.js";

describe("sanitizeVoiceCustomerName", () => {
  it("accepts valid English and Hebrew names and collapses whitespace", () => {
    assert.equal(sanitizeVoiceCustomerName("  Sarah   Cohen  "), "Sarah Cohen");
    assert.equal(sanitizeVoiceCustomerName("Dr. John\tO'Brien\nJr."), "Dr. John O'Brien Jr.");
    assert.equal(sanitizeVoiceCustomerName("Dennis Miller"), "Dennis Miller");
    assert.equal(sanitizeVoiceCustomerName("Nisan Levy"), "Nisan Levy");
    assert.equal(sanitizeVoiceCustomerName("שחר כהן"), "שחר כהן");
    assert.equal(sanitizeVoiceCustomerName("דני לוי"), "דני לוי");
  });

  it("drops null, non-string, empty, and whitespace-only values", () => {
    assert.equal(sanitizeVoiceCustomerName(null), null);
    assert.equal(sanitizeVoiceCustomerName(undefined), null);
    assert.equal(sanitizeVoiceCustomerName(123), null);
    assert.equal(sanitizeVoiceCustomerName({ name: "Alice" }), null);
    assert.equal(sanitizeVoiceCustomerName(""), null);
    assert.equal(sanitizeVoiceCustomerName("   \t\n  "), null);
  });

  it("rejects placeholder customer names and punctuation-only values", () => {
    const placeholders = [
      "unknown",
      "UNKNOWN",
      "Unknown Customer",
      "customer",
      "The Customer",
      "client",
      "n/a",
      "N/A.",
      "NA",
      "none",
      "null",
      "TBD",
      "anonymous",
      "no name",
      "not specified",
      "לקוח",
      "לא ידוע",
      "ללא שם",
      "-",
      "---",
      "?",
      "...",
    ];
    for (const value of placeholders) {
      assert.equal(sanitizeVoiceCustomerName(value), null, `expected "${value}" to be rejected`);
    }
  });

  it("drops values containing currency symbols or price tokens", () => {
    const rejected = [
      "$500",
      "John $500",
      "Sarah ₪150",
      "David 200 NIS",
      "Mike 100 USD",
      "Alex 50 EUR",
      "Chris 75 GBP",
      "Dan 300 shekels",
      "Sam 50 dollars",
      "Ben 40 bucks",
      "John $",
      "אבי 500 שח",
      'אבי 500 ש"ח',
      "אבי 500 שקל",
      "Outlets 45 each",
    ];
    for (const value of rejected) {
      assert.equal(sanitizeVoiceCustomerName(value), null, `expected "${value}" to be rejected`);
    }
  });

  it("caps length at CUSTOMER_NAME_MAX_LENGTH and rejects currency past the cap", () => {
    const longName = "A".repeat(CUSTOMER_NAME_MAX_LENGTH + 25);
    assert.equal(sanitizeVoiceCustomerName(longName)?.length, CUSTOMER_NAME_MAX_LENGTH);

    const trailingSpaceAtCap = `${"A".repeat(CUSTOMER_NAME_MAX_LENGTH - 1)} BBB`;
    assert.equal(sanitizeVoiceCustomerName(trailingSpaceAtCap), "A".repeat(CUSTOMER_NAME_MAX_LENGTH - 1));

    const currencyPastCap = `${"A".repeat(CUSTOMER_NAME_MAX_LENGTH + 5)} $100`;
    assert.equal(sanitizeVoiceCustomerName(currencyPastCap), null);
  });
});

describe("sanitizeVoiceJobTitle", () => {
  it("accepts valid English and Hebrew titles including non-price numbers", () => {
    assert.equal(
      sanitizeVoiceJobTitle("  Kitchen   Outlet\n  Installation  "),
      "Kitchen Outlet Installation",
    );
    assert.equal(sanitizeVoiceJobTitle("200A panel upgrade"), "200A panel upgrade");
    assert.equal(sanitizeVoiceJobTitle("3-bedroom rewiring"), "3-bedroom rewiring");
    assert.equal(sanitizeVoiceJobTitle("שיפוץ מטבח"), "שיפוץ מטבח");
    assert.equal(sanitizeVoiceJobTitle("שחזור חשמל במטבח"), "שחזור חשמל במטבח");
  });

  it("drops null, non-string, empty, and whitespace-only values", () => {
    assert.equal(sanitizeVoiceJobTitle(null), null);
    assert.equal(sanitizeVoiceJobTitle(undefined), null);
    assert.equal(sanitizeVoiceJobTitle(42), null);
    assert.equal(sanitizeVoiceJobTitle(["Kitchen"]), null);
    assert.equal(sanitizeVoiceJobTitle(""), null);
    assert.equal(sanitizeVoiceJobTitle("   "), null);
  });

  it("drops titles containing currency symbols or price amounts", () => {
    const rejected = [
      "Kitchen remodel $5,000",
      "Panel upgrade ₪2,500",
      "Outlet install 100 USD",
      "Bathroom wiring 1200 NIS",
      "Lighting 450 shekels",
      "Service call 150 dollars",
      "החלפת לוח 2500 שח",
      'החלפת לוח 2500 ש"ח',
      "החלפת שקעים 300 שקלים",
      "Outlets 45 each",
    ];
    for (const value of rejected) {
      assert.equal(sanitizeVoiceJobTitle(value), null, `expected "${value}" to be rejected`);
    }
  });

  it("caps length at JOB_TITLE_MAX_LENGTH and rejects currency past the cap", () => {
    const longTitle = "B".repeat(JOB_TITLE_MAX_LENGTH + 30);
    assert.equal(sanitizeVoiceJobTitle(longTitle)?.length, JOB_TITLE_MAX_LENGTH);

    const trailingSpaceAtCap = `${"B".repeat(JOB_TITLE_MAX_LENGTH - 1)} CCC`;
    assert.equal(sanitizeVoiceJobTitle(trailingSpaceAtCap), "B".repeat(JOB_TITLE_MAX_LENGTH - 1));

    const currencyPastCap = `${"B".repeat(JOB_TITLE_MAX_LENGTH + 5)} 250 NIS`;
    assert.equal(sanitizeVoiceJobTitle(currencyPastCap), null);
  });
});

describe("resolveVoiceQuoteMetadata", () => {
  it("fills missing fields from sanitized voice output", () => {
    assert.deepEqual(
      resolveVoiceQuoteMetadata(
        { customerName: "  David Levy  ", jobTitle: "  Panel  upgrade  " },
        { customerName: null, jobTitle: "   " },
      ),
      { customerName: "David Levy", jobTitle: "Panel upgrade" },
    );
  });

  it("never overwrites existing contractor-entered values", () => {
    assert.deepEqual(
      resolveVoiceQuoteMetadata(
        { customerName: "New Voice Name", jobTitle: "New Voice Title" },
        { customerName: "  Existing Name  ", jobTitle: "Existing Title" },
      ),
      { customerName: "Existing Name", jobTitle: "Existing Title" },
    );

    assert.deepEqual(
      resolveVoiceQuoteMetadata(
        { customerName: "Voice Name", jobTitle: "Voice Title" },
        { customerName: "Customer", jobTitle: "Legacy $100 job" },
      ),
      { customerName: "Customer", jobTitle: "Legacy $100 job" },
    );
  });

  it("fills only the missing field when the other already exists", () => {
    assert.deepEqual(
      resolveVoiceQuoteMetadata(
        { customerName: "Voice Customer", jobTitle: "Kitchen rewiring" },
        { customerName: "Contractor Customer", jobTitle: null },
      ),
      { customerName: "Contractor Customer", jobTitle: "Kitchen rewiring" },
    );
  });

  it("returns null when both existing and extracted values are empty or invalid", () => {
    assert.deepEqual(
      resolveVoiceQuoteMetadata(
        { customerName: "unknown", jobTitle: "Wiring 500 NIS" },
        {},
      ),
      { customerName: null, jobTitle: null },
    );
  });
});
