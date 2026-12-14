import { type Address, type Hex, isAddressEqual } from 'viem'

import { type MARGIN_ROUTER_ABI } from './abis.js'
import { predictMarginAccountAddress } from './account.js'
import { getMarginAddresses } from './addresses.js'
import { FULL_CLOSE } from './constants.js'
import { type ContractWrite, decreasePositionCall, increasePositionCall } from './encode.js'
import { MarginSdkError } from './errors.js'
import { buildV4ExactOutRoute } from './route.js'
import { type DecreaseParams, type IncreaseParams, type PoolKey } from './types.js'

/**
 * One-call position builders: each takes the position params and a v4 pool, and builds the
 * Universal Router route from those same params, so the route and the position call cannot
 * disagree. The route buys exactly `collateralToBuy` (or the debt to repay), spends at most the
 * position's own cap, draws the market's input token, and delivers to the caller's MarginAccount,
 * derived from `owner` and `subId` under the chain's canonical deployment.
 *
 * Building the route separately (with {@link buildV4ExactOutRoute} or the universal-router-sdk)
 * stays possible for multi-hop or cross-version routes; then the caller owns these invariants. An
 * over-buying route does not revert: on an increase it spends more debt and lands at a higher LTV
 * than sized, and on a partial decrease it sells extra collateral.
 */

/** The single-pool v4 route options shared by both builders. */
export interface V4RouteOptions {
  /** The v4 pool to swap through. A native pool (`currency0 == address(0)`) is routed via WETH9. */
  poolKey: PoolKey
  /** Optional per-hop price bound (X36 fixed-point). */
  minHopPriceX36?: bigint
  /**
   * The PoolManager's current balance of the swap input (`poolManagerBalanceCall`). Pass it when
   * the pool is native and the input is WETH, so the route pulls no more than the router can fund;
   * see `ExactOutRouteParams.poolManagerInputBalance`.
   */
  poolManagerInputBalance?: bigint
  /** Optional hook data forwarded to the pool's hooks. */
  hookData?: Hex
}

function resolveDeployment(chainId: number, owner: Address, subId: bigint | undefined) {
  const addresses = getMarginAddresses(chainId)
  if (!addresses) {
    throw new MarginSdkError('UNSUPPORTED_CHAIN', `margin trading is not deployed on chain ${chainId}`)
  }
  const account = predictMarginAccountAddress({
    owner,
    subId: subId ?? 0n,
    marginRouter: addresses.marginRouter,
    accountImplementation: addresses.marginAccountImplementation,
  })
  return { addresses, account }
}

/**
 * Builds an `increasePosition` descriptor whose route is derived from `params`: buy
 * `params.collateralToBuy` of the market collateral for at most `params.maxDebtIn` of the market
 * debt, delivered to `owner`'s sub-account `params.subId`.
 *
 * @example
 * ```ts
 * const sized = sizeIncrease({ equity, leverageX18, priceDebtPerCollateralToken, collateralDecimals: 18, slippageBps: 50 })
 * const call = buildIncreasePosition({
 *   chainId,
 *   owner,
 *   poolKey,
 *   params: { adapter, market, equity, ...sized, universalRouter, deadline },
 * })
 * const { request } = await publicClient.simulateContract({ ...call, account: owner })
 * ```
 */
export function buildIncreasePosition(
  p: V4RouteOptions & {
    chainId: number
    /** The wallet that signs `increasePosition` and owns the MarginAccount. */
    owner: Address
    params: Omit<IncreaseParams, 'routeCommands' | 'routeInputs'>
    /** Fund the equity with native ETH (the market collateral must be WETH; `params.equity` 0). */
    nativeEquity?: bigint
  }
): ContractWrite<typeof MARGIN_ROUTER_ABI, 'increasePosition'> {
  const { addresses, account } = resolveDeployment(p.chainId, p.owner, p.params.subId)
  if (
    p.nativeEquity !== undefined &&
    p.nativeEquity > 0n &&
    !isAddressEqual(p.params.market.collateral, addresses.weth9)
  ) {
    // known offchain from the registry; onchain this reverts NativeCollateralMismatch
    throw new MarginSdkError(
      'MARKET_MISMATCH',
      `native equity funds WETH collateral only (${addresses.weth9}), got ${p.params.market.collateral}`
    )
  }
  const route = buildV4ExactOutRoute({
    poolKey: p.poolKey,
    input: p.params.market.debt,
    output: p.params.market.collateral,
    amountOut: p.params.collateralToBuy,
    amountInMaximum: p.params.maxDebtIn,
    recipient: account,
    weth9: addresses.weth9,
    minHopPriceX36: p.minHopPriceX36,
    hookData: p.hookData,
    poolManagerInputBalance: p.poolManagerInputBalance,
  })
  return increasePositionCall({
    marginRouter: addresses.marginRouter,
    params: { ...p.params, routeCommands: route.commands, routeInputs: route.inputs },
    nativeEquity: p.nativeEquity,
  })
}

/**
 * Builds a `decreasePosition` descriptor whose route is derived from `params`: sell at most
 * `params.maxCollateralIn` of the market collateral to buy the market debt, delivered to `owner`'s
 * sub-account `params.subId`. A partial decrease buys exactly `params.debtToRepay`. A full close
 * (`params.debtToRepay == FULL_CLOSE`) buys `debtToBuy`, the accrual-buffered live debt from
 * `sizeFullClose`, which must be passed then and only then.
 */
export function buildDecreasePosition(
  p: V4RouteOptions & {
    chainId: number
    /** The wallet that signs `decreasePosition` and owns the MarginAccount. */
    owner: Address
    params: Omit<DecreaseParams, 'routeCommands' | 'routeInputs'> & { universalRouter: Address }
    /** Full close only: the route's exact output (see `sizeFullClose`). */
    debtToBuy?: bigint
  }
): ContractWrite<typeof MARGIN_ROUTER_ABI, 'decreasePosition'> {
  const isFullClose = p.params.debtToRepay === FULL_CLOSE
  if (isFullClose && p.debtToBuy === undefined) {
    throw new MarginSdkError(
      'INVALID_INPUT',
      'a full close buys the live debt plus accrual: pass debtToBuy (from sizeFullClose)'
    )
  }
  if (isFullClose && (p.debtToBuy as bigint) <= 0n) {
    throw new MarginSdkError('INVALID_AMOUNT', `debtToBuy must be positive, got ${p.debtToBuy}`)
  }
  if (!isFullClose && p.debtToBuy !== undefined) {
    throw new MarginSdkError(
      'INVALID_INPUT',
      'debtToBuy applies only to a full close; a partial decrease buys exactly debtToRepay'
    )
  }
  const { addresses, account } = resolveDeployment(p.chainId, p.owner, p.params.subId)
  const route = buildV4ExactOutRoute({
    poolKey: p.poolKey,
    input: p.params.market.collateral,
    output: p.params.market.debt,
    amountOut: isFullClose ? (p.debtToBuy as bigint) : p.params.debtToRepay,
    amountInMaximum: p.params.maxCollateralIn,
    recipient: account,
    weth9: addresses.weth9,
    minHopPriceX36: p.minHopPriceX36,
    hookData: p.hookData,
    poolManagerInputBalance: p.poolManagerInputBalance,
  })
  return decreasePositionCall({
    marginRouter: addresses.marginRouter,
    params: { ...p.params, routeCommands: route.commands, routeInputs: route.inputs },
  })
}
