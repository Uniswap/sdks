import { parseUnits } from 'viem'

import { BPS_DENOMINATOR, MAX_UINT128, MAX_UINT256, ONE_X18, WAD } from './constants.js'
import { MarginSdkError } from './errors.js'
import { type PositionData } from './types.js'

/**
 * Leverage, sizing, and health math for margin positions. All ratios are WAD-scaled bigints
 * (`Ltv`: 1e18 == 100%; `LeverageX18`: 1e18 == 1x). All token amounts are in each token's native
 * decimals — the sizing helpers take explicit decimals so longs (18d collateral / 6d debt) and
 * shorts (6d collateral / 18d debt) use the same code. Prices for sizing must come from a real
 * quote (a v4 quoter), not spot or the lending oracle; the lending market's oracle is for health,
 * not for sizing the swap.
 */

/**
 * Parses a human leverage multiplier (`2`, `'2.5'`) into a WAD `LeverageX18`. Mirrors the onchain
 * constructor's bound: sub-1x leverage is invalid.
 */
export function parseLeverageX18(leverage: number | string): bigint {
  const asString = typeof leverage === 'number' ? leverage.toString() : leverage
  if (typeof leverage === 'number' && !Number.isFinite(leverage)) {
    throw new MarginSdkError('INVALID_LEVERAGE', `leverage must be a finite number, got ${leverage}`)
  }
  let x18: bigint
  try {
    x18 = parseUnits(asString, 18)
  } catch {
    throw new MarginSdkError('INVALID_LEVERAGE', `cannot parse leverage value: ${asString}`)
  }
  assertLeverageX18(x18)
  return x18
}

/** Asserts a WAD leverage value is at least 1x (mirrors onchain `LeverageBelowOne`). */
export function assertLeverageX18(leverageX18: bigint): void {
  if (leverageX18 < ONE_X18) {
    throw new MarginSdkError('INVALID_LEVERAGE', `leverage must be >= 1x (1e18), got ${leverageX18}`)
  }
}

/**
 * The levered total exposure for `equity` at `leverageX18`: `equity * L / 1e18`, rounded down
 * (mirrors onchain `LeverageX18.mulEquity`). Same units as `equity`.
 */
export function totalExposure(equity: bigint, leverageX18: bigint): bigint {
  assertLeverageX18(leverageX18)
  return (equity * leverageX18) / WAD
}

/**
 * The collateral to buy on the leverage swap for `equity` at `leverageX18`:
 * `equity * (L - 1) / 1e18`. Same units as `equity` (the collateral token).
 */
export function collateralToBuyForLeverage(equity: bigint, leverageX18: bigint): bigint {
  assertLeverageX18(leverageX18)
  return (equity * (leverageX18 - ONE_X18)) / WAD
}

/**
 * The collateral to buy so that a fill using the whole `slippageBps` budget lands exactly at
 * `leverageX18` and any better fill lands below it: `equity * (L - 1) / (1 + L * s)` with
 * `s = slippageBps / 10_000`. Compare {@link collateralToBuyForLeverage}, which sizes for the
 * quote and lets a worse fill push realized leverage above the target. Same units as `equity`.
 */
export function collateralToBuyForLeverageCap(
  equity: bigint,
  leverageX18: bigint,
  slippageBps: number,
  opts?: SlippageOptions
): bigint {
  assertLeverageX18(leverageX18)
  validateSlippageBps(slippageBps, opts)
  // both sides scaled by WAD * BPS so the division happens once and rounds down (buys less, never more)
  return (
    (equity * (leverageX18 - ONE_X18) * BPS_DENOMINATOR) / (WAD * BPS_DENOMINATOR + leverageX18 * BigInt(slippageBps))
  )
}

/**
 * The oracle-price-independent LTV a fresh position lands at for a target leverage:
 * `(L - 1) / L` in WAD. 2x ≈ 50%, 3x ≈ 67%, 4x ≈ 75%.
 */
export function impliedLtv(leverageX18: bigint): bigint {
  assertLeverageX18(leverageX18)
  return ((leverageX18 - ONE_X18) * WAD) / leverageX18
}

