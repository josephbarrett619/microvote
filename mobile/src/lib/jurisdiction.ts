import { id } from "ethers";
/** Matches the server: poll.jurisdiction is keccak256(utf8 code). Pure, so it is testable outside React Native. */
export function jurisdictionHash(code: string): string {
  return id(code);
}
