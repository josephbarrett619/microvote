import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { codeSegment, isJurisdictionCode, jurisdictionCodes } from "../src/core/jurisdictions.js";

describe("jurisdictionCodes", () => {
  it("lists every level a voter belongs to, broadest first", () => {
    const codes = jurisdictionCodes({
      country: "us",
      state: "CA",
      congressionalDistrict: 50,
      county: "San Diego",
      city: "Poway",
      schoolDistrict: "Poway USD",
    });
    assert.deepEqual(codes, [
      "US",
      "US-CA",
      "US-CA-CD50",
      "US-CA-COUNTY-SAN-DIEGO",
      "US-CA-CITY-POWAY",
      "US-CA-SCHOOL-POWAY-USD",
    ]);
    assert.ok(codes.every(isJurisdictionCode));
  });

  it("names at-large congressional seats", () => {
    assert.deepEqual(jurisdictionCodes({ country: "US", state: "WY", congressionalDistrict: 0 }), [
      "US",
      "US-WY",
      "US-WY-CD-AL",
    ]);
  });

  it("stops at the country when no state is known", () => {
    assert.deepEqual(jurisdictionCodes({ country: "US" }), ["US"]);
  });

  it("rejects malformed input", () => {
    assert.throws(() => jurisdictionCodes({ country: "USA" }));
    assert.throws(() => jurisdictionCodes({ country: "US", state: "CA", congressionalDistrict: 1.5 }));
  });
});

describe("codeSegment", () => {
  it("strips accents and punctuation", () => {
    assert.equal(codeSegment("San José"), "SAN-JOSE");
    assert.equal(codeSegment("  Coeur d'Alene  "), "COEUR-D-ALENE");
  });
});

describe("isJurisdictionCode", () => {
  it("accepts codes and rejects free text", () => {
    assert.equal(isJurisdictionCode("US-CA-CD50"), true);
    assert.equal(isJurisdictionCode("us-ca"), false);
    assert.equal(isJurisdictionCode("US--CA"), false);
    assert.equal(isJurisdictionCode("US-CA-"), false);
  });
});
