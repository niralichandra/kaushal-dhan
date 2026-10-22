import type { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "cancun",
    },
  },
  networks: {
    // `npm run chain` starts this node; deploy with `npm run chain:deploy`.
    // Only local development networks are configured on purpose: no testnet/mainnet keys live here.
    localhost: {
      url: process.env.CHAIN_RPC_URL ?? "http://127.0.0.1:8545",
    },
  },
};

export default config;