/**
 * The inverse of {@link impliedLtv}: the leverage implied by an LTV, `1 / (1 - ltv)` in WAD.
 * Useful for translating a market's max (liquidation) LTV into a max leverage: e.g. LLTV 86% →
 * ~7.14x (open below it — the position starts at the liquidation point otherwise).
 */
export function leverageForLtv(ltv: bigint): bigint {
  if (ltv < 0n || ltv >= WAD) {
    throw new MarginSdkError('INVALID_INPUT', `ltv must be in [0, 1e18), got ${ltv}`)
  }
  return (WAD * WAD) / (WAD - ltv)
}

/**
 * The position health factor `maxLtv / currentLtv` in WAD (1e18 == 1.0; below 1e18 is
 * liquidatable), `type(uint256).max` when there is no debt — mirroring
 * `ILendingAdapter.describePosition`.
 */
export function healthFactor(maxLtv: bigint, currentLtv: bigint): bigint {
  if (currentLtv === 0n) return MAX_UINT256
  return (maxLtv * WAD) / currentLtv
}

/**
 * A pool-price estimate of a position's LTV: `debtValue / collateralValue` in WAD, valuing debt
 * at `priceDebtPerCollateralToken` (debt-wei per one whole collateral token, i.e.
 * `parseUnits(humanPrice, debtDecimals)`). The venue's oracle LTV (`currentLtvWad`) is
 * authoritative for liquidation; this is for previews.
 */
export function estimateLtv(p: {
  collateralAmount: bigint
  debtAmount: bigint
  priceDebtPerCollateralToken: bigint
  collateralDecimals: number
}): bigint {
  validateDecimals(p.collateralDecimals, 'collateralDecimals')
  const collateralValueInDebt =
    (p.collateralAmount * p.priceDebtPerCollateralToken) / 10n ** BigInt(p.collateralDecimals)
  if (collateralValueInDebt === 0n) {
    throw new MarginSdkError('INVALID_INPUT', 'collateral value is zero; LTV is undefined')
  }
  return (p.debtAmount * WAD) / collateralValueInDebt
}

/** Rounding direction for the quote helpers. Caps round up; previews and floors round down. */
export type Rounding = 'down' | 'up'

/** `a * b / d` for non-negative `a * b`, rounded as requested. */
function mulDiv(a: bigint, b: bigint, d: bigint, rounding: Rounding): bigint {
  const product = a * b
  return rounding === 'up' ? (product + d - 1n) / d : product / d
}

/**
 * Converts a collateral amount into its debt-token cost at a quoted price:
 * `collateralAmount * price / 10^collateralDecimals`, where `price` is debt-wei per one whole
 * collateral token (`parseUnits(humanPrice, debtDecimals)`). Rounds down by default; pass
 * `rounding: 'up'` when the result feeds a maximum-input cap, so a fill at exactly the quote fits.
 */
export function quoteDebtForCollateral(p: {
  collateralAmount: bigint
  priceDebtPerCollateralToken: bigint
  collateralDecimals: number
  rounding?: Rounding
}): bigint {
  validateDecimals(p.collateralDecimals, 'collateralDecimals')
  validateNonNegative(p.collateralAmount, 'collateralAmount')
  validateNonNegative(p.priceDebtPerCollateralToken, 'priceDebtPerCollateralToken')
  return mulDiv(
    p.collateralAmount,
    p.priceDebtPerCollateralToken,
    10n ** BigInt(p.collateralDecimals),
    p.rounding ?? 'down'
  )
}

/**
 * Converts a debt amount into its collateral-token cost at a quoted price:
 * `debtAmount * price / 10^debtDecimals`, where `price` is collateral-wei per one whole debt
 * token (`parseUnits(humanPrice, collateralDecimals)`). Rounds down by default; pass
 * `rounding: 'up'` when the result feeds a maximum-input cap.
 */
