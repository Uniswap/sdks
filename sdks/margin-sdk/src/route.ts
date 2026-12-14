import { type Address, type Hex, concatHex, encodeAbiParameters, isAddressEqual, numberToHex, zeroAddress } from 'viem'

import { ACTION_ABI, V4RouterAction } from './actions.js'
import { ADDRESS_THIS, CONTRACT_BALANCE, MSG_SENDER, OPEN_DELTA, USE_RESOLVED_AMOUNT } from './constants.js'
import { MarginSdkError } from './errors.js'
import { validateAddress } from './market.js'
import { toUint128 } from './math.js'
import { type PoolKey } from './types.js'

/**
 * Universal Router route builders for the margin position swaps. `increasePosition`,
 * `decreasePosition`, and the `ROUTE_SWAP` plan action take a caller-built Universal Router
 * command plan (`routeCommands`/`routeInputs`) so liquidity can be sourced across v2/v3/v4; this
 * module builds the canonical single-pool v4 case — the direct replacement for the pre-UR API's
 * `poolKey` field. For multi-hop or cross-version routes, build the commands with the
 * universal-router-sdk instead; the margin router only requires that the route buys the exact
 * output, delivers it to the caller's MarginAccount, draws the input from the router (the
 * payer) via Permit2, and returns any unspent input to the router in the input currency.
 *
 * The ERC-20 pool shape is a byte-for-byte mirror of v4-periphery
 * `test/shared/MarginRouteHelpers.buildV4ExactOutRoute`. The native pool shape (one side of the
 * pool is ETH while the market token is WETH) wraps and unwraps inside the Universal Router so the
 * margin router still sees WETH on both ends.
 */

/** Universal Router `Commands.PERMIT2_TRANSFER_FROM`: pull a token from the UR's caller via Permit2. */
export const UR_COMMAND_PERMIT2_TRANSFER_FROM = 0x02

/** Universal Router `Commands.WRAP_ETH`: wrap the UR's ETH into WETH for a recipient. */
export const UR_COMMAND_WRAP_ETH = 0x0b

/** Universal Router `Commands.UNWRAP_WETH`: unwrap the UR's whole WETH balance to a recipient. */
export const UR_COMMAND_UNWRAP_WETH = 0x0c

/** Universal Router `Commands.V4_SWAP`: run an embedded v4 router actions plan. */
export const UR_COMMAND_V4_SWAP = 0x10

/**
 * Universal Router `Commands.RESOLVE` (2.3.0+): staticcall `resolver.resolveAmount(context)` and hold
 * the result for a later command whose amount field is {@link USE_RESOLVED_AMOUNT}.
 */
export const UR_COMMAND_RESOLVE = 0x15

/** `Dispatcher` input shape for `PERMIT2_TRANSFER_FROM`: `(token, recipient, uint160 amount)`. */
const PERMIT2_TRANSFER_FROM_ABI = [{ type: 'address' }, { type: 'address' }, { type: 'uint160' }] as const

/** `Dispatcher` input shape shared by `WRAP_ETH` (`recipient, amount`) and `UNWRAP_WETH` (`recipient, amountMin`). */
const RECIPIENT_AMOUNT_ABI = [{ type: 'address' }, { type: 'uint256' }] as const

/** `Dispatcher` input shape for `RESOLVE`: `(address resolver, bytes context)`. */
const RESOLVE_ABI = [{ type: 'address' }, { type: 'bytes' }] as const

/**
 * An execution-time amount for a Universal Router 2.3.0+ route. The router staticcalls
 * `resolver.resolveAmount(context)` (`IAmountResolver`) when the route runs; a resolver that
 * reverts, returns short data, or returns zero fails the route.
 */
export interface AmountResolution {
  /** The `IAmountResolver` contract to read. */
  resolver: Address
  /** Resolver-defined bytes baked into the route; each resolver documents its own encoding. */
  context: Hex
}

/** A Universal Router command plan, as the margin flows consume it. */
export interface UniversalRouterRoute {
  /** The packed command byte string (`routeCommands`). */
  commands: Hex
  /** The per-command ABI-encoded inputs (`routeInputs`). */
  inputs: Hex[]
}

