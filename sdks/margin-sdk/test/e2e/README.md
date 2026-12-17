# margin-sdk end-to-end tests

End-to-end validation that the SDK can drive **every flow the v4-periphery margin contract tests
exercise**, against the **live mainnet deployment** (router, adapters, Morpho Blue, Aave v3,
Aave v4, SparkLend, the official Universal Router 2.3.0, and the real ETH/USDC 0.05% v4 pool) on an anvil fork. The sender is a
synthetic, keyless address (`0xB65447031885247D4ae9E175a4125370003A4026`) impersonated by anvil, so live wallet state never
leaks into the fixed subaccounts the flows assume are fresh.

```bash
bun run test:e2e                       # all flows on one fork
bun test/e2e/01-long-lifecycle.ts      # or any single flow
MARGIN_DEMO_RPC=<url> bun run test:e2e # custom fork RPC (defaults to publicnode)
```

Requires [foundry](https://getfoundry.sh) (`anvil` on the PATH). The flows are typechecked by
`bun run typecheck` (and so by `bun run test`) even when no fork runs. Each flow boots (or shares) a
fork pinned ~32 blocks below head, funds the sender with `deal`-style storage writes, and runs
every transaction through `simulateContract` → `writeContract` with receipt-status checks — a
revert anywhere fails the run.

| Flow | Mirrors (v4-periphery test)                                                                          | What it proves                                                                                                                                                                                                                                                                                                                                           |
| ---- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `01` | `MarginRouterIntegration.t.sol`, `MarginRouterE2E.fork.t.sol`                                        | Full long lifecycle on Morpho: offchain `accountOf` prediction, Permit2 setup, quoter-sized 2x open, event decoding, SDK-vs-onchain health math, top-up, leverage-only increase, partial delever, full close with residual returned.                                                                                                                     |
| `02` | `MarginRouterNative.t.sol`                                                                           | Native-ETH equity: open and top up with raw `msg.value` (no approvals), close returns WETH.                                                                                                                                                                                                                                                              |
| `03` | `AaveLendingAdapter.fork.t.sol`, `AaveV4LendingAdapter.fork.t.sol`, `MarginRouterShortInverse.t.sol` | Short ETH (collateral USDC / debt WETH, reversed decimals) with identical SDK code on Aave v3 **and** Aave v4 — only the adapter address changes; the 78% USDC liquidation threshold reads back on both.                                                                                                                                                 |
| `04` | `MarginRouterCrossVenueHedge.fork.t.sol`                                                             | Delta-neutral long (Morpho) + short (Aave v3) under one owner on isolated sub-accounts; net ETH delta within live-pool swap impact; closing one leg leaves the other untouched.                                                                                                                                                                          |
| `05` | `MarginRouterExecute.t.sol`, `MarginRouterExecute.fork.t.sol`                                        | The `execute` entry point: a raw `MarginPlanner` plan reproducing the curated open action-for-action, a repay-from-wallet plan no curated entry can express, and the owner-only `MarginAccount.execute` escape hatch acting on Morpho directly.                                                                                                          |
| `06` | `MarginRouterExecuteNative.t.sol` (`test_execute_exitToNative_withdrawUnwrapSweep`)                  | Collateral withdrawal with debt untouched — the flow with no curated entry point: `withdrawCollateralPlan`, a native exit (withdraw → `unwrap` → `sweep`, router netted to zero), and the account-direct owner escape hatch. Pins that `maxLtvAfter` really binds onchain and that the unsafe variants (zero bound, `MSG_SENDER` recipient) never build. |
| `07` | `SparkLendAdapter.fork.t.sol`                                                                        | Long ETH on SparkLend through its own `sparkLend` adapter (the Aave v3 adapter code bound to Spark's provider): `discoverSparkLendMarkets` finds WETH/USDC and never offers the borrow-only USDC as collateral, a quoter-sized 2x open reads back Spark's 86% WETH threshold, and a full close returns the equity.                                       |

Anvil-fork notes baked into the harness (`lib/env.ts`, `lib/helpers.ts`):

- the fork is pinned below head because load-balanced public RPCs serve inconsistent tip state;
- sends carry padded gas — anvil's fork-mode `eth_estimateGas` runs a hair low on lazily-loaded
  cold slots;
- Aave reads are aToken-rebasing (± wei) and Morpho debt accrues per block, so cross-block
  assertions use tolerances where the venue's accounting demands it.