export function quoteCollateralForDebt(p: {
  debtAmount: bigint
  priceCollateralPerDebtToken: bigint
  debtDecimals: number
  rounding?: Rounding
}): bigint {
  validateDecimals(p.debtDecimals, 'debtDecimals')
  validateNonNegative(p.debtAmount, 'debtAmount')
  validateNonNegative(p.priceCollateralPerDebtToken, 'priceCollateralPerDebtToken')
  return mulDiv(p.debtAmount, p.priceCollateralPerDebtToken, 10n ** BigInt(p.debtDecimals), p.rounding ?? 'down')
}

/**
 * The default ceiling on the slippage headroom a swap cap may carry: 1_000 bps (10%). A cap is the
 * only onchain limit on what a swap spends, so a mistyped value (`500` meant as 0.5%, a percentage
 * passed as bps) would otherwise let a swap spend multiples of the quote. Raise it explicitly with
 * `maxSlippageBps`, up to {@link MAX_SLIPPAGE_BPS}.
 */
export const DEFAULT_MAX_SLIPPAGE_BPS = 1_000

/** The hard ceiling on slippage headroom: 10_000 bps (100%, a cap at twice the quote). */
export const MAX_SLIPPAGE_BPS = 10_000

/** Raises the slippage ceiling for one call (see {@link DEFAULT_MAX_SLIPPAGE_BPS}). */
export type SlippageOptions = {
  /** The highest `slippageBps` accepted. Default 1_000; at most 10_000. */
  maxSlippageBps?: number
}

/**
 * `amount * (10_000 + slippageBps) / 10_000`, rounded up: headroom for a maximum-input swap cap.
 * `slippageBps` above {@link DEFAULT_MAX_SLIPPAGE_BPS} is rejected unless `maxSlippageBps` raises
 * the ceiling.
 */
export function withSlippageUp(amount: bigint, slippageBps: number, opts?: SlippageOptions): bigint {
  validateSlippageBps(slippageBps, opts)
  validateNonNegative(amount, 'amount')
  return mulDiv(amount, BPS_DENOMINATOR + BigInt(slippageBps), BPS_DENOMINATOR, 'up')
}

/** `amount * (10_000 - slippageBps) / 10_000` — a floor for a minimum-output expectation. */
export function withSlippageDown(amount: bigint, slippageBps: number): bigint {
  validateBps(slippageBps)
  if (BigInt(slippageBps) > BPS_DENOMINATOR) {
    throw new MarginSdkError('INVALID_SLIPPAGE', `slippage above 100% (${slippageBps} bps) floors to nothing`)
  }
  return (amount * (BPS_DENOMINATOR - BigInt(slippageBps))) / BPS_DENOMINATOR
}

function validateBps(bps: number): void {
  if (!Number.isInteger(bps) || bps < 0) {
    throw new MarginSdkError('INVALID_SLIPPAGE', `slippage must be a non-negative integer bps value, got ${bps}`)
  }
}

/** Validates swap-cap headroom against the per-call ceiling (default 1_000, hard max 10_000). */
function validateSlippageBps(bps: number, opts?: SlippageOptions): void {
  validateBps(bps)
  const ceiling = opts?.maxSlippageBps ?? DEFAULT_MAX_SLIPPAGE_BPS
  if (!Number.isInteger(ceiling) || ceiling < 0 || ceiling > MAX_SLIPPAGE_BPS) {
    throw new MarginSdkError(
      'INVALID_SLIPPAGE',
      `maxSlippageBps must be an integer in [0, ${MAX_SLIPPAGE_BPS}], got ${ceiling}`
    )
  }
  if (bps > ceiling) {
    throw new MarginSdkError(
      'INVALID_SLIPPAGE',
      `slippage of ${bps} bps exceeds the ${ceiling} bps ceiling` +
        (ceiling < MAX_SLIPPAGE_BPS ? '; pass maxSlippageBps to raise it if this is intended' : '')
    )
  }
}

/** Token decimals must be an integer in [0, 255] (the ERC-20 `uint8` range). */
export function validateDecimals(decimals: number, label: string): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new MarginSdkError('INVALID_INPUT', `${label} must be an integer in [0, 255], got ${decimals}`)
  }
}