/**
 * The exact output to buy: a fixed `amountOut`, or `resolveAmountOut` to fix it when the route runs
 * (Universal Router 2.3.0+, so a margin router that calls `executeNested`). The margin router still
 * asserts its own delivery floor
 * (`collateralToBuy` on an increase, `debtToRepay` or the live debt on a decrease), so a resolved
 * amount below that floor reverts the position call.
 */
export type ExactOutAmount =
  | {
      /** uint128. The exact output to buy (the router asserts the account received it). */
      amountOut: bigint
      resolveAmountOut?: undefined
    }
  | {
      amountOut?: undefined
      /** Resolve the exact output onchain: the route starts with a `RESOLVE` command. */
      resolveAmountOut: AmountResolution
    }

/** Inputs shared by the exact-output route builders. */
export type ExactOutRouteParams = ExactOutAmount & {
  poolKey: PoolKey
  /** The currency the route spends (the margin router flash-takes and funds it). Always an ERC-20. */
  input: Address
  /** The currency the route buys. Always an ERC-20. */
  output: Address
  /**
   * The PoolManager's current balance of `input` (read it with `poolManagerBalanceCall`). The margin
   * router flash-takes the route's input from the PoolManager and funds the route with
   * `min(cap, that balance)`. The ERC-20 route settles only what the swap spends, so it ignores this;
   * the native-pool route that sells WETH pulls its funding up front, so with this set it pulls the
   * balance instead of the cap when the balance is lower, rather than reverting on a pull the
   * router's allowance cannot cover. A swap that needs more than the PoolManager holds fails either
   * way. Read it close to sending: a lower balance at execution still reverts the pull.
   */
  poolManagerInputBalance?: bigint
  /** uint128. The route's inner input cap; pass the position call's `maxDebtIn`/`maxCollateralIn`. */
  amountInMaximum: bigint
  /** The bought output's destination: the caller's MarginAccount. */
  recipient: Address
  /** Optional per-hop price bound (X36 fixed-point). Zero (default) disables it. */
  minHopPriceX36?: bigint
  /** Optional hook data forwarded to the pool's hooks. */
  hookData?: Hex
}

/**
 * Builds the Universal Router command plan for a single v4 exact-output swap: buy `amountOut` of
 * `output` for at most `amountInMaximum` of `input` over `poolKey`, drawing the input from the
 * margin router (the Universal Router's caller) via Permit2 and delivering the output to
 * `recipient` — which MUST be the caller's MarginAccount (`getMarginAccountAddress` /
 * `predictMarginAccountAddress`).
 *
 * On an increase the input is the market's debt and the output its collateral (`amountOut ==
 * collateralToBuy`); on a decrease the input is the collateral and the output the debt
 * (`amountOut == debtToRepay`, or the accrual-buffered current debt on a full close). The binding
 * slippage cap is the position call's `maxDebtIn`/`maxCollateralIn` (the router's scoped Permit2
 * allowance); `amountInMaximum` is the route's own inner bound — pass the same value.
 *
 * A native pool (`poolKey.currency0 == address(0)`) needs `weth9` to map the pool's ETH side to
 * the market's WETH; the plan is then the one {@link buildV4NativePoolExactOutRoute} builds.
 */
