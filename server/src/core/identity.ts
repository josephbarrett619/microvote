import { createHmac } from "node:crypto";

export interface PostalAddress {
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
}

/**
 * What the ID vendor confirmed. It lives in memory only long enough to derive the duplicate
 * keys and jurisdictions; none of these fields is ever written to the database or the chain.
 */
export interface VerifiedIdentity {
  /** Vendor's document type, e.g. "driving_license", "passport" or "id_card". */
  documentType: string;
  /** ISO 3166-1 alpha-2 country that issued the document. */
  issuingCountry: string;
  /** Issuing state for US licenses and state IDs, when known. */
  issuingState?: string;
  documentNumber: string;
  firstName: string;
  lastName: string;
  dateOfBirth: { year: number; month: number; day: number };
  /** Home address from the document or the vendor's address check. */
  address?: PostalAddress;
}

/** Keyed hashes used to spot a second registration without storing the ID itself. */
export interface IdentityKeys {
  /** Same document, any formatting: a hard duplicate. */
  documentKey: string;
  /** Same first name, last name and birth date: usually the same person with another document. */
  personKey: string;
}

export const MIN_HASH_SECRET_BYTES = 32;

export function deriveIdentityKeys(secret: Uint8Array, identity: VerifiedIdentity): IdentityKeys {
  if (secret.length < MIN_HASH_SECRET_BYTES) {
    throw new Error(`hash secret must be at least ${MIN_HASH_SECRET_BYTES} bytes`);
  }
  const documentMaterial = [
    "doc-v1",
    alphanumeric(identity.documentType),
    alphanumeric(identity.issuingCountry),
    alphanumeric(identity.issuingState ?? ""),
    alphanumeric(identity.documentNumber),
  ].join("|");
  const personMaterial = [
    "person-v1",
    firstNameToken(identity.firstName),
    lettersOnly(identity.lastName),
    isoDate(identity.dateOfBirth),
  ].join("|");
  return {
    documentKey: hmac(secret, documentMaterial),
    personKey: hmac(secret, personMaterial),
  };
}

/** Whole years between a birth date and `today` (UTC). */
export function ageOn(dateOfBirth: VerifiedIdentity["dateOfBirth"], today: Date): number {
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth() + 1;
  const day = today.getUTCDate();
  let age = year - dateOfBirth.year;
  if (month < dateOfBirth.month || (month === dateOfBirth.month && day < dateOfBirth.day)) age -= 1;
  return age;
}

/** "José María" -> "JOSE"; "LUCIEN, NICOLAS" -> "LUCIEN"; "Jean-Luc" -> "JEANLUC". */
export function firstNameToken(name: string): string {
  const first = stripMarks(name).toUpperCase().trim().split(/[\s,]+/)[0] ?? "";
  return first.replace(/[^A-Z]/g, "");
}

/** "O'Brien-Smith" -> "OBRIENSMITH", so punctuation and spacing differences don't matter. */
export function lettersOnly(text: string): string {
  return stripMarks(text).toUpperCase().replace(/[^A-Z]/g, "");
}

export function alphanumeric(text: string): string {
  return stripMarks(text).toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function isoDate({ year, month, day }: VerifiedIdentity["dateOfBirth"]): string {
  const valid =
    Number.isInteger(year) && Number.isInteger(month) && Number.isInteger(day) &&
    year >= 1900 && month >= 1 && month <= 12 && day >= 1 && day <= 31;
  if (!valid) throw new Error("date of birth is not a valid calendar date");
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function stripMarks(text: string): string {
  return text.normalize("NFKD").replace(/[̀-ͯ]/g, "");
}

function hmac(secret: Uint8Array, material: string): string {
  return createHmac("sha256", secret).update(material, "utf8").digest("hex");
}
