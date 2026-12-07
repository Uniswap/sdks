/**
 * Demo 07 — Long ETH on SparkLend.
 * Mirrors v4-periphery `SparkLendAdapter.fork.t.sol`: SparkLend is an Aave v3 fork, so its adapter
 * is the `AaveLendingAdapter` bound to Spark's provider, listed under its own `sparkLend` key.
 * Discovers the market through the SDK, opens a 2x long WETH/USDC (Spark's stablecoins are
 * borrow-only, so longs against them are the useful markets), checks the position against the
 * live Spark reserve, then fully closes it.
 */
import { isAddressEqual, parseUnits } from 'viem'

import { type Ctx, withAnvil } from './lib/env'
import {
  assert,
  assertApprox,
  balanceOf,
  deadline,
  deal,
  ensurePermit2,
  fmt,
  fmtWad,
  note,
  ok,
  demoRoute,
  quoteSwapInput,
  routerEvent,
  section,
  send,
} from './lib/helpers'
import {
  EMPTY_MARKET_DATA,
  FULL_CLOSE,
  type Market,
  closePositionCall,
  collateralToBuyForLeverage,
  discoverSparkLendMarkets,
  getIsSupportedMarket,
  getPosition,
  impliedLtv,
  increasePositionCall,
  parseLeverageX18,
  predictMarginAccountAddress,
  withSlippageUp,
} from '../src'

const SUB_ID = 7n
// Spark's WETH liquidation threshold on the live reserve (86%), which `maxLtvWad` reports.
const SPARK_WETH_LIQUIDATION_LTV = parseUnits('0.86', 18)

export async function run(ctx: Ctx): Promise<void> {
  const { addresses, deployer, weth, usdc } = ctx
  const adapter = addresses.lendingAdapters.sparkLend![0]
  const router = addresses.marginRouter

  section('07 · Long ETH on SparkLend (mirrors SparkLendAdapter.fork.t.sol)')

  // -- 0. Discovery tags the market sparkLend, distinct from the Aave v3 adapter -------------------
  assert(!isAddressEqual(adapter, addresses.lendingAdapters.aaveV3![0]), 'SparkLend has its own adapter')
  const discovered = await discoverSparkLendMarkets(ctx.publicClient, adapter, {
    collateralToken: weth,
    debtToken: usdc,
  })
  assert(discovered.length === 1 && discovered[0].venue === 'sparkLend', 'discovery finds WETH/USDC tagged sparkLend')
  const borrowOnly = await discoverSparkLendMarkets(ctx.publicClient, adapter, { collateralToken: usdc })
  assert(borrowOnly.length === 0, 'USDC is borrow-only on Spark: never discovered as collateral')
  const market: Market = { collateral: weth, debt: usdc, data: EMPTY_MARKET_DATA }
  assert(await getIsSupportedMarket(ctx.publicClient, { adapter, market }), 'WETH/USDC routable on SparkLend')

  // -- 1. Open 2x: 1 WETH equity plus 1 WETH bought with Spark-borrowed USDC ----------------------
  const account = predictMarginAccountAddress({
    owner: deployer,
    subId: SUB_ID,
    marginRouter: router,
    accountImplementation: addresses.marginAccountImplementation,
  })
  const equity = parseUnits('1', 18)
  await deal(ctx, weth, deployer, parseUnits('5', 18))
  await ensurePermit2(ctx, weth)

  const leverage = parseLeverageX18(2)
  const collateralToBuy = collateralToBuyForLeverage(equity, leverage)
  const openQuote = await quoteSwapInput(ctx, market, market.debt, collateralToBuy, 50)
  const openReceipt = await send(
    ctx,
    increasePositionCall({
      marginRouter: router,
      params: {
        adapter,
        market,
        equity,
        collateralToBuy,
        maxDebtIn: openQuote.capped,
        ...demoRoute(ctx, {
          input: market.debt,
          output: market.collateral,
          amountOut: collateralToBuy,
          maxIn: openQuote.capped,
          recipient: account,
        }),
        maxLtvAfter: impliedLtv(leverage) + parseUnits('0.05', 18),
        subId: SUB_ID,
        deadline: await deadline(ctx),
      },
    })
  )
  const increased = routerEvent<{ adapter: string }>(openReceipt, 'PositionIncreased')
  assert(increased?.adapter.toLowerCase() === adapter.toLowerCase(), 'PositionIncreased names the SparkLend adapter')

  const position = await getPosition(ctx.publicClient, { adapter, account, market })
  assertApprox(position.collateralAmount, 2n * equity, 1, `collateral ≈ ${fmt(2n * equity, 18, 'WETH')} (spWETH ± wei)`)
  assert(position.debtAmount > 0n && position.debtAmount <= openQuote.capped, 'USDC drawn from Spark within the cap')
  assert(
    position.maxLtv === SPARK_WETH_LIQUIDATION_LTV,
    `maxLtv is Spark's 86% WETH threshold (${fmtWad(position.maxLtv)})`
  )
  assertApprox(position.currentLtv, impliedLtv(leverage), 300, 'oracle LTV ≈ 50% at 2x')
  note(
    `open: ${fmt(position.collateralAmount, 18, 'WETH')} against ${fmt(position.debtAmount, 6, 'USDC')} · HF ${fmtWad(
      position.healthFactorWad
    )}`
  )

  // -- 2. Full close: buy back the debt (plus a 1 bp drift buffer), repay, return the residual -----
  const debtToBuy = withSlippageUp(position.debtAmount, 1)
  const closeQuote = await quoteSwapInput(ctx, market, market.collateral, debtToBuy, 100)
  const wethBefore = await balanceOf(ctx, weth, deployer)
  const closeReceipt = await send(
    ctx,
    closePositionCall({
      marginRouter: router,
      params: {
        adapter,
        market,
        maxCollateralIn: closeQuote.capped,
        ...demoRoute(ctx, {
          input: market.collateral,
          output: market.debt,
          amountOut: debtToBuy,
          maxIn: closeQuote.capped,
          recipient: account,
        }),
        subId: SUB_ID,
        deadline: await deadline(ctx),
      },
    })
  )
  const decreased = routerEvent<{ debtTotal: bigint; collateralTotal: bigint; collateralReturned: bigint }>(
    closeReceipt,
    'PositionDecreased'
  )
  assert(decreased?.debtTotal === 0n && decreased.collateralTotal === 0n, 'full close emptied the Spark position')
  const residual = (await balanceOf(ctx, weth, deployer)) - wethBefore
  assert(residual === decreased!.collateralReturned && residual > 0n, `residual returned: ${fmt(residual, 18, 'WETH')}`)
  assertApprox(residual, equity, 200, 'residual ≈ contributed equity (same block: only swap fees lost)')

  const final = await getPosition(ctx.publicClient, { adapter, account, market })
  assert(
    final.collateralAmount === 0n && final.debtAmount === 0n && final.healthFactorWad === FULL_CLOSE,
    'position fully cleared'
  )

  ok('07 complete: discover → open 2x → verify against Spark → close, through the sparkLend adapter')
}

if (import.meta.main) {
  await withAnvil(run)
}