export function buildV4ExactOutRoute(p: ExactOutRouteParams & { weth9?: Address }): UniversalRouterRoute {
  if (isAddressEqual(p.poolKey.currency0, zeroAddress)) {
    if (p.weth9 === undefined) {
      throw new MarginSdkError(
        'INVALID_INPUT',
        'poolKey is a native pool; pass weth9 (or call buildV4NativePoolExactOutRoute) to route the market WETH through it'
      )
    }
    return buildV4NativePoolExactOutRoute({ ...p, weth9: p.weth9 })
  }
  validateRouteParties(p)
  const inputIsZero = isAddressEqual(p.input, p.poolKey.currency0)
  const inputIsOne = isAddressEqual(p.input, p.poolKey.currency1)
  const outputIsZero = isAddressEqual(p.output, p.poolKey.currency0)
  const outputIsOne = isAddressEqual(p.output, p.poolKey.currency1)
  if (!((inputIsZero && outputIsOne) || (inputIsOne && outputIsZero))) {
    throw new MarginSdkError('MARKET_MISMATCH', 'input and output must be the two currencies of poolKey')
  }

  const amountOut = routeAmountOut(p)

  // The embedded v4 plan: exact-output swap, settle the input from the UR's caller (the margin
  // router, via Permit2), take the bought output to the account.
  return withResolution(p, {
    commands: numberToHex(UR_COMMAND_V4_SWAP, { size: 1 }),
    inputs: [
      encodeV4ExactOutSwap(p, amountOut, {
        zeroForOne: inputIsZero,
        settleCurrency: p.input,
        payerIsUser: true,
        takeCurrency: p.output,
        takeRecipient: p.recipient,
      }),
    ],
  })
}

/**
 * Builds the exact-output plan over a native v4 pool (`currency0 == address(0)`) for a market whose
 * token on that side is WETH. The margin router only moves WETH, so the plan wraps and unwraps
 * inside the Universal Router and keeps the route's postcondition: the output reaches the account
 * as WETH or the ERC-20, and unspent input returns to the margin router as WETH.
 *
 * Selling WETH (`input == weth9`): `PERMIT2_TRANSFER_FROM` pulls the whole cap from the margin
 * router into the Universal Router, `UNWRAP_WETH` turns it into ETH, the v4 plan settles the swap
 * from the Universal Router's own ETH balance and takes the output to the account, and
 * `WRAP_ETH(MSG_SENDER, CONTRACT_BALANCE)` wraps the change and returns it to the margin router.
 * The router would sweep change paid to the active account back, but not in an `execute` plan that
 * routes before `SET_ACCOUNT`, so the change always goes to `MSG_SENDER`.
 *
 * Buying WETH (`output == weth9`): the v4 plan settles the ERC-20 input from the margin router via
 * Permit2 and takes the bought ETH into the Universal Router, then `WRAP_ETH(recipient, amountOut)`
 * delivers it to the account as WETH.
 */
export function buildV4NativePoolExactOutRoute(p: ExactOutRouteParams & { weth9: Address }): UniversalRouterRoute {
  validateRouteParties(p)
  validateAddress(p.weth9, 'weth9')
  if (!isAddressEqual(p.poolKey.currency0, zeroAddress)) {
    throw new MarginSdkError('INVALID_INPUT', 'poolKey is not a native pool (currency0 must be the zero address)')
  }
  if (isAddressEqual(p.input, zeroAddress) || isAddressEqual(p.output, zeroAddress)) {
    throw new MarginSdkError(
      'MARKET_MISMATCH',
      'route input and output are market tokens; the WETH side is weth9, never address(0)'
    )
  }
  const sellsWeth = isAddressEqual(p.input, p.weth9) && isAddressEqual(p.output, p.poolKey.currency1)
  const buysWeth = isAddressEqual(p.output, p.weth9) && isAddressEqual(p.input, p.poolKey.currency1)
  if (!sellsWeth && !buysWeth) {
    throw new MarginSdkError('MARKET_MISMATCH', 'one of input/output must be weth9 and the other poolKey.currency1')
  }
  const amountOut = routeAmountOut(p)

  if (sellsWeth) {
    // PERMIT2_TRANSFER_FROM moves an exact amount, which the Universal Router would read as the
    // resolved amount if it equalled the sentinel; here it is the cap, so it must stay literal
    const amountInMaximum = toLiteralRouteAmount(p.amountInMaximum, 'amountInMaximum')
    const pull = clampToPoolManagerBalance(amountInMaximum, p.poolManagerInputBalance)
    return withResolution(p, {
      commands: concatHex([
        numberToHex(UR_COMMAND_PERMIT2_TRANSFER_FROM, { size: 1 }),
        numberToHex(UR_COMMAND_UNWRAP_WETH, { size: 1 }),
        numberToHex(UR_COMMAND_V4_SWAP, { size: 1 }),
        numberToHex(UR_COMMAND_WRAP_ETH, { size: 1 }),
      ]),
      inputs: [
        encodeAbiParameters(PERMIT2_TRANSFER_FROM_ABI, [p.weth9, ADDRESS_THIS, pull]),
        // the pull above already fixes the balance, so no unwrap minimum is asserted (the same bytes
        // as the periphery's fork-tested helper)
        encodeAbiParameters(RECIPIENT_AMOUNT_ABI, [ADDRESS_THIS, 0n]),
        encodeV4ExactOutSwap(p, amountOut, {
          zeroForOne: true,
          settleCurrency: zeroAddress,
          payerIsUser: false,
          takeCurrency: p.output,
          takeRecipient: p.recipient,
        }),
        encodeAbiParameters(RECIPIENT_AMOUNT_ABI, [MSG_SENDER, CONTRACT_BALANCE]),
      ],
    })
  }
  // WRAP_ETH's amount maps through the resolved register like the swap's, so a resolved route wraps
  // exactly what it bought
  return withResolution(p, {
    commands: concatHex([numberToHex(UR_COMMAND_V4_SWAP, { size: 1 }), numberToHex(UR_COMMAND_WRAP_ETH, { size: 1 })]),
    inputs: [
      encodeV4ExactOutSwap(p, amountOut, {
        zeroForOne: false,
        settleCurrency: p.input,
        payerIsUser: true,
        takeCurrency: zeroAddress,
        takeRecipient: ADDRESS_THIS,
      }),
      encodeAbiParameters(RECIPIENT_AMOUNT_ABI, [p.recipient, amountOut]),
    ],
  })
}

