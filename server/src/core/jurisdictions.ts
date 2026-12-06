/**
 * Jurisdiction codes: the public, human-readable names polls target, such as "US-CA-CD50".
 * On chain they are stored as keccak256 of the code's UTF-8 text.
 */

/** Where a voter lives, resolved from their verified address by a DistrictLookup. */
export interface PlaceAssignment {
  /** ISO 3166-1 alpha-2, e.g. "US". */
  country: string;
  /** Two-letter state code, e.g. "CA". */
  state?: string;
  /** Congressional district number; 0 means an at-large seat. */
  congressionalDistrict?: number;
  county?: string;
  city?: string;
  schoolDistrict?: string;
}

const CODE_PATTERN = /^[A-Z]{2}(-[A-Z0-9]+)*$/;

/** Turns free text into the code alphabet: A-Z, 0-9 and single dashes. "Poway USD" -> "POWAY-USD". */
export function codeSegment(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Every jurisdiction a voter belongs to, broadest first. Each poll targets exactly one. */
export function jurisdictionCodes(place: PlaceAssignment): string[] {
  const country = codeSegment(place.country);
  if (!/^[A-Z]{2}$/.test(country)) {
    throw new Error(`country must be a two-letter code, got "${place.country}"`);
  }
  const codes = [country];
  if (!place.state) return codes;

  const stateSegment = codeSegment(place.state);
  if (!stateSegment) throw new Error("state is empty after normalization");
  const state = `${country}-${stateSegment}`;
  codes.push(state);

  if (place.congressionalDistrict !== undefined) {
    const district = place.congressionalDistrict;
    if (!Number.isInteger(district) || district < 0) {
      throw new Error(`congressional district must be a whole number, got ${district}`);
    }
    codes.push(district === 0 ? `${state}-CD-AL` : `${state}-CD${district}`);
  }
  addNamed(codes, `${state}-COUNTY`, place.county);
  addNamed(codes, `${state}-CITY`, place.city);
  addNamed(codes, `${state}-SCHOOL`, place.schoolDistrict);
  return codes;
}

/** True for a well-formed code, e.g. when an admin types one in to create a poll. */
export function isJurisdictionCode(code: string): boolean {
  return CODE_PATTERN.test(code);
}

function addNamed(codes: string[], prefix: string, name: string | undefined) {
  if (!name) return;
  const segment = codeSegment(name);
  if (segment) codes.push(`${prefix}-${segment}`);
}
