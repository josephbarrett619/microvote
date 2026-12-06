import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-toolbox/network-helpers";

const code = (text: string) => ethers.id(text);
const CA50 = code("US-CA-CD50");
const CA52 = code("US-CA-CD52");
const DAY = 24 * 60 * 60;
const Mode = { OnePersonOneVote: 0, Quadratic: 1 } as const;

// Must match BALLOT_TYPEHASH in PollManager.sol and server/src/core/eip712.ts.
const BALLOT_TYPES = {
  Ballot: [
    { name: "pollId", type: "uint256" },
    { name: "votes", type: "uint32[]" },
    { name: "voter", type: "address" },
    { name: "deadline", type: "uint256" },
  ],
};

async function deploy() {
  const [admin, registrar, creator, relayer, alice, bob, carol, aliceNewPhone, stranger] = await ethers.getSigners();
  const registry = await ethers.deployContract("VoterRegistry", [admin.address, registrar.address]);
  const polls = await ethers.deployContract("PollManager", [
    admin.address,
    creator.address,
    await registry.getAddress(),
  ]);

  const expiresAt = (await time.latest()) + 365 * DAY;
  const ids = {
    alice: ethers.id("voter:alice"),
    bob: ethers.id("voter:bob"),
    carol: ethers.id("voter:carol"),
  };
  await registry.connect(registrar).register(alice.address, ids.alice, [CA50], expiresAt);
  await registry.connect(registrar).register(bob.address, ids.bob, [CA50], expiresAt);
  await registry.connect(registrar).register(carol.address, ids.carol, [CA52], expiresAt);

  return { registry, polls, admin, registrar, creator, relayer, alice, bob, carol, aliceNewPhone, stranger, ids };
}

type Ctx = Awaited<ReturnType<typeof deploy>>;

interface PollConfigInput {
  metadataURI: string;
  jurisdiction: string;
  optionCount: number;
  mode: number;
  creditsPerVoter: number;
  opensAt: number;
  closesAt: number;
}

async function createPoll(ctx: Ctx, overrides: Partial<PollConfigInput> = {}) {
  const now = await time.latest();
  const config: PollConfigInput = {
    metadataURI: "ipfs://example-poll",
    jurisdiction: CA50,
    optionCount: 3,
    mode: Mode.OnePersonOneVote,
    creditsPerVoter: 0,
    opensAt: now,
    closesAt: now + 7 * DAY,
    ...overrides,
  };
  await ctx.polls.connect(ctx.creator).createPoll(config);
  return { pollId: await ctx.polls.pollCount(), config };
}

async function tallyOf(ctx: Ctx, pollId: bigint) {
  return [...(await ctx.polls.tallyOf(pollId))];
}

async function signBallot(ctx: Ctx, signer: Ctx["alice"], ballot: { pollId: bigint; votes: number[]; voter: string; deadline: number }) {
  const domain = {
    name: "MicroVote",
    version: "1",
    chainId: (await ethers.provider.getNetwork()).chainId,
    verifyingContract: await ctx.polls.getAddress(),
  };
  return { domain, signature: await signer.signTypedData(domain, BALLOT_TYPES, ballot) };
}