/** Encodes a Universal Router `RESOLVE` input: `abi.encode(resolver, context)`. */
export function encodeResolveInput(resolution: AmountResolution): Hex {
  validateAddress(resolution.resolver, 'resolver')
  if (isAddressEqual(resolution.resolver, zeroAddress)) {
    throw new MarginSdkError('INVALID_INPUT', 'resolver must be an IAmountResolver contract, not the zero address')
  }
  return encodeAbiParameters(RESOLVE_ABI, [resolution.resolver, resolution.context])
}

/**
 * Prepends a `RESOLVE` command to a Universal Router route, so the route's amount fields set to
 * {@link USE_RESOLVED_AMOUNT} read the resolver's result. For routes built outside this module (for
 * example with the universal-router-sdk); the builders here do it through `resolveAmountOut`.
 * Requires a Universal Router 2.3.0 or later, so only a margin router that calls `executeNested`
 * can run it.
 */
export function prependResolve(route: UniversalRouterRoute, resolution: AmountResolution): UniversalRouterRoute {
  return {
    commands: concatHex([numberToHex(UR_COMMAND_RESOLVE, { size: 1 }), route.commands]),
    inputs: [encodeResolveInput(resolution), ...route.inputs],
  }
}

/**
 * The amount an up-front `PERMIT2_TRANSFER_FROM` can pull: the margin router's Permit2 allowance to the
 * Universal Router is `min(cap, PoolManager balance of the input)`, so a larger pull reverts.
 */
function clampToPoolManagerBalance(cap: bigint, poolManagerBalance: bigint | undefined): bigint {
  if (poolManagerBalance === undefined) return cap
  if (poolManagerBalance <= 0n) {
    throw new MarginSdkError(
      'INVALID_AMOUNT',
      `the PoolManager holds ${poolManagerBalance} of the route input, so the margin router cannot fund the swap`
    )
  }
  return poolManagerBalance < cap ? poolManagerBalance : cap
}

/** The exact-output amount to encode: the sentinel when resolving onchain, else the literal amount. */
function routeAmountOut(p: ExactOutRouteParams): bigint {
  if (p.resolveAmountOut !== undefined) {
    if (p.amountOut !== undefined) {
      throw new MarginSdkError('INVALID_INPUT', 'pass amountOut or resolveAmountOut, not both')
    }
    return USE_RESOLVED_AMOUNT
  }
  if (p.amountOut === undefined) {
    throw new MarginSdkError('INVALID_INPUT', 'amountOut is required unless resolveAmountOut is set')
  }
  return toLiteralRouteAmount(p.amountOut, 'amountOut')
}

