import { existsSync, readFileSync } from "node:fs";
import hre from "hardhat";
import { verifyContract } from "@nomicfoundation/hardhat-verify/verify";
import type { Address } from "viem";
import { SEQUENCER_FEED, USDC } from "./config.js";

// Publishes source for the factory and every vault. Already verified contracts are skipped.
const record = "deployments/base.json";
if (!existsSync(record)) throw new Error(`No ${record}. Run npm run deploy first.`);
const { factory: address, deployer } = JSON.parse(readFileSync(record, "utf8")) as { factory: Address; deployer: Address };
const { viem } = await hre.network.create("base");
const factory = await viem.getContractAt("TrancheFactory", address);

const targets: { address: Address; contract: string; constructorArgs: unknown[] }[] = [
  { address, contract: "contracts/TrancheFactory.sol:TrancheFactory", constructorArgs: [USDC, SEQUENCER_FEED, deployer] },
];
const count = await factory.read.vaultCount();
for (let i = 0n; i < count; i++) {
  const v = await viem.getContractAt("TrancheVault", await factory.read.vaults([i]));
  const assets: unknown[] = [];
  const n = await v.read.assetCount();
  for (let j = 0n; j < n; j++) assets.push(await v.read.assetConfig([j]));
  targets.push({
    address: v.address,
    contract: "contracts/TrancheVault.sol:TrancheVault",
    constructorArgs: [
      USDC, await v.read.creator(), await v.read.name(), await v.read.symbol(), assets,
      await v.read.driftBps(), await v.read.creatorFeeBps(), SEQUENCER_FEED,
    ],
  });
}

const providers = process.env.ETHERSCAN_API_KEY ? (["sourcify", "etherscan"] as const) : (["sourcify"] as const);
let failed = 0;
for (const t of targets) {
  for (const provider of providers) {
    try {
      await verifyContract({ ...t, provider }, hre);
    } catch (e) {
      failed++;
      console.error(t.address, provider, (e as Error).message.split("\n")[0]);
    }
  }
}
if (failed) process.exitCode = 1;
