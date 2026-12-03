import { defineConfig, configVariable } from "hardhat/config";
import hardhatViem from "@nomicfoundation/hardhat-viem";
import hardhatViemAssertions from "@nomicfoundation/hardhat-viem-assertions";
import hardhatVerify from "@nomicfoundation/hardhat-verify";
import hardhatNodeTestRunner from "@nomicfoundation/hardhat-node-test-runner";
import hardhatNetworkHelpers from "@nomicfoundation/hardhat-network-helpers";

// One compiler setup for tests and deploys. A single-version config would let the production
// profile drop these settings and ship bytecode the tests never ran.
const compiler = {
  version: "0.8.28",
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "cancun", viaIR: true },
};

export default defineConfig({
  plugins: [hardhatViem, hardhatViemAssertions, hardhatNodeTestRunner, hardhatNetworkHelpers, hardhatVerify],
  solidity: { profiles: { default: compiler, production: compiler } },
  verify: { etherscan: { apiKey: process.env.ETHERSCAN_API_KEY ?? "" } },
  networks: {
    base: {
      type: "http",
      chainType: "op",
      url: process.env.BASE_RPC_URL ?? "https://mainnet.base.org",
      accounts: process.env.DEPLOYER_PRIVATE_KEY ? [configVariable("DEPLOYER_PRIVATE_KEY")] : [],
    },
  },
});
