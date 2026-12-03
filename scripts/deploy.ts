import { network } from "hardhat";
import { formatEther, isAddress, parseAbi, type Address } from "viem";
import { STOCKS } from "../lib/stocks.js";
import { ROUTERS, SEQUENCER_FEED, USDC } from "./config.js";
import { deployFactory, type ListingInput } from "./deploy-factory.js";

// Real deployment to Base mainnet. Needs DEPLOYER_PRIVATE_KEY and ETH for gas. Safe to rerun.
const owner = process.env.FACTORY_OWNER || undefined;
if (owner && !isAddress(owner)) throw new Error("FACTORY_OWNER is not a valid address.");
const { viem } = await network.create("base");
const [wallet] = await viem.getWalletClients();
if (!wallet) throw new Error("Set DEPLOYER_PRIVATE_KEY first.");
const client = await viem.getPublicClient();
if ((await client.getChainId()) !== 8453) throw new Error("Not Base mainnet.");

const poolAbi = parseAbi(["function factory() view returns (address)"]);
const listings: ListingInput[] = [];
for (const s of STOCKS) {
  const pf = await client.readContract({ address: s.pool, abi: poolAbi, functionName: "factory" });
  const router = ROUTERS[pf.toLowerCase()];
  if (!router) throw new Error(`${s.ticker}: pool factory has no known router`);
  listings.push({ ...s, router });
}

const balance = await client.getBalance({ address: wallet.account.address });
// About 5.8M gas in total by verify:mainnet; doubled for price movement and L1 data fees.
const want = (await client.getGasPrice()) * 11_600_000n;
console.log(`Deployer ${wallet.account.address}, ${formatEther(balance)} ETH; full deploy wants about ${formatEther(want)}`);
if (balance < want) console.warn("Balance is below that estimate. A partial run can be resumed.");

const factory = await deployFactory(viem, {
  usdc: USDC, sequencer: SEQUENCER_FEED, listings, owner: owner as Address | undefined,
  ownerIsWallet: process.env.FACTORY_OWNER_IS_WALLET === "1", record: "deployments/base.json", confirmations: 2,
});
console.log(`\nSet in hosting:\nNEXT_PUBLIC_FACTORY=${factory}`);
