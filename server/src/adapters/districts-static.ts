import type { PostalAddress } from "../core/identity.js";
import type { PlaceAssignment } from "../core/jurisdictions.js";
import type { DistrictLookup } from "../core/registration.js";

/**
 * Development lookup keyed by ZIP code. ZIP codes don't follow district lines, so production
 * must geocode the full address instead; the US Census Geocoder returns the congressional
 * district, county, city and school district for an address at no cost.
 */
export class StaticDistrictLookup implements DistrictLookup {
  constructor(private readonly byZip: Record<string, PlaceAssignment>) {}

  async lookup(address: PostalAddress): Promise<PlaceAssignment | null> {
    const zip = address.postalCode?.slice(0, 5);
    if (!zip) return null;
    return this.byZip[zip] ?? null;
  }
}

/** Example data for local testing only. */
export const EXAMPLE_PLACES: Record<string, PlaceAssignment> = {
  "92064": {
    country: "US",
    state: "CA",
    congressionalDistrict: 50,
    county: "San Diego",
    city: "Poway",
    schoolDistrict: "Poway USD",
  },
};
