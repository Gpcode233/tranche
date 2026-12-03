import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { HardhatViemHelpers } from "@nomicfoundation/hardhat-viem/types";
import { isAddressEqual, zeroAddress, type Address, type Hash } from "viem";

export type ListingInput = { ticker: string; token: Address; feed: Address; pool: Address; router: Address };
type Deployment = { chainId: number; deployer: Address; factory: Address; tx: Hash };

/**
 * Deploys and configures the factory. Safe to rerun: the deployment is recorded as soon as it is
 * sent, and every later step is skipped when the chain already shows it done.
 */
export async function deployFactory(
  viem: HardhatViemHelpers,
  o: {
    usdc: Address; sequencer: Address; listings: ListingInput[]; owner?: Address; ownerIsWallet?: boolean;
    record: string; confirmations?: number; log?: (s: string) => void;
  },
) {
  const log = o.log ?? console.log;
  const [wallet] = await viem.getWalletClients();
  if (!wallet) throw new Error("Set DEPLOYER_PRIVATE_KEY first.");
  const me = wallet.account.address;
  const client = await viem.getPublicClient();
  const chainId = await client.getChainId();
  // A wrong address here loses the factory, so a plain wallet owner must be asked for by name.
  if (o.owner && !o.ownerIsWallet && !(await client.getCode({ address: o.owner }))) {
    throw new Error(
      `FACTORY_OWNER ${o.owner} has no code on this chain. Deploy the multisig first, ` +
        `or set FACTORY_OWNER_IS_WALLET=1 if it is a normal wallet you control.`,
    );
  }

  let r: Deployment;
  if (existsSync(o.record)) {
    r = JSON.parse(readFileSync(o.record, "utf8"));
    if (r.chainId !== chainId) throw new Error(`${o.record} is for chain ${r.chainId}, not ${chainId}.`);
    log(`Resuming ${r.factory}`);
  } else {
    const { contract, deploymentTransaction } = await viem.sendDeploymentTransaction("TrancheFactory", [o.usdc, o.sequencer, me]);
    r = { chainId, deployer: me, factory: contract.address, tx: deploymentTransaction.hash };
    mkdirSync(dirname(o.record), { recursive: true });
    writeFileSync(o.record, JSON.stringify(r, null, 2) + "\n");
    log(`Sent ${r.tx}`);
  }
  const confirmations = o.confirmations ?? 1;
  const receipt = await client.waitForTransactionReceipt({ hash: r.tx, confirmations });
  if (receipt.status !== "success") throw new Error(`Deployment reverted. Delete ${o.record} and try again.`);

  const factory = await viem.getContractAt("TrancheFactory", r.factory);
  if (!isAddressEqual(await factory.read.usdc(), o.usdc) || !isAddressEqual(await factory.read.sequencerFeed(), o.sequencer)) {
    throw new Error("The recorded factory was deployed with different settings.");
  }
  log(`Factory  ${r.factory}`);

  const confirm = async (hash: Hash, what: string) => {
    const { status } = await client.waitForTransactionReceipt({ hash, confirmations });
    if (status !== "success") throw new Error(`${what}: reverted`);
  };
  const owner = await factory.read.owner();
  const isOwner = isAddressEqual(owner, me);
  for (const s of o.listings) {
    const [feed, pool, router, , enabled] = await factory.read.listings([s.token]);
    if (enabled && isAddressEqual(feed, s.feed) && isAddressEqual(pool, s.pool) && isAddressEqual(router, s.router)) {
      log(`Already  ${s.ticker}`);
      continue;
    }
    if (!isOwner) throw new Error(`${s.ticker} is not listed as expected, and this key does not own the factory.`);
    await confirm(await factory.write.list([s.token, s.feed, s.pool, s.router]), s.ticker);
    log(`Listed   ${s.ticker}`);
  }

  const pending = await factory.read.pendingOwner();
  if (o.owner && !isAddressEqual(owner, o.owner)) {
    if (!isOwner) throw new Error(`Factory is owned by ${owner}, which is neither this key nor FACTORY_OWNER.`);
    if (!isAddressEqual(pending, o.owner)) await confirm(await factory.write.transferOwnership([o.owner]), "transferOwnership");
    log(`Ownership offered to ${o.owner}. It must call acceptOwnership() on ${r.factory}.`);
  } else if (!o.owner && isOwner && isAddressEqual(pending, zeroAddress)) {
    log("WARNING: the deployer key owns the factory. Set FACTORY_OWNER to a multisig and rerun.");
  }
  return r.factory;
}
