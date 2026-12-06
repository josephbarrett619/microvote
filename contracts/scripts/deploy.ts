import { ethers } from "hardhat";

/**
 * Deploys VoterRegistry and PollManager.
 *
 * Role holders default to the deployer, which is fine on a testnet. Before mainnet, set
 * ADMIN_ADDRESS to a multisig, and REGISTRAR_ADDRESS / POLL_CREATOR_ADDRESS to the
 * server's KMS-backed keys.
 */
async function main() {
  const [deployer] = await ethers.getSigners();
  const admin = process.env.ADMIN_ADDRESS ?? deployer.address;
  const registrar = process.env.REGISTRAR_ADDRESS ?? deployer.address;
  const pollCreator = process.env.POLL_CREATOR_ADDRESS ?? deployer.address;

  const registry = await ethers.deployContract("VoterRegistry", [admin, registrar]);
  await registry.waitForDeployment();

  const polls = await ethers.deployContract("PollManager", [admin, pollCreator, await registry.getAddress()]);
  await polls.waitForDeployment();

  const network = await ethers.provider.getNetwork();
  console.log(`Network:        ${network.name} (chain ${network.chainId})`);
  console.log(`VoterRegistry:  ${await registry.getAddress()}`);
  console.log(`PollManager:    ${await polls.getAddress()}`);
  console.log(`Admin:          ${admin}`);
  console.log(`Registrar:      ${registrar}`);
  console.log(`Poll creator:   ${pollCreator}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