function withResolution(p: ExactOutRouteParams, route: UniversalRouterRoute): UniversalRouterRoute {
  return p.resolveAmountOut === undefined ? route : prependResolve(route, p.resolveAmountOut)
}

/**
 * A uint128 amount the Universal Router moves exactly. `type(uint128).max` is rejected: 2.3.0+ reads
 * it as {@link USE_RESOLVED_AMOUNT} and reverts `ResolvedAmountUnset` without a `RESOLVE`.
 */
function toLiteralRouteAmount(amount: bigint, label: string): bigint {
  const value = toUint128(amount, label)
  if (value === USE_RESOLVED_AMOUNT) {
    throw new MarginSdkError(
      'AMOUNT_OVERFLOW',
      `${label} is type(uint128).max, which Universal Router 2.3.0+ reads as USE_RESOLVED_AMOUNT; use resolveAmountOut for an execution-time amount`
    )
  }
  return value
}

function validateRouteParties(p: ExactOutRouteParams): void {
  validateAddress(p.input, 'input')
  validateAddress(p.output, 'output')
  validateAddress(p.recipient, 'recipient')
  if (isAddressEqual(p.recipient, zeroAddress)) {
    throw new MarginSdkError('INVALID_RECIPIENT', 'route recipient must be the MarginAccount, not the zero address')
  }
  // inside the Universal Router these sentinels resolve to the margin router or the Universal
  // Router itself, so the output would miss the account and the position call fails IncompleteFill
  if (isAddressEqual(p.recipient, MSG_SENDER) || isAddressEqual(p.recipient, ADDRESS_THIS)) {
    throw new MarginSdkError(
      'INVALID_RECIPIENT',
      'route recipient must be the literal MarginAccount address, not the MSG_SENDER/ADDRESS_THIS sentinel'
    )
  }
  if (p.amountInMaximum <= 0n) {
    throw new MarginSdkError(
      'SLIPPAGE_BOUND_REQUIRED',
      "amountInMaximum must be positive: pass the position call's maxDebtIn or maxCollateralIn"
    )
  }
}

/**
 * The `V4_SWAP` input: an embedded v4 router plan of `SWAP_EXACT_OUT_SINGLE`, `SETTLE`, `TAKE`.
 * `settleCurrency`/`payerIsUser` say who funds the swap (the margin router via Permit2, or the
 * Universal Router's own balance); `takeCurrency`/`takeRecipient` say where the output goes.
 */
function encodeV4ExactOutSwap(
  p: ExactOutRouteParams,
  amountOut: bigint,
  leg: {
    zeroForOne: boolean
    settleCurrency: Address
    payerIsUser: boolean
    takeCurrency: Address
    takeRecipient: Address
  }
): Hex {
  const v4Actions = concatHex([
    numberToHex(V4RouterAction.SWAP_EXACT_OUT_SINGLE, { size: 1 }),
    numberToHex(V4RouterAction.SETTLE, { size: 1 }),
    numberToHex(V4RouterAction.TAKE, { size: 1 }),
  ])
  const v4Params: Hex[] = [
    encodeAbiParameters(
      [...ACTION_ABI[V4RouterAction.SWAP_EXACT_OUT_SINGLE]],
      [
        {
          poolKey: p.poolKey,
          zeroForOne: leg.zeroForOne,
          amountOut,
          amountInMaximum: toUint128(p.amountInMaximum, 'amountInMaximum'),
          minHopPriceX36: p.minHopPriceX36 ?? 0n,
          hookData: p.hookData ?? '0x',
        },
      ]
    ),
    encodeAbiParameters([...ACTION_ABI[V4RouterAction.SETTLE]], [leg.settleCurrency, OPEN_DELTA, leg.payerIsUser]),
    encodeAbiParameters([...ACTION_ABI[V4RouterAction.TAKE]], [leg.takeCurrency, leg.takeRecipient, OPEN_DELTA]),
  ]
  return encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], [v4Actions, v4Params])
}
