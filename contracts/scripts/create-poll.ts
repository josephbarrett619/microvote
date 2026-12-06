import { ethers } from "hardhat";

/**
 * Creates a poll on a deployed PollManager, signed by an account with POLL_CREATOR_ROLE
 * (the deployer, by default). Example on the local chain:
 *
 *   POLLS_ADDRESS=0x... JURISDICTION=US-CA-CD50 OPTIONS=3 \
 *     npx hardhat run scripts/create-poll.ts --network localhost
 *
 * Optional: MODE=quadratic CREDITS=100 DAYS=7 METADATA_URI=ipfs://...
 */
async function main() {
  const address = process.env.POLLS_ADDRESS;
  if (!address) throw new Error("set POLLS_ADDRESS to the deployed PollManager");

  const jurisdiction = process.env.JURISDICTION ?? "US-CA-CD50";
  const quadratic = process.env.MODE === "quadratic";
  const latest = await ethers.provider.getBlock("latest");
  if (!latest) throw new Error("could not read the latest block");
  const now = latest.timestamp;

  const polls = await ethers.getContractAt("PollManager", address);
  const tx = await polls.createPoll({
    metadataURI: process.env.METADATA_URI ?? "",
    jurisdiction: ethers.id(jurisdiction),
    optionCount: Number(process.env.OPTIONS ?? 2),
    mode: quadratic ? 1 : 0,
    creditsPerVoter: quadratic ? Number(process.env.CREDITS ?? 100) : 0,
    opensAt: now,
    closesAt: now + Number(process.env.DAYS ?? 7) * 24 * 60 * 60,
  });
  await tx.wait();

  console.log(`Created poll ${await polls.pollCount()} for ${jurisdiction} (${quadratic ? "quadratic" : "one person, one vote"})`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
