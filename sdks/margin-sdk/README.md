# @uniswap/margin-sdk

A framework-agnostic TypeScript SDK for the **Uniswap v4 margin trading periphery**: open, manage,
and close leveraged spot positions built from a **Universal Router** swap (sourcing v2/v3/v4
liquidity) composed with a borrow/supply against an external lending venue — **Morpho Blue,
Aave v3, SparkLend, Aave v4, or Compound v3** — all behind one `MarginRouter`.

The SDK covers:

- **Calldata + write descriptors** for every router entry point (`increasePosition`,
  `decreasePosition`, `addCollateral`, `execute`, `multicall`, forwarded Permit2 `permit`),
  validated against the deployed contracts byte-for-byte.
- **Offchain account derivation** — `predictMarginAccountAddress` mirrors `router.accountOf`
  (Solady clone-with-immutable-args CREATE2) with no RPC round-trip.
- **Leverage & health math** — decimal-aware position sizing (`sizeIncrease` / `sizeDecrease`,
  plus `sizeIncreaseForLeverageCap` when the target leverage must be a ceiling), leverage↔LTV
  conversions, health factors, slippage helpers.
- **Universal Router route builders** — the position swap is a caller-built UR command plan
  supplied per call; `buildV4ExactOutRoute` covers the canonical single-pool v4 case, including
  native ETH pools for WETH markets.
- **A plan builder** (`MarginPlanner`) for the advanced `execute` entry point: compose v4 routing
  actions, `ROUTE_SWAP` Universal Router legs, and margin account actions into one atomic
  flash-accounted plan.
- **Read descriptors** that drop into wagmi `useReadContract(s)` / viem `readContract`, identical
  across all lending venues.

