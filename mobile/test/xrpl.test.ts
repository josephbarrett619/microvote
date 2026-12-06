import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveKeypair, generateSeed } from "ripple-keypairs";
import { ballotMessage, randomNonce, signXrplBallot, utf8Hex } from "../src/lib/xrplBallot";
import * as server from "../../server/src/xrpl/protocol";

const POLL = "rPoLLAccountxxxxxxxxxxxxxxxxxxxxx";

test("XRPL ballot message and hex encoding match the server byte for byte", () => {
  const b = { pollId: "library-hours", choice: 1, voterId: "d991ac5b83f38520d8a837be88b4e1e9", deadline: 1_900_000_000, nonce: randomNonce() };
  assert.equal(ballotMessage(b, POLL), server.ballotMessage(b, POLL));
  assert.equal(utf8Hex("héllo ✓"), server.utf8Hex("héllo ✓"));
});

test("a ballot signed by the app validates on the server and is bound to its poll account", () => {
  const { publicKey, privateKey } = deriveKeypair(generateSeed({ algorithm: "ed25519" }));
  const b = { pollId: "library-hours", choice: 0, voterId: "d991ac5b83f38520d8a837be88b4e1e9", deadline: 1_900_000_000, nonce: randomNonce() };
  const memo = server.validateBallotMemo(signXrplBallot(b, POLL, privateKey));
  assert.equal(server.verifyBallotSignature(memo, POLL, publicKey), true);
  assert.equal(server.verifyBallotSignature(memo, "rOtherPollxxxxxxxxxxxxxxxxxxxxxxx", publicKey), false);
  assert.equal(server.verifyBallotSignature({ ...memo, ballot: { ...memo.ballot, choice: 1 } }, POLL, publicKey), false);
});
