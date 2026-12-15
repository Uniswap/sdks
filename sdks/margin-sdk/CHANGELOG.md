# @uniswap/margin-sdk

## 0.1.0

### Minor Changes

- 2799587: Initial release of the margin trading SDK for the Uniswap v4 margin periphery: a MarginRouter that opens leveraged spot positions from a Universal Router swap plus a borrow against Morpho Blue, Aave v3, SparkLend, Aave v4 or Compound v3.

  - Deployments: the 2026-12-01 suite at one address table on Ethereum mainnet, Base, Arbitrum One and Robinhood Chain (`getMarginAddresses`, `SupportedChainId`), listing each lending adapter only where its venue is deployed. ABI bindings are forge-generated from v4-periphery `main` and CI-checked against the pin.
  - Entry points: calldata encoders and typed viem/wagmi write descriptors for `increasePosition`, `decreasePosition` (partial and full close), `addCollateral`, `execute`, `multicall` and the forwarded Permit2 `permit`, with offchain validation that mirrors the router's reverts. `buildIncreasePosition` and `buildDecreasePosition` derive the swap route from the position params.
  - Routes: `buildV4ExactOutRoute` and `buildV4NativePoolExactOutRoute` (native ETH pools for WETH markets), plus `RESOLVE` support (`resolveAmountOut`, `prependResolve`) for Universal Router 2.3.0+.
  - Sizing: decimal-aware leverage, LTV and health math. `maxLtvAfter` is required on every increase (`NO_LTV_BOUND` opts out). `sizeIncrease` returns it for the worst in-budget fill, `sizeIncreaseForLeverageCap` makes the target leverage a ceiling, `sizeDecrease` and `sizeFullClose` size closes, and swap caps round up under a slippage ceiling (1_000 bps by default). Interest accrual for full closes is measured from the position itself with per-chain block times.
  - Plans: `MarginPlanner` builds `execute` plans over the v4 routing and margin action set, refuses to finalize a plan that leaves funds on the router, and returns the plan bound to its router and native value for `executeCall`. `withdrawCollateralPlan` covers swap-free collateral withdrawal, and account-direct encoders cover the owner escape hatch (`withdrawCollateral`, `supplyCollateral`, `borrow`, `repay`, `sweep`).
  - Accounts and reads: offchain MarginAccount derivation (`predictMarginAccountAddress`, `getMarginAccountAddress`) and venue-agnostic typed read descriptors, including the PoolManager's inventory of each swap input (`poolManagerBalanceCall`).
  - Markets: discovery across every venue (`discoverAllMarkets`, which fails per venue and reports truncation) and selection (`selectMarket`, `quoteMarket`) that ranks markets by expected cost of carry and liquidation loss, gates them on lending liquidity, caps and PoolManager inventory, and exposes the venue rate curves behind it.

  Published as 0.1.0: the margin contracts are merged to v4-periphery `main` (Uniswap/v4-periphery#563), and routed swaps run through the official, audited Universal Router 2.3.0 (`0x00000000658BB5363E5Fba7cA0b86AF6557B50cB` on every supported chain).