describe("PollManager", () => {
  describe("one person, one vote", () => {
    it("counts a ballot and refuses a second one from the same person", async () => {
      const ctx = await loadFixture(deploy);
      const { pollId } = await createPoll(ctx);

      await expect(ctx.polls.connect(ctx.alice).castVote(pollId, [0, 1, 0]))
        .to.emit(ctx.polls, "VoteCast")
        .withArgs(pollId, ctx.ids.alice, ctx.alice.address, [0n, 1n, 0n]);
      await ctx.polls.connect(ctx.bob).castVote(pollId, [0, 1, 0]);

      expect(await tallyOf(ctx, pollId)).to.deep.equal([0n, 2n, 0n]);
      expect((await ctx.polls.getPoll(pollId)).ballotCount).to.equal(2n);
      expect(await ctx.polls.hasVoted(pollId, ctx.ids.alice)).to.equal(true);

      await expect(ctx.polls.connect(ctx.alice).castVote(pollId, [1, 0, 0]))
        .to.be.revertedWithCustomError(ctx.polls, "AlreadyVoted")
        .withArgs(pollId, ctx.ids.alice);
    });

    it("rejects ballots that don't pick exactly one option", async () => {
      const ctx = await loadFixture(deploy);
      const { pollId } = await createPoll(ctx);
      const vote = (votes: number[]) => ctx.polls.connect(ctx.alice).castVote(pollId, votes);

      await expect(vote([1, 1, 0])).to.be.revertedWithCustomError(ctx.polls, "InvalidAllocation");
      await expect(vote([2, 0, 0])).to.be.revertedWithCustomError(ctx.polls, "InvalidAllocation");
      await expect(vote([0, 0, 0])).to.be.revertedWithCustomError(ctx.polls, "InvalidAllocation");
      await expect(vote([1, 0]))
        .to.be.revertedWithCustomError(ctx.polls, "WrongOptionCount")
        .withArgs(2, 3);
    });
  });

  describe("quadratic", () => {
    it("lets voters spend exactly their credits and never more", async () => {
      const ctx = await loadFixture(deploy);
      const { pollId } = await createPoll(ctx, { mode: Mode.Quadratic, creditsPerVoter: 100 });

      // 6² + 8² = 100 credits: the whole budget.
      await ctx.polls.connect(ctx.alice).castVote(pollId, [6, 8, 0]);
      // 10² + 1² = 101 credits: one too many.
      await expect(ctx.polls.connect(ctx.bob).castVote(pollId, [10, 1, 0]))
        .to.be.revertedWithCustomError(ctx.polls, "OverBudget")
        .withArgs(101, 100);
      await expect(ctx.polls.connect(ctx.bob).castVote(pollId, [0, 0, 0]))
        .to.be.revertedWithCustomError(ctx.polls, "InvalidAllocation");
      // 3² + 4² + 5² = 50 credits: spreading votes is cheaper.
      await ctx.polls.connect(ctx.bob).castVote(pollId, [3, 4, 5]);

      expect(await tallyOf(ctx, pollId)).to.deep.equal([9n, 12n, 5n]);
    });
  });

  describe("eligibility and timing", () => {
    it("only admits registered voters from the poll's jurisdiction", async () => {
      const ctx = await loadFixture(deploy);
      const { pollId } = await createPoll(ctx);

      await expect(ctx.polls.connect(ctx.carol).castVote(pollId, [1, 0, 0]))
        .to.be.revertedWithCustomError(ctx.polls, "NotEligible")
        .withArgs(ctx.carol.address);
      await expect(ctx.polls.connect(ctx.stranger).castVote(pollId, [1, 0, 0]))
        .to.be.revertedWithCustomError(ctx.polls, "NotEligible")
        .withArgs(ctx.stranger.address);
    });

    it("only accepts ballots while the poll is open", async () => {
      const ctx = await loadFixture(deploy);
      const now = await time.latest();
      const opensAt = now + DAY;
      const closesAt = now + 2 * DAY;
      const { pollId } = await createPoll(ctx, { opensAt, closesAt });

      await expect(ctx.polls.connect(ctx.alice).castVote(pollId, [1, 0, 0]))
        .to.be.revertedWithCustomError(ctx.polls, "PollNotOpen")
        .withArgs(pollId);

      await time.increaseTo(opensAt);
      await ctx.polls.connect(ctx.bob).castVote(pollId, [1, 0, 0]);

      await time.increaseTo(closesAt);
      await expect(ctx.polls.connect(ctx.alice).castVote(pollId, [1, 0, 0]))
        .to.be.revertedWithCustomError(ctx.polls, "PollClosed")
        .withArgs(pollId);
    });

    it("keeps one ballot per person after a wallet move", async () => {
      const ctx = await loadFixture(deploy);
      const { pollId } = await createPoll(ctx);
      await ctx.polls.connect(ctx.alice).castVote(pollId, [1, 0, 0]);

      await ctx.registry.connect(ctx.registrar).rebind(ctx.alice.address, ctx.aliceNewPhone.address);

      await expect(ctx.polls.connect(ctx.aliceNewPhone).castVote(pollId, [0, 1, 0]))
        .to.be.revertedWithCustomError(ctx.polls, "AlreadyVoted")
        .withArgs(pollId, ctx.ids.alice);

      const { pollId: nextPoll } = await createPoll(ctx);
      await expect(ctx.polls.connect(ctx.alice).castVote(nextPoll, [1, 0, 0]))
        .to.be.revertedWithCustomError(ctx.polls, "NotEligible")
        .withArgs(ctx.alice.address);
      await ctx.polls.connect(ctx.aliceNewPhone).castVote(nextPoll, [1, 0, 0]);
    });

    it("refuses unknown polls", async () => {
      const ctx = await loadFixture(deploy);
      await expect(ctx.polls.connect(ctx.alice).castVote(99, [1, 0, 0]))
        .to.be.revertedWithCustomError(ctx.polls, "UnknownPoll")
        .withArgs(99);
      await expect(ctx.polls.tallyOf(99)).to.be.revertedWithCustomError(ctx.polls, "UnknownPoll");
    });
  });

  describe("relayed ballots", () => {
    it("accepts a ballot the voter signed, submitted by a relayer that pays the gas", async () => {
      const ctx = await loadFixture(deploy);
      const { pollId } = await createPoll(ctx);
      const deadline = (await time.latest()) + 600;
      const ballot = { pollId, votes: [0, 0, 1], voter: ctx.alice.address, deadline };
      const { domain, signature } = await signBallot(ctx, ctx.alice, ballot);

      // The contract's digest matches what any EIP-712 wallet shows and signs.
      expect(await ctx.polls.ballotDigest(pollId, ballot.votes, ballot.voter, deadline)).to.equal(
        ethers.TypedDataEncoder.hash(domain, BALLOT_TYPES, ballot),
      );

      await expect(ctx.polls.connect(ctx.relayer).castVoteBySig(pollId, ballot.votes, ballot.voter, deadline, signature))
        .to.emit(ctx.polls, "VoteCast")
        .withArgs(pollId, ctx.ids.alice, ctx.alice.address, [0n, 0n, 1n]);
      expect(await tallyOf(ctx, pollId)).to.deep.equal([0n, 0n, 1n]);

      // Replaying the same signature does nothing.
      await expect(ctx.polls.connect(ctx.relayer).castVoteBySig(pollId, ballot.votes, ballot.voter, deadline, signature))
        .to.be.revertedWithCustomError(ctx.polls, "AlreadyVoted");
    });

    it("rejects forged, altered and expired ballots", async () => {
      const ctx = await loadFixture(deploy);
      const { pollId } = await createPoll(ctx);
      const deadline = (await time.latest()) + 600;
      const relay = ctx.polls.connect(ctx.relayer);

      // Bob signs a ballot claiming to be Alice.
      const forged = { pollId, votes: [1, 0, 0], voter: ctx.alice.address, deadline };
      const { signature: bobsSignature } = await signBallot(ctx, ctx.bob, forged);
      await expect(relay.castVoteBySig(pollId, forged.votes, forged.voter, deadline, bobsSignature))
        .to.be.revertedWithCustomError(ctx.polls, "InvalidSignature")
        .withArgs(ctx.alice.address);

      // The relayer changes Alice's choice.
      const honest = { pollId, votes: [1, 0, 0], voter: ctx.alice.address, deadline };
      const { signature } = await signBallot(ctx, ctx.alice, honest);
      await expect(relay.castVoteBySig(pollId, [0, 1, 0], ctx.alice.address, deadline, signature))
        .to.be.revertedWithCustomError(ctx.polls, "InvalidSignature")
        .withArgs(ctx.alice.address);

      // The deadline has passed.
      const stale = { pollId, votes: [1, 0, 0], voter: ctx.alice.address, deadline: (await time.latest()) - 1 };
      const { signature: staleSignature } = await signBallot(ctx, ctx.alice, stale);
      await expect(relay.castVoteBySig(pollId, stale.votes, stale.voter, stale.deadline, staleSignature))
        .to.be.revertedWithCustomError(ctx.polls, "SignatureExpired")
        .withArgs(stale.deadline);
    });
  });

  describe("security review: replay, domain, malleability, overflow", () => {
    it("binds a signature to one poll and one contract", async () => {
      const ctx = await loadFixture(deploy);
      const { pollId: first } = await createPoll(ctx);
      const { pollId: second } = await createPoll(ctx);
      const deadline = (await time.latest()) + 600;
      const ballot = { pollId: first, votes: [1, 0, 0], voter: ctx.alice.address, deadline };
      const { signature } = await signBallot(ctx, ctx.alice, ballot);
      const relay = ctx.polls.connect(ctx.relayer);
      await expect(relay.castVoteBySig(second, ballot.votes, ballot.voter, deadline, signature))
        .to.be.revertedWithCustomError(ctx.polls, "InvalidSignature");

      // Same ballot signed for another PollManager deployment (another verifyingContract).
      const other = { name: "MicroVote", version: "1", chainId: (await ethers.provider.getNetwork()).chainId, verifyingContract: ctx.stranger.address };
      const foreign = await ctx.alice.signTypedData(other, BALLOT_TYPES, ballot);
      await expect(relay.castVoteBySig(first, ballot.votes, ballot.voter, deadline, foreign))
        .to.be.revertedWithCustomError(ctx.polls, "InvalidSignature");
    });

    it("rejects the malleable (high-s) twin of a valid signature", async () => {
      const ctx = await loadFixture(deploy);
      const { pollId } = await createPoll(ctx);
      const deadline = (await time.latest()) + 600;
      const ballot = { pollId, votes: [1, 0, 0], voter: ctx.alice.address, deadline };
      const { signature } = await signBallot(ctx, ctx.alice, ballot);
      const sig = ethers.Signature.from(signature);
      const N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
      const highS = ethers.toBeHex(N - BigInt(sig.s), 32);
      const twin = ethers.concat([sig.r, highS, sig.v === 27 ? "0x1c" : "0x1b"]);
      await expect(ctx.polls.connect(ctx.relayer).castVoteBySig(pollId, ballot.votes, ballot.voter, deadline, twin))
        .to.be.revertedWithCustomError(ctx.polls, "InvalidSignature");
    });

    it("doesn't let a revoked voter vote by signature", async () => {
      const ctx = await loadFixture(deploy);
      const { pollId } = await createPoll(ctx);
      await ctx.registry.connect(ctx.registrar).revoke(ctx.alice.address);
      const deadline = (await time.latest()) + 600;
      const ballot = { pollId, votes: [1, 0, 0], voter: ctx.alice.address, deadline };
      const { signature } = await signBallot(ctx, ctx.alice, ballot);
      await expect(ctx.polls.connect(ctx.relayer).castVoteBySig(pollId, ballot.votes, ballot.voter, deadline, signature))
        .to.be.revertedWithCustomError(ctx.polls, "NotEligible");
    });

    it("treats huge quadratic allocations as over budget, not as an overflow", async () => {
      const ctx = await loadFixture(deploy);
      const { pollId } = await createPoll(ctx, { optionCount: 16, mode: Mode.Quadratic, creditsPerVoter: 100 });
      const max = 2 ** 32 - 1;
      await expect(ctx.polls.connect(ctx.alice).castVote(pollId, Array(16).fill(max)))
        .to.be.revertedWithCustomError(ctx.polls, "OverBudget");
    });

    it("keeps role administration with the admin only", async () => {
      const ctx = await loadFixture(deploy);
      const role = await ctx.polls.POLL_CREATOR_ROLE();
      await expect(ctx.polls.connect(ctx.creator).grantRole(role, ctx.stranger.address))
        .to.be.revertedWithCustomError(ctx.polls, "AccessControlUnauthorizedAccount");
      const registrar = await ctx.registry.REGISTRAR_ROLE();
      await expect(ctx.registry.connect(ctx.registrar).grantRole(registrar, ctx.stranger.address))
        .to.be.revertedWithCustomError(ctx.registry, "AccessControlUnauthorizedAccount");
    });
  });

  describe("poll creation", () => {
    it("is limited to poll creators", async () => {
      const ctx = await loadFixture(deploy);
      const role = await ctx.polls.POLL_CREATOR_ROLE();
      const now = await time.latest();

      await expect(
        ctx.polls.connect(ctx.stranger).createPoll({
          metadataURI: "ipfs://example-poll",
          jurisdiction: CA50,
          optionCount: 2,
          mode: Mode.OnePersonOneVote,
          creditsPerVoter: 0,
          opensAt: now,
          closesAt: now + DAY,
        }),
      )
        .to.be.revertedWithCustomError(ctx.polls, "AccessControlUnauthorizedAccount")
        .withArgs(ctx.stranger.address, role);
    });

    it("rejects invalid settings", async () => {
      const ctx = await loadFixture(deploy);
      const now = await time.latest();
      const attempt = (overrides: Partial<PollConfigInput>) => createPoll(ctx, overrides);

      await expect(attempt({ optionCount: 1 }))
        .to.be.revertedWithCustomError(ctx.polls, "InvalidOptionCount")
        .withArgs(1);
      await expect(attempt({ optionCount: 17 }))
        .to.be.revertedWithCustomError(ctx.polls, "InvalidOptionCount")
        .withArgs(17);
      await expect(attempt({ jurisdiction: ethers.ZeroHash })).to.be.revertedWithCustomError(
        ctx.polls,
        "InvalidJurisdiction",
      );
      await expect(attempt({ opensAt: now + DAY, closesAt: now + DAY }))
        .to.be.revertedWithCustomError(ctx.polls, "InvalidSchedule")
        .withArgs(now + DAY, now + DAY);
      await expect(attempt({ mode: Mode.Quadratic, creditsPerVoter: 0 }))
        .to.be.revertedWithCustomError(ctx.polls, "InvalidCredits")
        .withArgs(0);
      await expect(attempt({ mode: Mode.OnePersonOneVote, creditsPerVoter: 5 }))
        .to.be.revertedWithCustomError(ctx.polls, "InvalidCredits")
        .withArgs(5);
    });
  });
});
