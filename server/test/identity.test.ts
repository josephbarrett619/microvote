import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ageOn, deriveIdentityKeys, firstNameToken, type VerifiedIdentity } from "../src/core/identity.js";

const SECRET = new Uint8Array(32).fill(7);

const license: VerifiedIdentity = {
  documentType: "driving_license",
  issuingCountry: "US",
  issuingState: "CA",
  documentNumber: "D1234567",
  firstName: "José María",
  lastName: "O'Brien-Smith",
  dateOfBirth: { year: 1990, month: 4, day: 12 },
};

describe("deriveIdentityKeys", () => {
  it("gives the same keys however the vendor formats the same document", () => {
    const reformatted: VerifiedIdentity = {
      ...license,
      documentNumber: "d-123 4567",
      firstName: "JOSE MARIA",
      lastName: "obrien smith",
    };
    assert.deepEqual(deriveIdentityKeys(SECRET, reformatted), deriveIdentityKeys(SECRET, license));
  });

  it("links a second document to the same person without matching the document", () => {
    const passport: VerifiedIdentity = {
      ...license,
      documentType: "passport",
      issuingState: undefined,
      documentNumber: "567812345",
      firstName: "Jose",
    };
    const a = deriveIdentityKeys(SECRET, license);
    const b = deriveIdentityKeys(SECRET, passport);
    assert.notEqual(a.documentKey, b.documentKey);
    assert.equal(a.personKey, b.personKey);
  });

  it("produces unrelated keys under a different secret", () => {
    const other = deriveIdentityKeys(new Uint8Array(32).fill(8), license);
    const mine = deriveIdentityKeys(SECRET, license);
    assert.notEqual(other.documentKey, mine.documentKey);
    assert.notEqual(other.personKey, mine.personKey);
  });

  it("refuses a short secret and an impossible birth date", () => {
    assert.throws(() => deriveIdentityKeys(new Uint8Array(16), license));
    assert.throws(() => deriveIdentityKeys(SECRET, { ...license, dateOfBirth: { year: 1990, month: 13, day: 1 } }));
  });

  it("never contains the raw values", () => {
    const keys = JSON.stringify(deriveIdentityKeys(SECRET, license));
    assert.ok(!keys.includes("D1234567"));
    assert.ok(!keys.toUpperCase().includes("BRIEN"));
    assert.match(keys, /^\{"documentKey":"[0-9a-f]{64}","personKey":"[0-9a-f]{64}"\}$/);
  });
});

describe("firstNameToken", () => {
  it("keeps only the first given name", () => {
    assert.equal(firstNameToken("LUCIEN, NICOLAS"), "LUCIEN");
    assert.equal(firstNameToken("Jean-Luc"), "JEANLUC");
    assert.equal(firstNameToken("  Ángela "), "ANGELA");
  });
});

describe("ageOn", () => {
  const dob = { year: 2008, month: 10, day: 16 };
  it("turns 18 on the birthday, not the day before", () => {
    assert.equal(ageOn(dob, new Date("2026-10-15T23:59:59Z")), 17);
    assert.equal(ageOn(dob, new Date("2026-10-16T00:00:00Z")), 18);
  });
});
