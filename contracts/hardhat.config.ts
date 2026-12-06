import type { HardhatUserConfig } from "hardhat/config";
import { vars } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";

// Secrets live in Hardhat's encrypted-at-rest variable store, not in this file:
//   npx hardhat vars set DEPLOYER_PRIVATE_KEY
//   npx hardhat vars set BASE_SEPOLIA_RPC_URL   (optional; the public endpoint is the default)
const accounts = vars.has("DEPLOYER_PRIVATE_KEY") ? [vars.get("DEPLOYER_PRIVATE_KEY")] : [];

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.28",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "cancun",
    },
  },
  networks: {
    baseSepolia: {
      url: vars.get("BASE_SEPOLIA_RPC_URL", "https://sepolia.base.org"),
      chainId: 84532,
      accounts,
    },
    base: {
      url: vars.get("BASE_RPC_URL", "https://mainnet.base.org"),
      chainId: 8453,
      accounts,
    },
  },
};

export default config;