function validateNonNegative(value: bigint, label: string): void {
  if (value < 0n) throw new MarginSdkError('INVALID_INPUT', `${label} must be non-negative, got ${value}`)
}

/** Asserts an amount fits the contract's uint128 swap-amount fields. */
export function toUint128(amount: bigint, label = 'amount'): bigint {
  if (amount < 0n) throw new MarginSdkError('INVALID_AMOUNT', `${label} must be non-negative, got ${amount}`)
  if (amount > MAX_UINT128) throw new MarginSdkError('AMOUNT_OVERFLOW', `${label} exceeds uint128: ${amount}`)
  return amount
}

/** Inputs shared by {@link sizeIncrease} and {@link sizeIncreaseForLeverageCap}. */
export type IncreaseSizingParams = {
  /** Equity in the collateral token's native decimals. */
  equity: bigint
  /** Target leverage as WAD (use {@link parseLeverageX18}). */
  leverageX18: bigint
  /** Quoted price: debt-wei per one whole collateral token. */
  priceDebtPerCollateralToken: bigint
  /** The collateral token's decimals (18 for WETH, 6 for USDC). */
  collateralDecimals: number
  /** Slippage headroom in bps applied to the quoted debt cost. */
  slippageBps: number
  /** Raises the slippage ceiling (default 1_000 bps, at most 10_000). */
  maxSlippageBps?: number
  /**
   * The position the increase adds to, from a live `getPosition` read. The router checks
   * `maxLtvAfter` against the account's whole position, not the new tranche. Always pass it for a
   * top-up, or the LTV bound is sized for the new tranche alone: a riskier existing position then
   * reverts `PositionUnhealthy`, and a healthier one gets a bound far looser than the combined
   * position needs, so the oracle-price check barely constrains the top-up (`maxDebtIn` still caps
   * the swap). Valued at the same quote. Collateral the venue holds for the account in other
   * reserves is not modeled.
   */
  existing?: Pick<PositionData, 'collateralAmount' | 'debtAmount'>
}

/**
 * Sizes an `increasePosition` swap from equity and target leverage:
 * `collateralToBuy = equity * (L - 1) / 1e18` (the exact-output side) and
 * `maxDebtIn = quote(collateralToBuy) + slippage` (the binding input cap).
 *
 * `priceDebtPerCollateralToken` is debt-wei per one whole collateral token from a real quote —
 * e.g. a 3_000 USDC/WETH quote is `parseUnits('3000', 6)`. For a short the decimals reverse
 * naturally: price in WETH-wei per whole USDC.
 *
 * Sized for the quote, so realized leverage slips up with the fill: a fill that spends the whole
 * slippage budget lands above `leverageX18` (2x at 1% realizes 2.02x). Use
 * {@link sizeIncreaseForLeverageCap} when the target must be a ceiling.
 *
 * `maxLtvAfter` is the onchain ceiling to pass through to `increasePositionCall`: the LTV of the
 * worst in-budget fill (`maxDebtIn` against `equity + collateralToBuy`, plus any `existing`
 * position, valued at the quote),
 * padded by `oracleToleranceBps` for the gap between the pool price the swap fills at and the
 * venue oracle the router checks the bound against. Without it `ASSERT_HEALTH` is skipped and only
 * the venue's own borrow limit bounds the position.
 */
