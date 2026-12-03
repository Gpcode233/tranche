import { BaseError, encodeFunctionData, erc20Abi, hexToBigInt, isHex, type Address, type Client, type Hex } from "viem";
import { call, readContract } from "viem/actions";
import { vaultAbi } from "./abi";

/** Must match TrancheVault.SKIP_USDC. */
export const SKIP_USDC = 1n << 255n;
/** Must match 10 ** TrancheVault._decimalsOffset(). */
const VIRTUAL_SHARES = 1_000_000n;

export type Leg = { token: Address; amount: bigint; bit: bigint };
export type InKindPlan = { mask: bigint; skipped: Leg[]; kept: Leg[] };

/** True only when the chain rejected the call. Network and rate-limit errors must never look like a frozen token. */
function reverted(e: unknown) {
  return e instanceof BaseError && !!e.walk((x) => {
    const { code, details } = x as { code?: number; details?: string };
    return code === 3 || /revert/i.test(details ?? "");
  });
}

async function passes(client: Client, account: Address, to: Address, data: Hex) {
  try {
    const out = (await call(client, { account, to, data })).data;
    // ERC-20s may return nothing, but an explicit false is a failed transfer.
    return !isHex(out) || out === "0x" || hexToBigInt(out) !== 0n;
  } catch (e) {
    if (reverted(e)) return false;
    throw e;
  }
}

/**
 * Works out how `me` can redeem `shares` in kind. Reads no price, so it works when feeds do not.
 * A token is skipped only if the full exit is rejected, its own transfer is rejected, and the
 * exit without it is accepted: skipping forfeits that slice.
 */
export async function planInKind(
  client: Client,
  { vault, usdc, me, shares }: { vault: Address; usdc: Address; me: Address; shares: bigint },
): Promise<InKindPlan> {
  const count = await readContract(client, { address: vault, abi: vaultAbi, functionName: "assetCount" });
  const tokens = await Promise.all(
    Array.from({ length: Number(count) }, async (_, i) =>
      (await readContract(client, { address: vault, abi: vaultAbi, functionName: "assetConfig", args: [BigInt(i)] })).token),
  );
  const supply = (await readContract(client, { address: vault, abi: vaultAbi, functionName: "totalSupply" })) + VIRTUAL_SHARES;
  const legs = await Promise.all([...tokens, usdc].map(async (token, i): Promise<Leg> => ({
    token,
    amount: ((await readContract(client, { address: token, abi: erc20Abi, functionName: "balanceOf", args: [vault] })) * shares) / supply,
    bit: i === tokens.length ? SKIP_USDC : 1n << BigInt(i),
  })));

  // redeemInKind returns nothing, so any call that does not revert passes.
  const exits = (mask: bigint) =>
    passes(client, me, vault, encodeFunctionData({ abi: vaultAbi, functionName: "redeemInKind", args: [shares, me, me, mask] }));
  const owed = legs.filter((l) => l.amount > 0n);
  if (await exits(0n)) return { mask: 0n, skipped: [], kept: owed };

  const ok = await Promise.all(owed.map((l) =>
    passes(client, vault, l.token, encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [me, l.amount] }))));
  const skipped = owed.filter((_, i) => !ok[i]);
  const kept = owed.filter((_, i) => ok[i]);
  if (skipped.length > 0 && kept.length === 0) {
    throw new Error("Every token in this index is refusing transfers to you. Nothing was sent; your share is untouched.");
  }
  const mask = skipped.reduce((m, l) => m | l.bit, 0n);
  if (mask === 0n || !(await exits(mask))) {
    throw new Error("This exit would fail, and not because of one frozen token. Nothing was sent.");
  }
  return { mask, skipped, kept };
}