Built on [viem](https://viem.sh); no other runtime dependencies.

## How a position works

A margin position is leveraged spot exposure assembled in a single transaction inside one
`PoolManager` unlock: borrow the **debt** token, swap it into the **collateral** token
(exact-output, routed through the Universal Router you supply per call — so liquidity can come
from v2, v3, and v4), and supply the collateral (your equity plus the bought amount) to the
lending market. The position is **long the collateral and short the debt** — direction is set entirely by
the `(collateral, debt)` pairing, there is no separate flag:

| Goal               | Market                             | Resulting position  |
| ------------------ | ---------------------------------- | ------------------- |
| Long WETH vs USDC  | `{ collateral: WETH, debt: USDC }` | hold WETH, owe USDC |
| Short WETH vs USDC | `{ collateral: USDC, debt: WETH }` | hold USDC, owe WETH |

Each position lives in a per-user **`MarginAccount`** — a soulbound clone addressed by
`(owner, subId)` — which is itself the borrower/supplier on the lending venue. One owner can hold
many independent positions under distinct `subId`s (e.g. a delta-neutral long + short pair).

## Install

```bash
npm install @uniswap/margin-sdk viem
```

## Quickstart: open a 2x long

```ts
import { createPublicClient, createWalletClient, custom, erc20Abi, http, parseUnits } from 'viem'
import { mainnet } from 'viem/chains'
import {
  buildIncreasePosition,
  discoverMorphoMarkets,
  getMarginAddresses,
  parseLeverageX18,
  permit2ApproveCall,
  sizeIncrease,
  toPoolKey,
} from '@uniswap/margin-sdk'

const addresses = getMarginAddresses(mainnet.id)!
const publicClient = createPublicClient({ chain: mainnet, transport: http() })
const walletClient = createWalletClient({ chain: mainnet, transport: custom(window.ethereum) })
// The wallet signs every transaction and owns the MarginAccount.
const [owner] = await walletClient.requestAddresses()
// A per-call parameter: a Universal Router the margin router supports (see Deployments).
const universalRouter = '0x00000000658BB5363E5Fba7cA0b86AF6557B50cB'

const WETH = addresses.weth9
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'

// 1. Pick a market. Morpho names a market by (oracle, irm, lltv) in `market.data`, so take it from
//    discovery rather than hand-assembling it.
const adapter = addresses.lendingAdapters.morphoBlue![0]
const { markets } = await discoverMorphoMarkets(mainnet.id, adapter, { collateralToken: WETH, debtToken: USDC })
const { market } = markets[0] // long WETH, short USDC

// 2. Size the swap from equity + target leverage. The price MUST come from a real quote
//    (debt-wei per one whole collateral token), not spot. maxDebtIn is the binding slippage cap,
//    and maxLtvAfter is the onchain LTV ceiling for the worst in-budget fill.
const equity = parseUnits('1', 18) // 1 WETH
const { collateralToBuy, maxDebtIn, maxLtvAfter } = sizeIncrease({
  equity,
  leverageX18: parseLeverageX18(2),
  priceDebtPerCollateralToken: parseUnits('3000', 6), // 3000 USDC/WETH quote
  collateralDecimals: 18,
  slippageBps: 50,
})

// 3. One-time Permit2 setup for the equity token, signed by the owner:
//    ERC20.approve(permit2) then Permit2.approve(token, router).
await walletClient.writeContract({
  account: owner,
  address: WETH,
  abi: erc20Abi,
  functionName: 'approve',
  args: [addresses.permit2, 2n ** 256n - 1n],
})
await walletClient.writeContract({
  account: owner,
  ...permit2ApproveCall({ permit2: addresses.permit2, token: WETH, spender: addresses.marginRouter, amount: equity }),
})

// 4. Build the call. buildIncreasePosition derives the Universal Router route from the same
//    params (buy exactly collateralToBuy, spend at most maxDebtIn, deliver to the owner's
//    MarginAccount), so the route and the position cannot disagree. For multi-hop or
//    cross-version routes, build them with the universal-router-sdk and use increasePositionCall.
const call = buildIncreasePosition({
  chainId: mainnet.id,
  owner,
  poolKey: toPoolKey({ currencyA: WETH, currencyB: USDC, fee: 500, tickSpacing: 10 }),
  params: {
    adapter,
    market,
    equity,
    collateralToBuy,
    maxDebtIn,
    maxLtvAfter,
    universalRouter,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 900),
  },
})

// 5. Simulate (surfaces decoded reverts), then send.
const { request } = await publicClient.simulateContract({ ...call, account: owner })
await walletClient.writeContract(request)
```

**Capping leverage**: `sizeIncrease` sizes the buy for the quote, so a fill that uses the slippage
budget lands above the target (2x at 1% slippage realizes 2.02x); its `maxLtvAfter` bounds that
worst fill, padded by `oracleToleranceBps` (default 100, relative) for the oracle/pool gap. `sizeIncreaseForLeverageCap`
sizes for the worst fill instead, `equity * (L - 1) / (1 + L * slippage)`, and returns the matching
`maxLtvAfter` (`impliedLtv(L)`): a fill that spends the whole `maxDebtIn` lands exactly at the
target, a better fill lands below it (`leverageAtQuoteX18` at a perfect fill), and anything that
would exceed it reverts. `maxLtvAfter` is required on every increase, so pass the sizer's value
through `increasePositionCall` and the ceiling is enforced onchain; `NO_LTV_BOUND` skips the check
deliberately, leaving only the venue's borrow limit and the `maxDebtIn` cap. The router checks it at the venue oracle while the swap fills at the pool, so pad
the bound by the expected oracle/pool basis if an in-budget fill must never be rejected.

**Topping up**: the router checks `maxLtvAfter` against the account's whole position, not the new
tranche. Always pass the live read as `existing` for a top-up (both sizers accept it), or the LTV
bound is sized for the new tranche alone. That cuts both ways: an account already above the
tranche's LTV reverts `PositionUnhealthy`, and a healthy account gets a bound far looser than the
combined position needs (a 2x tranche on a lightly levered account gets a fresh bound of about
0.51 where the combined worst fill is about 0.17), so the oracle-price check barely constrains the
top-up.
`maxDebtIn` still caps the swap either way:

```ts
const position = await getPosition(publicClient, { adapter, account: marginAccount, market })
const sized = sizeIncrease({ ...sizing, existing: position })
```

```ts
const { collateralToBuy, maxDebtIn, maxLtvAfter } = sizeIncreaseForLeverageCap({
  equity,
  leverageX18: parseLeverageX18(2),
  priceDebtPerCollateralToken: parseUnits('3000', 6),
  collateralDecimals: 18,
  slippageBps: 50,
})
```

**Native pools**: a v4 pool with ETH on one side (`currency0 == address(0)`) can serve a WETH
market. Pass `weth9: addresses.weth9` to `buildV4ExactOutRoute` (or call
`buildV4NativePoolExactOutRoute`) and the plan wraps and unwraps inside the Universal Router.
Selling WETH pulls the cap with `PERMIT2_TRANSFER_FROM`, unwraps it, settles the swap from the
Universal Router's own ETH and wraps the change back to the margin router with
`WRAP_ETH(MSG_SENDER, CONTRACT_BALANCE)`; buying WETH takes the ETH into the Universal Router and
wraps exactly `amountOut` to the account. Every route should return unspent input to the margin
router in the input currency. The router sweeps change a route pays to the active account back
before settling (the universal-router-sdk default pays change to the trade recipient, which is the
account), so a curated call still borrows or withdraws only the actual cost; but in an `execute`
plan that runs `routeSwap` before `setAccount` there is no active account, nothing is swept back,
and the router books the whole cap as spent.

**PoolManager inventory caps every swap**: the router flash-takes each swap's input from the
v4 PoolManager and funds the route with at most the PoolManager's balance of that token, whichever
pools the route trades through. An open sells the debt token and a close sells the collateral, so
the close is usually the binding side: v4 holds most ETH liquidity as native ETH, and its WETH
balance can be small (tens of WETH on some chains), so a large WETH-collateral position may open
but not close through `decreasePosition` in one call. Read both tokens with
`poolManagerBalanceCall` before offering a market, pass them to `selectMarket` (below), and keep
the projected close input under the collateral balance. A position caught by it delevers in
smaller steps or repays from the wallet with an `execute` plan. The native-pool route that sells
WETH pulls its whole cap up front, so pass `poolManagerInputBalance` (to the route builder or the
flows) and it pulls no more than the router can fund.

**Native ETH equity**: pass `nativeEquity` instead (the router wraps it to WETH; the market
collateral must be WETH, and `params.equity` must be `0n`):

```ts
increasePositionCall({
  marginRouter: addresses.marginRouter,
  params: { ...params, equity: 0n },
  nativeEquity: parseUnits('1', 18),
})
```

### Routes from the universal-router-sdk

`buildIncreasePosition` / `buildDecreasePosition` route through one v4 pool. For a pair whose depth
sits on v3 or v2, or a split or multi-hop route, build the trade with the universal-router-sdk (or
take one from the routing API) and pass its commands to `increasePositionCall` /
`decreasePositionCall`:

```ts
import { SwapRouter } from '@uniswap/universal-router-sdk'
import { decodeFunctionData, parseAbi } from 'viem'

// `trade`: an EXACT_OUTPUT RouterTrade that buys exactly collateralToBuy (or the debt to repay)
// in ERC-20s (WETH, never native ETH), with its maximum input at or below maxDebtIn.
const { calldata } = SwapRouter.swapCallParameters(trade, {
  slippageTolerance,
  recipient: marginAccount, // the literal MarginAccount, never the default sender sentinel
})
const { args } = decodeFunctionData({
  abi: parseAbi([
    'function execute(bytes commands, bytes[] inputs)',
    'function execute(bytes commands, bytes[] inputs, uint256 deadline)',
  ]),
  data: calldata as `0x${string}`,
})
const [routeCommands, routeInputs] = args
// then: increasePositionCall({ marginRouter, params: { ...params, routeCommands, routeInputs: [...routeInputs] } })
```

What the route must satisfy, and how to get it from the universal-router-sdk:

- **Deliver to the account.** Set `recipient` to the MarginAccount. The default `SENDER_AS_RECIPIENT`
  resolves to the margin router (the Universal Router's caller), so the output never reaches the
  account and the call reverts `IncompleteFill`.
- **Pay from the margin router through Permit2.** That is the SDK's default `payerIsUser` path, since
  inside the route the "user" is the margin router, which grants the Universal Router a Permit2
  allowance of the cap. Pass no `inputTokenPermit`, and keep `useRouterBalance` and
  `routerBalanceInput` off.
- **Stay within the cap.** `trade.maximumAmountIn(slippageTolerance)` must not exceed `maxDebtIn` /
  `maxCollateralIn` (nor the PoolManager's balance of the input); a pull above the allowance reverts.
- **No fees, no native legs.** A `fee` or `flatFee` takes part of the output, which under-fills the
  exact output. Use ERC-20 currencies on both sides: a native leg makes the SDK wrap or unwrap and pay
  change to the recipient. For a native ETH pool on a WETH market use `buildV4NativePoolExactOutRoute`.
- The Universal Router `deadline` is not used: the margin router runs the route with
  `executeNested` at the current block. The position call's own `deadline` is the binding one.

## Read a position

```ts
import { getMarginAccountAddress, getPosition, healthFactor } from '@uniswap/margin-sdk'

// No RPC needed for the account address — it's a pure function of (owner, subId, deployment).
// This is the position's MarginAccount, never a signer: transactions are always sent by `owner`.
const marginAccount = getMarginAccountAddress(mainnet.id, owner, 0n)

const position = await getPosition(publicClient, { adapter, account: marginAccount, market })
// { collateralAmount, debtAmount, maxLtv, currentLtv, healthFactorWad } — interest-accrued,
// WAD ratios (1e18 == 100%).
```

Every read also has a pure `*Call` descriptor (e.g. `describePositionCall`, `positionOfCall`,
`isSupportedMarketCall`) for wagmi `useReadContracts` / viem `multicall`.

## Close or delever

```ts
import {
  FULL_CLOSE,
  buildV4ExactOutRoute,
  closePositionCall,
  decreasePositionCall,
  measureBorrowRatePerSecond,
  sizeDecrease,
  sizeFullClose,
} from '@uniswap/margin-sdk'

// Full close: repay all debt, withdraw all collateral, return the residual (realized PnL).
// The close route must buy AT LEAST the live debt, and debt keeps accruing between the quote and
// inclusion. Size the over-buy from the position's own realized accrual rather than a flat
// haircut: measure the per-second growth from two positionOf reads, project it over the expected
// inclusion horizon, and keep swap slippage as a separate cap. Over-bought debt is returned to
// the caller after the unlock, so a tight buffer means less swapped and less returned.
// Caveat: the measurement window must not contain a mutation of the position (see the docstring).
// Block times differ about 60x between mainnet and the L2s, so both calls take the chain: the
// default window is ~13 minutes of blocks (64 on mainnet, thousands on an L2, which needs an RPC
// that serves historical state), and the horizon converts to seconds at the chain's block time.
const { ratePerSecondWad } = await measureBorrowRatePerSecond(publicClient, {
  adapter,
  account: marginAccount,
  market,
  chainId,
})
const { debtToBuy, maxCollateralIn } = sizeFullClose({
  debtAmount: position.debtAmount,
  ratePerSecondWad,
  horizonBlocks: 10n, // expected blocks until inclusion
  blockTime: { chainId }, // or { msPerBlock } for a chain not in BLOCK_TIME_MS
  priceCollateralPerDebtToken: parseUnits('0.000333333333333333', 18), // WETH per USDC quote
  debtDecimals: 6,
  slippageBps: 100,
})
const closeRoute = buildV4ExactOutRoute({
  poolKey,
  input: WETH, // the collateral sold
  output: USDC, // the debt bought back
  amountOut: debtToBuy,
  amountInMaximum: maxCollateralIn,
  recipient: marginAccount,
})
const close = closePositionCall({
  marginRouter: addresses.marginRouter,
  params: {
    adapter,
    market,
    maxCollateralIn,
    universalRouter,
    routeCommands: closeRoute.commands,
    routeInputs: closeRoute.inputs,
    deadline,
  },
})

// Partial delever: repay a fixed amount and bound the resulting LTV (mandatory). The route buys
// exactly debtToRepay.
const delever = decreasePositionCall({
  marginRouter: addresses.marginRouter,
  params: {
    adapter,
    market,
    debtToRepay: parseUnits('1000', 6),
    maxCollateralIn,
    universalRouter,
    routeCommands: deleverRoute.commands, // buildV4ExactOutRoute({ ..., amountOut: debtToRepay })
    routeInputs: deleverRoute.inputs,
    maxLtvAfter: parseUnits('0.7', 18), // keep LTV ≤ 70%, must sit strictly below 100%
    deadline,
  },
})
```

There is no onchain adapter allowlist: the caller chooses the adapter on every path, so vet it
before signing. A hostile adapter reaches only the caller's own account.

## Withdraw collateral (without touching debt)

`decreasePosition` withdraws collateral as part of repaying debt. To pull collateral out while
leaving debt untouched — de-risking, or taking excess equity off the table — there is no curated
entry point (the router's only write entry points are `increasePosition`, `decreasePosition`,
`addCollateral`, and `execute`), so this composes the `IMarginAccount.withdrawCollateral` primitive
into a minimal `execute` plan:

```ts
import { executeCall, getPosition, withdrawCollateralPlan } from '@uniswap/margin-sdk'

const position = await getPosition(publicClient, { adapter, account: marginAccount, market })

const plan = withdrawCollateralPlan({
  marginRouter: addresses.marginRouter,
  adapter,
  market,
  amount: position.collateralAmount / 4n, // explicit — read live, never a sentinel
  to: owner, // must be the account's owner or the router
  maxLtvAfter: (position.maxLtv * 80n) / 100n, // mandatory: keep 20% headroom
})

const call = executeCall({ ...plan, deadline })
```

Four things the helper enforces that a hand-rolled plan does not:

- **The recipient must be a literal address** — the account's owner or the MarginRouter. Unlike the
  router-level `TAKE`/`SWEEP` opcodes, the `ACCOUNT_*` actions are **not** run through
  `_mapRecipient`, so the `MSG_SENDER`/`ADDRESS_THIS` sentinels arrive at the account as the literal
  addresses `0x…01`/`0x…02` and revert `ReceiverNotAllowed`.
- **The amount must be explicit.** `OPEN_DELTA` is not a full-balance sentinel on this action: it
  resolves to the router's open delta owed to the pool, which is the correct amount inside a
  swap-bearing delever but **zero** in a swap-free withdrawal — silently withdrawing nothing.
- **`maxLtvAfter` is mandatory and must sit in `(0, 1e18)`.** Withdrawing raises LTV and
  `ASSERT_HEALTH` skips a zero bound, so an unbounded withdrawal can walk a position to the
  liquidation edge in one transaction; a bound at or above 100% can never bind.
- **Nothing is left on the router.** The plan ends with a `SWEEP` of the collateral to the caller,
  a no-op when the owner received it directly.

To exit a WETH-collateral position as native ETH, build the plan with `MarginPlanner`: withdraw
`to: addresses.marginRouter`, `unwrap(CONTRACT_BALANCE)`, then `sweep(zeroAddress, MSG_SENDER)`.

**Owner escape hatch.** The account's primitives are callable by `{manager, owner}`, so the owner can
withdraw directly without the router if it is ever deprecated, paused, or compromised:

```ts
import { accountWithdrawCollateralCall, getMarginAccountAddress } from '@uniswap/margin-sdk'

const call = accountWithdrawCollateralCall({
  account: getMarginAccountAddress(mainnet.id, owner, 0n),
  params: { adapter, market, amount, to: owner },
})
```

This path carries **no** health assertion — the lending venue's own borrow-limit check is the only
backstop, so an unsafe withdrawal reverts inside the venue rather than with `PositionUnhealthy`.
Prefer the router path for normal operation.

The sibling primitives are encoded the same way, for recovering a position when the router is
unavailable: `accountSupplyCollateralCall`, `accountRepayCall` (pass `FULL_CLOSE` for a share-based
full repay that leaves no interest dust), `accountBorrowCall`, and `accountSweepCall` (pass the zero
address as the currency to sweep native ETH). All of them supply from or deliver to the account
itself, so they never pull from the owner's wallet, and `borrow` bypasses any health
assertion, so use `increasePositionCall` instead unless the router is unavailable.

## Going short & venue selection

A short is the same call with the market pairing reversed and the venue chosen per call by
adapter — nothing else changes:

```ts
const shortMarket = { collateral: USDC, debt: WETH }
const shortRoute = buildV4ExactOutRoute({
  poolKey, // same USDC/WETH pool — direction comes from input/output
  input: WETH, // the debt sold on a short open
  output: USDC, // the collateral bought
  amountOut: collateralToBuy,
  amountInMaximum: maxDebtIn,
  recipient: shortAccount, // getMarginAccountAddress(chainId, owner, 1n)
})
const params = {
  adapter: addresses.lendingAdapters.aaveV3![0], // or sparkLend, aaveV4, compoundV3
  market: shortMarket,
  equity: parseUnits('3000', 6), // ⚠️ USDC decimals now
  collateralToBuy, // 6-decimal USDC
  maxDebtIn, // 18-decimal WETH
  universalRouter,
  routeCommands: shortRoute.commands,
  routeInputs: shortRoute.inputs,
  maxLtvAfter, // from sizeIncrease, sized with collateralDecimals: 6
  subId: 1n, // isolate from the long under subId 0
  deadline,
}
```

Mind the decimals: for a short, `equity`/`collateralToBuy` are in the collateral token's decimals
(USDC: 6) and `maxDebtIn` in the debt token's (WETH: 18) — `sizeIncrease` handles this when given
the correct `collateralDecimals` and a correctly-scaled price. **Keep one Aave position per
`subId`**: Aave (v3 and each v4 Spoke) tracks health account-wide, so co-locating two Aave markets
under one sub-account blends their reads and can break a later decrease/close. Morpho markets are
isolated and unaffected.

### Choosing a market

When a pair has several eligible markets, `selectMarket` prices each one at the user's size and
leverage and ranks them by **expected cost of carry** on the debt: the post-trade venue rate (the
borrow moves utilization, and the whole position pays the new rate), net of any yield the collateral
earns, plus the expected liquidation loss over the user's horizon (a first-passage probability from
the pair's volatility, times the venue's liquidation penalty). At low leverage this is a rate
ranking; at high leverage liquidation risk dominates. Set `volatilityWad: 0n` to rank on effective
rate alone.

```ts
import {
  WAD,
  morphoLiquidationIncentiveFactor,
  parseLeverageX18,
  perSecondToApr,
  selectMarket,
} from '@uniswap/margin-sdk'

const selection = selectMarket(
  [
    {
      id: 'morpho-weth-usdc-86',
      venue: 'MORPHO',
      adapter: addresses.lendingAdapters.morphoBlue![0],
      market,
      eligible: true, // passed your own eligibility gates (venue, oracle, adapter vetting)
      riskRank: 2, // tiebreak inside the cost band: lower is safer
      liquidationLtv: parseUnits('0.86', 18), // adapter.maxLtvWad
      borrowLtvCap: parseUnits('0.86', 18), // Morpho borrows up to LLTV; Aave/Comet cap lower
      liquidationPenalty: morphoLiquidationIncentiveFactor(parseUnits('0.86', 18)) - WAD,
      oraclePriceDebtPerCollateralToken: parseUnits('3000', 6), // the venue oracle
      totalSupply: parseUnits('20000000', 6),
      totalBorrow: parseUnits('17000000', 6),
      rateModel: { kind: 'morphoAdaptiveCurve', rateAtTargetApr: perSecondToApr(rateAtTarget) },
    },
    // ...the Aave v3 / v4 / Compound candidates for the same pair
  ],
  {
    equity: parseUnits('1', 18),
    leverageX18: parseLeverageX18(3),
    collateralDecimals: 18,
    quotePriceDebtPerCollateralToken: parseUnits('3015', 6), // maxDebtIn / collateralToBuy
    horizonSeconds: 30n * 24n * 60n * 60n,
    volatilityWad: parseUnits('0.8', 18), // annualized vol of the collateral/debt ratio
  }
)

selection.recommended // cheapest expected cost; a lower riskRank within 25 bps wins the tie
selection.frontier // the cheapest-to-safest alternatives worth showing
selection.quotes[0].collateralDropToLiquidation // the buffer to display, e.g. 0.22e18
selection.quotes[0].maxLtvAfter // pass as params.maxLtvAfter to enforce that buffer onchain
```

Set `poolManagerDebtBalance` and `poolManagerCollateralBalance` on each candidate (from
`poolManagerBalanceCall`) to gate on the PoolManager's inventory of the open and close swap inputs
(`POOL_MANAGER_INVENTORY_OPEN` / `POOL_MANAGER_INVENTORY_CLOSE`). Every quote carries its feasibility
`reasons` (borrow cap, liquidity, PoolManager inventory, utilization ceiling, cap headroom,
health-factor floor) and, once ranked, why it lost (`DOMINATED`, `HIGHER_EXPECTED_COST`,
`LOST_RISK_TIEBREAK`), so a market selector can explain the default and still let the user override
it. Rate curves (`borrowRateApr`) and the liquidation model (`liquidationProbability`) are exported
on their own for custom scoring.

## Advanced: `execute` plans

`execute(unlockData, deadline)` runs an arbitrary plan of v4 routing + margin actions atomically —
flows the curated entry points cannot express (adjust margin and leverage together, migrate
between sub-accounts, repay from the wallet). `MarginPlanner` builds and validates the plan:

```ts
import { MarginPlanner, OPEN_DELTA, MSG_SENDER, executeCall } from '@uniswap/margin-sdk'

// Repay 500 USDC of debt straight from the caller's wallet (no swap, no withdraw):
const plan = new MarginPlanner({ marginRouter: addresses.marginRouter })
  .setAccount(0n) // bind the caller's sub-account 0 (always caller-derived)
  .pullToAccount(USDC, parseUnits('500', 6), true) // pull via Permit2
  .repay(adapter, market, parseUnits('500', 6))
  .assertHealth(adapter, market, parseUnits('0.8', 18)) // opt-in health guard
  .finalize()

// spread the finalized plan: it carries the router and native value the checks below assumed
const call = executeCall({ ...plan, deadline })
```

`execute` performs **no entry validation** — the plan carries exactly the guardrails it encodes.
Encode swap bounds, `assertAccountBalance` after exact-output routes, `assertHealth` per touched
account, and terminate with `sweep` for every currency the plan may leave on the router (residuals
are claimable by the next caller). The planner enforces the structural rules it can check offchain:

- account-scoped actions need a preceding `setAccount`;
- `pullToAccount` rejects the zero-amount and `CONTRACT_BALANCE`-from-user footguns;
- `finalize()` throws `ROUTER_RESIDUAL` while any currency the plan sent to the router (a borrow or
  withdrawal to the router, a `take` to `ADDRESS_THIS`, a `wrap` or `unwrap`, native value sent
  with the call) has not been drained by a `sweep`, a `pullToAccount(currency, CONTRACT_BALANCE,
false)`, or an `OPEN_DELTA` settle of a single `OPEN_DELTA` deposit with no swap, settle or take in
  that currency in between. Constructor options: `{ marginRouter }` (required), the router the plan
  runs on, so fund-outs to the owner are not counted; `{ weth9 }`, which `wrap` and `unwrap`
  require; and `{ nativeValue }`, since `execute` refunds nothing.
  `finalize({ allowRouterResidual: true })` opts out for a plan whose residual a later call in the
  same transaction drains. The check cannot see inside a `routeSwap` route or a raw `addAction`: a
  route must deliver its output to the account.
- `finalize()` returns `{ marginRouter, unlockData, value }`. Spread it into `executeCall` so the
  call goes to the router the check assumed and sends exactly the declared `nativeValue`; neither
  can be re-entered by hand and drift.

> ⚠️ **Signing an `execute` plan is equivalent to handing over the sub-account.** A malicious plan
> can borrow to the market maximum and direct everything to an arbitrary address with no token
> approval required. Never execute a plan built by an untrusted party — build the calldata
> yourself with `MarginPlanner`.

## Deployments

Resolved via `getMarginAddresses(chainId)`. The suite is deployed on Ethereum mainnet (1), Base
(8453), Arbitrum One (42161) and Robinhood Chain (4663) at the **same addresses on every chain**
(the 2026-12-01 CreateX CREATE3 deployment of the OpenZeppelin diff audit fixes, built from the
sources merged to v4-periphery `main` as `b7cab4b2`, Uniswap/v4-periphery#563):

| Contract                     | Address                                      | Deployed on                 |
| ---------------------------- | -------------------------------------------- | --------------------------- |
| MarginRouter                 | `0x000000000291f27af8FCFC5ba9998398EAbDB6A8` | all four                    |
| MarginAccount implementation | `0x00000000E592104c3fD8802184e36b3E21b3167a` | all four                    |
| MorphoLendingAdapter         | `0x000000006cEcF4ed693de06e4B3538Fc6ce8b4ea` | all four                    |
| AaveLendingAdapter (v3)      | `0x0000000099e0dA20B62Bce6A0486522902d0db6D` | mainnet, Base, Arbitrum One |
| AaveV4LendingAdapter         | `0x0000000069fAdFCb9dd203fb8EA34Aea3e0c7e2B` | mainnet                     |
| CompoundV3LendingAdapter     | `0x00000000e119c054270f2c2e1b3CBd24D4EbC692` | mainnet, Base, Arbitrum One |
| SparkLend adapter            | `0x000000007C0a502526D37C7B9848451d1cBE6443` | mainnet                     |

An adapter exists on a chain only where its venue does, and `lendingAdapters` lists exactly those.
SparkLend is an Aave v3 fork: its adapter is the same `AaveLendingAdapter` code bound to Spark's
PoolAddressesProvider (`0x02C3eA4e34C0cBd694D2adFa2c690EECbC1793eE`), listed under its own `sparkLend`
key so discovery (`discoverSparkLendMarkets`) and the UI can tell Spark markets from Aave v3 ones.
Markets are keyed by the pair alone, as on Aave v3; Spark's stablecoins are borrow-only. Robinhood
Chain has Morpho Blue only (neither Aave nor Compound is deployed there yet), so its stack
is the router, the account implementation and the Morpho adapter. Base's Aave v4 spoke serves
tokenized equities and is not registered. Because the router and the implementation share one
address everywhere, an owner's account addresses are the same on every chain.

The **Universal Router is deliberately not in this table**: it is a per-call parameter of the
position flows, so callers pick the deployment their route targets. It must run `V4_SWAP` inside
the margin router's own PoolManager unlock, the way the margin router calls it. The router in this
table calls `executeNested`, so it needs Universal Router 2.3.0 or later; the earlier unlock-aware
build (universal-router #491, e.g. mainnet `0x58c7d013Ffa6e77b89282Fd7A64E12a4583A16AA`) has no
`executeNested` and does not work with it. Route-level `RESOLVE` (`resolveAmountOut`,
`prependResolve`) also needs 2.3.0. The official, audited 2.3.0 release (universal-router tag
`2.3.0`, commit `2fc038e`) is deployed at `0x00000000658BB5363E5Fba7cA0b86AF6557B50cB` on all four chains. The
earlier temporary, unaudited 2.3.0 build at `0x000000006783f81d94E13BbC0A0b530d97E02913` is superseded; do not
route new positions through it.

The SDK's ABIs, selectors, and account derivation are test-anchored against this live deployment
(see `src/*.test.ts`). The ABI bindings are pinned to v4-periphery `main` `b7cab4b2`. The
deployed build (`f06ee682` in #563's history) differs from it only in the formatting of one
function signature: both compile to the same MarginRouter runtime bytecode, initcode and ABI, and
that runtime matches the live mainnet router with immutables masked, so `check:abis` against the
pin also checks the deployed build. The 2026-10-22 mainnet suite (router
`0x0000000000890d0ee01040c8855A0423e37c757B`) and the 2026-11-19 suite (router
`0x000000000e69bAAd36D7569eA3Bd9cd07e3AA084`) stay live for the positions opened there; this SDK
version targets the new suite.

> The package is published as a `0.0.x` pre-release until the official Universal Router 2.3.0
> ships: every routed swap currently runs through the temporary, unaudited 2.3.0 build above. The
> margin contracts themselves are merged to v4-periphery `main`
> ([v4-periphery#563](https://github.com/Uniswap/v4-periphery/pull/563)).

## Validation gates

Beyond the unit suite (`bun test`), three gates validate what unit tests structurally cannot:

- **`bun run check:package`** — packs the publish artifact, installs it into an isolated consumer
  with only its declared dependencies resolvable, and loads it under **native Node in both module
  systems** (CJS `require` + ESM `import`) plus the **browser target** (a static scan proving the
  shipped ESM references no Node builtins, and a jsdom-globals load), running a real
  account-derivation vector in each. Catches undeclared runtime deps, extensionless ESM emit,
  missing module-type markers, and accidental Node-only imports. Runs as part of `test`.
- **`bun run check:abis`** — the margin-contract ABIs are **forge-generated, never hand-written**:
  `src/generated/abis.ts` is produced by `bun run regenerate:abis` from a v4-periphery checkout
  **pinned to a specific commit** (recorded in the file header). The check mode recompiles the
  pinned commit and diffs the regenerated bindings against the committed file; the
  `margin-sdk-abi-check` CI workflow runs it on every PR touching the package, cloning
  v4-periphery at the pin. viem encodes tuples positionally, so this closes the
  silent-wrong-calldata risk of a contract field reorder. When the contracts move, re-pin with
  `bun scripts/generate-abis.ts --update-pin` against the new checkout.
- **`bun run test:fork`**: the end-to-end suite ([`test/e2e/`](./test/e2e)) against an anvil mainnet fork (see below).
  Not part of `test`: it needs foundry. The flows route through the live official Universal Router
  2.3.0 (`0x00000000658BB5363E5Fba7cA0b86AF6557B50cB`) when the fork has it; set
  `MARGIN_DEMO_UNIVERSAL_ROUTER` to another compatible deployment, or to `deploy` to deploy the
  Universal Router a v4-periphery build pins (`V4_PERIPHERY_PATH`, default `~/dev/v4-periphery`). It skips cleanly when neither
  `FORK_URL` nor `MARGIN_DEMO_RPC` is set. The `margin-sdk-fork-tests` CI workflow runs it on every
  PR touching the package, cloning and building v4-periphery at the same pin as the ABI gate, so
  the SDK is exercised against the live deployment on every change.

## End-to-end tests

[`test/e2e/`](./test/e2e) contains runnable flows that validate the SDK against the live deployment on an
anvil mainnet fork — each mirrors a v4-periphery contract test: the full long lifecycle,
native-ETH equity, Aave v3/v4 shorts, a cross-venue delta-neutral hedge on sub-accounts, a SparkLend
long, and raw
`execute` plans (including a `MarginPlanner` reconstruction of the curated open and the owner
escape hatch). With [foundry](https://getfoundry.sh) installed:

```bash
bun run test:e2e
```

The flows are typechecked as part of `bun run test`, so an SDK API change that breaks one fails
the unit gate even without a fork.

## Error handling

All SDK validation throws `MarginSdkError` with a stable `code`
(`INVALID_LEVERAGE`, `INVALID_AMOUNT`, `AMOUNT_OVERFLOW`, `SLIPPAGE_BOUND_REQUIRED`,
`LTV_BOUND_REQUIRED`, `INEFFECTIVE_LTV_BOUND`, `UNIVERSAL_ROUTER_REQUIRED`, `MARKET_MISMATCH`,
`INVALID_PLAN`, …) —
catch with `isMarginSdkError` and forward. Onchain reverts (`SlippageBoundRequired`,
`LtvBoundRequired`, `ZeroAmount`, `IneffectiveLtvBound`, `UniversalRouterNotSet`, `PositionUnhealthy`,
`DeadlinePassed`, `NativeCollateralMismatch`, `IncompleteFill`, …) are declared in
`MARGIN_ROUTER_ABI`, so viem's `simulateContract` decodes them into readable messages — always
simulate before writing.

## Reference

Full protocol and integration documentation lives in v4-periphery
[`docs/margin-trading.md`](https://github.com/Uniswap/v4-periphery/blob/main/docs/margin-trading.md),
including the security model, the `execute` opcode reference, and venue-specific notes
(Aave v4 hub-and-spoke, reserve ids, premium-inclusive debt, Compound v3 single-base Comets).
