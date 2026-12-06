import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-toolbox/network-helpers";

const code = (text: string) => ethers.id(text); // keccak256 of the UTF-8 jurisdiction code
const US = code("US");
const CA50 = code("US-CA-CD50");
const CA52 = code("US-CA-CD52");
const YEAR = 365 * 24 * 60 * 60;

async function deployRegistry() {
  const [admin, registrar, alice, bob, aliceNewPhone, stranger] = await ethers.getSigners();
  const registry = await ethers.deployContract("VoterRegistry", [admin.address, registrar.address]);
  const expiresAt = BigInt((await time.latest()) + 2 * YEAR);
  const aliceId = ethers.id("voter:alice");
  const bobId = ethers.id("voter:bob");
  return { registry, admin, registrar, alice, bob, aliceNewPhone, stranger, expiresAt, aliceId, bobId };
}

async function withAlice() {
  const ctx = await deployRegistry();
  await ctx.registry.connect(ctx.registrar).register(ctx.alice.address, ctx.aliceId, [US, CA50], ctx.expiresAt);
  return ctx;
}

describe("VoterRegistry", () => {
  it("registers a voter who is eligible only in their own jurisdictions", async () => {
    const { registry, registrar, alice, expiresAt, aliceId } = await loadFixture(deployRegistry);

    await expect(registry.connect(registrar).register(alice.address, aliceId, [US, CA50], expiresAt))
      .to.emit(registry, "VoterRegistered")
      .withArgs(aliceId, alice.address, [US, CA50], expiresAt);

    expect(await registry.isEligible(alice.address, US)).to.equal(true);
    expect(await registry.isEligible(alice.address, CA50)).to.equal(true);
    expect(await registry.isEligible(alice.address, CA52)).to.equal(false);
    expect(await registry.eligibleVoterId(alice.address, CA50)).to.equal(aliceId);
    expect(await registry.eligibleVoterId(alice.address, CA52)).to.equal(ethers.ZeroHash);
    expect(await registry.voterIdOf(alice.address)).to.equal(aliceId);
    expect(await registry.walletOf(aliceId)).to.equal(alice.address);
    expect(await registry.voterCount()).to.equal(1n);
  });

  it("only lets the registrar write", async () => {
    const { registry, stranger, alice, expiresAt, aliceId } = await loadFixture(deployRegistry);
    const role = await registry.REGISTRAR_ROLE();

    await expect(registry.connect(stranger).register(alice.address, aliceId, [CA50], expiresAt))
      .to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount")
      .withArgs(stranger.address, role);
  });

  it("never reuses a wallet or a voter ID", async () => {
    const { registry, registrar, alice, bob, expiresAt, aliceId, bobId } = await loadFixture(withAlice);

    await expect(registry.connect(registrar).register(alice.address, bobId, [CA50], expiresAt))
      .to.be.revertedWithCustomError(registry, "WalletAlreadyUsed")
      .withArgs(alice.address);
    await expect(registry.connect(registrar).register(bob.address, aliceId, [CA50], expiresAt))
      .to.be.revertedWithCustomError(registry, "VoterIdAlreadyUsed")
      .withArgs(aliceId);
  });

  it("rejects registrations that are already expired", async () => {
    const { registry, registrar, alice, aliceId } = await loadFixture(deployRegistry);
    const past = BigInt(await time.latest());

    await expect(registry.connect(registrar).register(alice.address, aliceId, [CA50], past))
      .to.be.revertedWithCustomError(registry, "ExpiryNotInFuture")
      .withArgs(past);
  });

  it("ends eligibility at expiry and restores it on renewal", async () => {
    const { registry, registrar, alice, expiresAt, aliceId } = await loadFixture(withAlice);

    await time.increaseTo(expiresAt + 1n);
    expect(await registry.isEligible(alice.address, CA50)).to.equal(false);

    const renewedUntil = BigInt((await time.latest()) + YEAR);
    await expect(registry.connect(registrar).renew(aliceId, renewedUntil))
      .to.emit(registry, "VoterRenewed")
      .withArgs(aliceId, renewedUntil);
    expect(await registry.isEligible(alice.address, CA50)).to.equal(true);
  });

  it("moves a voter to a new wallet and retires the old one for good", async () => {
    const { registry, registrar, alice, bob, aliceNewPhone, expiresAt, aliceId, bobId } =
      await loadFixture(withAlice);

    await expect(registry.connect(registrar).rebind(alice.address, aliceNewPhone.address))
      .to.emit(registry, "VoterRebound")
      .withArgs(aliceId, alice.address, aliceNewPhone.address);

    expect(await registry.isEligible(alice.address, CA50)).to.equal(false);
    expect(await registry.isEligible(aliceNewPhone.address, CA50)).to.equal(true);
    expect(await registry.voterIdOf(aliceNewPhone.address)).to.equal(aliceId);
    expect(await registry.walletOf(aliceId)).to.equal(aliceNewPhone.address);

    // The retired wallet can't be handed to someone else.
    await expect(registry.connect(registrar).register(alice.address, bobId, [CA50], expiresAt))
      .to.be.revertedWithCustomError(registry, "WalletAlreadyUsed")
      .withArgs(alice.address);
    // And it can't be moved again.
    await expect(registry.connect(registrar).rebind(alice.address, bob.address))
      .to.be.revertedWithCustomError(registry, "NotActive")
      .withArgs(alice.address);
  });

  it("revokes and reinstates without issuing a new voter ID", async () => {
    const { registry, registrar, alice, aliceNewPhone, aliceId } = await loadFixture(withAlice);

    await expect(registry.connect(registrar).revoke(alice.address))
      .to.emit(registry, "VoterRevoked")
      .withArgs(aliceId, alice.address);
    expect(await registry.isEligible(alice.address, CA50)).to.equal(false);

    const later = BigInt((await time.latest()) + YEAR);
    await expect(registry.connect(registrar).renew(aliceId, later))
      .to.be.revertedWithCustomError(registry, "NotActive")
      .withArgs(alice.address);
    await expect(registry.connect(registrar).rebind(alice.address, aliceNewPhone.address))
      .to.be.revertedWithCustomError(registry, "NotActive")
      .withArgs(alice.address);

    await expect(registry.connect(registrar).reinstate(alice.address))
      .to.emit(registry, "VoterReinstated")
      .withArgs(aliceId, alice.address);
    expect(await registry.isEligible(alice.address, CA50)).to.equal(true);
    expect(await registry.voterIdOf(alice.address)).to.equal(aliceId);
  });

  it("won't reinstate a wallet the voter has moved away from", async () => {
    const { registry, registrar, alice, aliceNewPhone } = await loadFixture(withAlice);
    await registry.connect(registrar).rebind(alice.address, aliceNewPhone.address);

    await expect(registry.connect(registrar).reinstate(alice.address))
      .to.be.revertedWithCustomError(registry, "NotCurrentWallet")
      .withArgs(alice.address);
  });

  it("replaces jurisdictions and rejects bad lists", async () => {
    const { registry, registrar, alice, aliceId } = await loadFixture(withAlice);

    await expect(registry.connect(registrar).setJurisdictions(aliceId, [US, CA52]))
      .to.emit(registry, "JurisdictionsUpdated")
      .withArgs(aliceId, [US, CA52]);
    expect(await registry.isEligible(alice.address, CA50)).to.equal(false);
    expect(await registry.isEligible(alice.address, CA52)).to.equal(true);
    expect([...(await registry.jurisdictionsOf(aliceId))]).to.deep.equal([US, CA52]);

    await expect(registry.connect(registrar).setJurisdictions(aliceId, [US, US]))
      .to.be.revertedWithCustomError(registry, "DuplicateJurisdiction")
      .withArgs(US);
    await expect(registry.connect(registrar).setJurisdictions(aliceId, [ethers.ZeroHash]))
      .to.be.revertedWithCustomError(registry, "InvalidJurisdiction");

    const tooMany = Array.from({ length: 17 }, (_, i) => code(`US-TEST-${i}`));
    await expect(registry.connect(registrar).setJurisdictions(aliceId, tooMany))
      .to.be.revertedWithCustomError(registry, "TooManyJurisdictions")
      .withArgs(17);

    await expect(registry.connect(registrar).setJurisdictions(ethers.id("voter:nobody"), [US]))
      .to.be.revertedWithCustomError(registry, "UnknownVoter");
  });
});