export function sizeIncrease(
  p: IncreaseSizingParams & {
    /** Relative padding on `maxLtvAfter` for the oracle/pool price gap, in bps. Default 100 (1%). */
    oracleToleranceBps?: number
  }
): {
  collateralToBuy: bigint
  maxDebtIn: bigint
  /** The worst-fill LTV plus `oracleToleranceBps`: pass it as `maxLtvAfter`. */
  maxLtvAfter: bigint
  totalCollateral: bigint
} {
  if (p.equity <= 0n) {
    throw new MarginSdkError('INVALID_AMOUNT', 'equity must be positive to size an increase from leverage')
  }
  const collateralToBuy = toUint128(collateralToBuyForLeverage(p.equity, p.leverageX18), 'collateralToBuy')
  const maxDebtIn = capDebtInForBuy(collateralToBuy, p)
  const tolerance = p.oracleToleranceBps ?? DEFAULT_ORACLE_TOLERANCE_BPS
  validateBps(tolerance)
  const worstLtv = worstFillLtv(maxDebtIn, p.equity + collateralToBuy, p)
  const maxLtvAfter = mulDiv(worstLtv, BPS_DENOMINATOR + BigInt(tolerance), BPS_DENOMINATOR, 'up')
  if (maxLtvAfter >= WAD) {
    throw new MarginSdkError(
      'INVALID_LEVERAGE',
      `the padded worst-fill LTV bound ${maxLtvAfter} reaches 100% (1e18) and could never bind; ` +
        'lower leverage, slippage, or oracleToleranceBps'
    )
  }
  return { collateralToBuy, maxDebtIn, maxLtvAfter, totalCollateral: totalExposure(p.equity, p.leverageX18) }
}

/** Default relative padding {@link sizeIncrease} adds to its `maxLtvAfter` for the oracle/pool gap. */
export const DEFAULT_ORACLE_TOLERANCE_BPS = 100

/**
 * Sizes an `increasePosition` swap so realized leverage can only slip down from the target:
 * `collateralToBuy = equity * (L - 1) / (1 + L * s)` (see {@link collateralToBuyForLeverageCap}),
 * `maxDebtIn = quote(collateralToBuy) + slippage`, and `maxLtvAfter = impliedLtv(L)`. A fill that
 * spends the whole `maxDebtIn` lands exactly at `leverageX18` (LTV on the bound, which the router
 * accepts); a better fill lands below it, down to `leverageAtQuoteX18` at the quoted price; a
 * worse fill fails on `maxDebtIn` before the bound is ever checked. Pass `maxLtvAfter` through to
 * `increasePositionCall` so the cap is enforced onchain and not just by sizing.
 *
 * The router checks the bound at the venue oracle while the swap fills at the pool. With the two
 * prices equal the worst fill sits exactly on the bound, so when the oracle lags the pool an
 * in-budget fill can still be rejected: pad `maxLtvAfter` by the expected basis, or size at a
 * lower target, if that is not the behavior wanted.
 *
 * With `existing`, the bound is the combined position's worst-fill LTV: the target caps the new
 * tranche, and the account's LTV lands between the two positions' LTVs.
 */
export function sizeIncreaseForLeverageCap(p: IncreaseSizingParams): {
  collateralToBuy: bigint
  maxDebtIn: bigint
  /**
   * `impliedLtv(leverageX18)`, or the worst-fill LTV when cap rounding puts it just above:
   * the post-trade bound that makes the target a hard ceiling.
   */
  maxLtvAfter: bigint
  /** `equity + collateralToBuy`: what the position holds whatever the fill (exact-output buy). */
  totalCollateral: bigint
  /** The leverage realized if the swap fills exactly at the quote (the floor; worst fill is the target). */
  leverageAtQuoteX18: bigint
} {
  if (p.equity <= 0n) {
    throw new MarginSdkError('INVALID_AMOUNT', 'equity must be positive to size an increase from leverage')
  }
  const collateralToBuy = toUint128(
    collateralToBuyForLeverageCap(p.equity, p.leverageX18, p.slippageBps, { maxSlippageBps: p.maxSlippageBps }),
    'collateralToBuy'
  )
  const maxDebtIn = capDebtInForBuy(collateralToBuy, p)
  const totalCollateral = p.equity + collateralToBuy
  // the cap rounds up at the debt token's decimals, so the worst fill can sit just above impliedLtv: bound on the higher
  const target = impliedLtv(p.leverageX18)
  const worstFill = worstFillLtv(maxDebtIn, totalCollateral, p)
  // a top-up is checked against the whole account, so the combined worst fill is the bound
  const maxLtvAfter = p.existing ? worstFill : worstFill > target ? worstFill : target
  return {
    collateralToBuy,
    maxDebtIn,
    maxLtvAfter,
    totalCollateral,
    leverageAtQuoteX18: (totalCollateral * WAD) / p.equity,
  }
}

