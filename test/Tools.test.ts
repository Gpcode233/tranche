import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createClient, custom } from "viem";
import { planInKind, SKIP_USDC } from "../lib/inkind.js";
import { deployFactory } from "../scripts/deploy-factory.js";
import { deploy, networkHelpers, USD, viem } from "./fixture.js";

async function entered() {
  const c = await networkHelpers.loadFixture(deploy);
  const me = c.amaka.account.address;
  await c.vault.write.deposit([USD(1_000), me], { account: c.amaka.account });
  const shares = await c.vault.read.balanceOf([me]);
  const client = await viem.getPublicClient();
  const args = { vault: c.vault.address, usdc: c.usdc.address, me, shares };
  return { ...c, me, shares, client, args, plan: () => planInKind(client, args) };
}

describe("in-kind planner", () => {
  it("skips nothing normally, even with dead prices", async () => {
    const c = await entered();
    await c.nvda.feed.write.set([0n, 0n]);
    const p = await c.plan();
    assert.equal(p.mask, 0n);
    assert.equal(p.skipped.length, 0);
  });

  it("finds exactly the frozen token, and the plan executes", async () => {
    const c = await entered();
    await c.aapl.token.write.setBlocked([c.vault.address, true]);
    const p = await c.plan();
    assert.equal(p.mask, 2n);
    assert.deepEqual(p.skipped.map((l) => l.token.toLowerCase()), [c.aapl.token.address.toLowerCase()]);
    await c.vault.write.redeemInKind([c.shares, c.me, c.me, p.mask], { account: c.amaka.account });
    assert.ok((await c.nvda.token.read.balanceOf([c.me])) > 0n);
    assert.equal(await c.aapl.token.read.balanceOf([c.me]), 0n);
  });

  it("skips a frozen USDC leg with its own bit", async () => {
    const c = await entered();
    await c.usdc.write.mint([c.vault.address, USD(10)]);
    await c.usdc.write.setBlocked([c.vault.address, true]);
    assert.equal((await c.plan()).mask, SKIP_USDC);
  });

  it("refuses when every token is frozen", async () => {
    const c = await entered();
    for (const s of c.stocks) await s.token.write.setBlocked([c.vault.address, true]);
    await assert.rejects(c.plan(), /untouched/);
  });

  it("refuses when the exit fails for another reason", async () => {
    const c = await entered();
    await assert.rejects(planInKind(c.client, { ...c.args, shares: c.shares + 1n }), /not because/);
  });

  it("never treats a network error as a frozen token", async () => {
    const c = await entered();
    const flaky = createClient({
      transport: custom({
        request: async (a) => {
          if (a.method === "eth_call" && a.params[0].from) throw Object.assign(new Error("internal error"), { code: -32603 });
          return c.client.request(a as never);
        },
      }, { retryCount: 0 }),
    });
    await assert.rejects(planInKind(flaky, c.args), /internal error/);
  });
});

describe("deploy script", () => {
  it("resumes after a failed listing, offers ownership, and is idempotent", async () => {
    const c = await networkHelpers.loadFixture(deploy);
    const dir = mkdtempSync(join(tmpdir(), "tranche-"));
    try {
      const listings = c.stocks.map((s) => ({
        ticker: s.symbol, token: s.token.address, feed: s.feed.address, pool: s.pool.address, router: c.router.address,
      }));
      // Any contract stands in for the multisig.
      const base = { usdc: c.usdc.address, sequencer: c.sequencer.address, owner: c.vault.address, record: join(dir, "d", "x.json"), log: () => {} };
      await assert.rejects(deployFactory(viem, { ...base, listings: [listings[0], { ...listings[1], pool: listings[2].pool }] }));
      assert.ok(existsSync(base.record));
      const address = await deployFactory(viem, { ...base, listings });
      const f = await viem.getContractAt("TrancheFactory", address);
      for (const l of listings) assert.equal((await f.read.listings([l.token]))[4], true);
      assert.equal((await f.read.pendingOwner()).toLowerCase(), c.vault.address.toLowerCase());
      const client = await viem.getPublicClient();
      const block = await client.getBlockNumber({ cacheTime: 0 });
      assert.equal(await deployFactory(viem, { ...base, listings }), address);
      assert.equal(await client.getBlockNumber({ cacheTime: 0 }), block);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("refuses an owner with no code before deploying", async () => {
    const c = await networkHelpers.loadFixture(deploy);
    const record = join(tmpdir(), "tranche-none.json");
    await assert.rejects(
      deployFactory(viem, { usdc: c.usdc.address, sequencer: c.sequencer.address, listings: [], owner: c.bola.account.address, record }),
      /no code/,
    );
    assert.equal(existsSync(record), false);
  });
});