/**
 * The LTV at the quoted price if the swap spends all of `maxDebtIn`. Collateral value floors and
 * the ratio ceils, so the result is never below what {@link estimateLtv} (or a venue valuing
 * collateral with a floor) reports for the same fill.
 */
function worstFillLtv(maxDebtIn: bigint, totalCollateral: bigint, p: IncreaseSizingParams): bigint {
  if (p.existing && (p.existing.collateralAmount < 0n || p.existing.debtAmount < 0n)) {
    throw new MarginSdkError('INVALID_AMOUNT', 'existing collateralAmount and debtAmount must be non-negative')
  }
  const collateralValue = mulDiv(
    totalCollateral + (p.existing?.collateralAmount ?? 0n),
    p.priceDebtPerCollateralToken,
    10n ** BigInt(p.collateralDecimals),
    'down'
  )
  if (collateralValue === 0n) {
    throw new MarginSdkError('INVALID_INPUT', 'collateral value rounds to zero; check the price scale and decimals')
  }
  return mulDiv(maxDebtIn + (p.existing?.debtAmount ?? 0n), WAD, collateralValue, 'up')
}

/** `quote(collateralToBuy) + slippage` as a uint128, rejecting a buy or cap that sizes to nothing. */
function capDebtInForBuy(collateralToBuy: bigint, p: IncreaseSizingParams): bigint {
  validateDecimals(p.collateralDecimals, 'collateralDecimals')
  if (collateralToBuy === 0n) {
    throw new MarginSdkError(
      'INVALID_AMOUNT',
      'leverage sizes to zero collateral to buy; use addCollateral for a 1x (unlevered) supply'
    )
  }
  // a cap rounds up so a fill at exactly the quote always fits under it
  const quoted = quoteDebtForCollateral({
    collateralAmount: collateralToBuy,
    priceDebtPerCollateralToken: p.priceDebtPerCollateralToken,
    collateralDecimals: p.collateralDecimals,
    rounding: 'up',
  })
  const maxDebtIn = toUint128(withSlippageUp(quoted, p.slippageBps, { maxSlippageBps: p.maxSlippageBps }), 'maxDebtIn')
  if (maxDebtIn === 0n) {
    throw new MarginSdkError('INVALID_AMOUNT', 'quoted debt input rounds to zero; check the price scale and decimals')
  }
  return maxDebtIn
}

/**
 * Sizes the collateral cap for a `decreasePosition` swap that must buy `debtToRepay` of debt:
 * `maxCollateralIn = quote(debtToRepay) + slippage`. For a full close prefer `sizeFullClose`,
 * which prices the interest-accrual buffer separately (from a measured borrow rate) instead of
 * folding it into `slippageBps`.
 */
export function sizeDecrease(p: {
  /** The debt to repay, in the debt token's native decimals (current debt for a full close). */
  debtToRepay: bigint
  /** Quoted price: collateral-wei per one whole debt token. */
  priceCollateralPerDebtToken: bigint
  /** The debt token's decimals. */
  debtDecimals: number
  /** Slippage (and, for closes, interest-accrual) headroom in bps. */
  slippageBps: number
  /** Raises the slippage ceiling (default 1_000 bps, at most 10_000). */
  maxSlippageBps?: number
}): { maxCollateralIn: bigint } {
  if (p.debtToRepay <= 0n) {
    throw new MarginSdkError('INVALID_AMOUNT', 'debtToRepay must be positive')
  }
  const quoted = quoteCollateralForDebt({
    debtAmount: p.debtToRepay,
    priceCollateralPerDebtToken: p.priceCollateralPerDebtToken,
    debtDecimals: p.debtDecimals,
    rounding: 'up',
  })
  const maxCollateralIn = toUint128(
    withSlippageUp(quoted, p.slippageBps, { maxSlippageBps: p.maxSlippageBps }),
    'maxCollateralIn'
  )
  if (maxCollateralIn === 0n) {
    throw new MarginSdkError(
      'INVALID_AMOUNT',
      'quoted collateral input rounds to zero; check the price scale and decimals'
    )
  }
  return { maxCollateralIn }
}
