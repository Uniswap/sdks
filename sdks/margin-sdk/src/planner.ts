import { type Address, type Hex, concatHex, encodeAbiParameters, isAddressEqual, numberToHex, zeroAddress } from 'viem'

import { validateAccountRecipient } from './account.js'
import { ACCOUNT_SCOPED_ACTIONS, ACTION_ABI, MarginAction, type PlanAction, V4RouterAction } from './actions.js'
import { ADDRESS_THIS, CONTRACT_BALANCE, MSG_SENDER, OPEN_DELTA, WAD } from './constants.js'
import { MarginSdkError } from './errors.js'
import { validateAddress, validateMarket, validateUint256 } from './market.js'
import { type Market, type PathKey, type PoolKey } from './types.js'

/**
 * Router-level fund-out destinations must never be the zero address (tokens would burn or the call
 * reverts). These opcodes DO resolve the `MSG_SENDER`/`ADDRESS_THIS` sentinels through
 * `_mapRecipient`, so the sentinels are valid here — unlike the account-scoped fund-out actions,
 * which use {@link validateAccountRecipient}.
 */
function validateRecipient(to: Address, action: string): void {
  if (isAddressEqual(to, zeroAddress)) {
    throw new MarginSdkError('INVALID_RECIPIENT', `${action} recipient must not be the zero address`)
  }
}

/**
 * Builds the `unlockData` for `MarginRouter.execute`: an ordered plan of v4 routing and margin
 * actions run atomically in one PoolManager unlock. `finalize()` returns a {@link FinalizedPlan}:
 * the `unlockData` (`abi.encode(bytes actions, bytes[] params)`, where `actions` is the packed opcode
 * string and `params[i]` is the ABI-encoded parameters for `actions[i]`), bound to the router and
 * the native value the residual check assumed. Pass it to `executeCall` whole, so the plan runs on
 * that router with exactly that value.
 *
 * `execute` does no entry validation — the plan carries exactly the guardrails it encodes:
 * 1. Open each account-scoped section with {@link setAccount} (enforced by `finalize`).
 * 2. Encode swap bounds (`amountInMaximum` / `amountOutMinimum`), {@link assertAccountBalance}
 *    after an exact-output route, and {@link assertHealth} per touched (account, market) — after
 *    each account section, not once at the end.
 * 3. Net the router to zero: terminate with {@link sweep} for every currency the plan may leave
 *    on the router. Residual balances are claimable by the next caller. `finalize` enforces this
 *    for what the planner can see: native value sent with the call (`nativeValue`), typed account
 *    fund-outs, `take`/`takePortion` to the router, and `wrap`/`unwrap`. It refuses to encode the
 *    plan until a later action drains each (see {@link MarginPlannerOptions} and
 *    {@link FinalizeOptions}). It cannot see inside a {@link routeSwap} route or a raw
 *    {@link addAction}: a route must deliver its output to the account, never to the router.
 * 4. The adapter and market are the caller's choice: pass only adapters you have reviewed.
 *
 * ⚠️ Signing an `execute` plan is equivalent to handing over the sub-account: a malicious plan
 * can borrow to the market maximum and direct everything to an arbitrary address with no token
 * approval required. Never execute a plan built by an untrusted party.
 */
export class MarginPlanner {
  readonly actions: PlanAction[] = []
  readonly params: Hex[] = []
  private readonly marginRouter: Address
  private readonly weth9?: Address
  private readonly nativeValue: bigint
  /**
   * Currencies the plan has sent to the router and not yet drained, keyed by lowercase address.
   * `delta` is true while every deposit of the currency was an `OPEN_DELTA` borrow or withdrawal,
   * which a matching `settle(currency, OPEN_DELTA, false)` consumes exactly.
   */
  private readonly routerHeld = new Map<string, { currency: Address; delta: boolean; source: string }>()

  constructor(options: MarginPlannerOptions) {
    validateAddress(options?.marginRouter, 'marginRouter')
    this.marginRouter = options.marginRouter
    if (options.weth9 !== undefined) {
      validateAddress(options.weth9, 'weth9')
      this.weth9 = options.weth9
    }
    if (options.nativeValue !== undefined) {
      if (options.nativeValue < 0n) {
        throw new MarginSdkError('INVALID_AMOUNT', `nativeValue must be non-negative, got ${options.nativeValue}`)
      }
      // execute is payable and refunds nothing: value sent with the call sits on the router
      if (options.nativeValue > 0n) this.hold(zeroAddress, false, 'MSG_VALUE')
    }
    this.nativeValue = options.nativeValue ?? 0n
  }

  /**
   * Appends a raw action with pre-encoded params. Prefer the typed helpers below: a raw action is
   * invisible to the router-residual check in {@link finalize}, so a raw fund-out to the router
   * must be paired with an explicit {@link sweep}.
   */
  addAction(action: PlanAction, params: Hex): this {
    if (!(action in ACTION_ABI)) {
      throw new MarginSdkError('INVALID_PLAN', `unsupported action opcode: 0x${action.toString(16)}`)
    }
    this.actions.push(action)
    this.params.push(params)
    return this
  }

  private add(action: PlanAction, values: readonly unknown[]): this {
    return this.addAction(action, encodeAbiParameters([...ACTION_ABI[action]], values))
  }

  // -------------------------------------------------------------------------
  // Margin actions
  // -------------------------------------------------------------------------

  /** Binds the active account for subsequent account-scoped actions (deploys it if needed). */
  setAccount(subId: bigint): this {
    validateUint256(subId, 'subId')
    return this.add(MarginAction.SET_ACCOUNT, [subId])
  }

  /**
   * Moves `amount` of `currency` into the active account: pulled from the caller via Permit2
   * (`payerIsUser` true) or from the router's own balance (false). A zero amount reverts onchain
   * (no `OPEN_DELTA` sentinel here); `CONTRACT_BALANCE` is honored only on the router-balance
   * path; native currency is unsupported — wrap to WETH first.
   */
  pullToAccount(currency: Address, amount: bigint, payerIsUser: boolean): this {
    if (amount === 0n) {
      throw new MarginSdkError('INVALID_AMOUNT', 'PULL_TO_ACCOUNT rejects a zero amount (no OPEN_DELTA sentinel)')
    }
    if (amount === CONTRACT_BALANCE && payerIsUser) {
      throw new MarginSdkError('INVALID_AMOUNT', 'CONTRACT_BALANCE is only honored when pulling the router balance')
    }
    // pulling the router's entire balance into the account drains it
    if (!payerIsUser && amount === CONTRACT_BALANCE) this.drain(currency)
    return this.add(MarginAction.PULL_TO_ACCOUNT, [currency, amount, payerIsUser])
  }

  /**
   * Supplies `amount` of the market's collateral from the active account (0 == `OPEN_DELTA`, the
   * account's full collateral-token balance).
   */
  supplyCollateral(adapter: Address, market: Market, amount: bigint): this {
    return this.add(MarginAction.ACCOUNT_SUPPLY_COLLATERAL, [adapter, market, amount])
  }

  /**
   * Withdraws `amount` of the market's collateral from the active account's position to `to`
   * (the account constrains `to` to its manager — the router — or its owner).
   *
   * ⚠️ `amount` is NOT an `OPEN_DELTA`-means-everything sentinel here. Onchain, `OPEN_DELTA` (0)
   * resolves to the router's open delta owed to the PoolManager in the collateral currency — the
   * right amount inside a swap-bearing delever, but **zero** in a swap-free withdraw plan, which
   * would silently withdraw nothing. For a standalone withdraw read the live collateral with
   * `getPosition` and pass an explicit amount, or use {@link withdrawCollateralPlan}.
   */
  withdrawCollateral(adapter: Address, market: Market, amount: bigint, to: Address): this {
    validateAccountRecipient(to, 'ACCOUNT_WITHDRAW_COLLATERAL')
    this.trackAccountFundOut(market.collateral, amount, to, 'ACCOUNT_WITHDRAW_COLLATERAL')
    return this.add(MarginAction.ACCOUNT_WITHDRAW_COLLATERAL, [adapter, market, amount, to])
  }

  /** Borrows `amount` of the market's debt against the active account, delivered to `to`. */
  borrow(adapter: Address, market: Market, amount: bigint, to: Address): this {
    validateAccountRecipient(to, 'ACCOUNT_BORROW')
    this.trackAccountFundOut(market.debt, amount, to, 'ACCOUNT_BORROW')
    return this.add(MarginAction.ACCOUNT_BORROW, [adapter, market, amount, to])
  }

  /** Repays `amount` of the active account's debt (`type(uint256).max` == dust-free full repay). */
  repay(adapter: Address, market: Market, amount: bigint): this {
    return this.add(MarginAction.ACCOUNT_REPAY, [adapter, market, amount])
  }

  /** Sweeps `amount` of `currency` out of the active account to `to` (manager or owner only). */
  accountSweep(currency: Address, amount: bigint, to: Address): this {
    validateAccountRecipient(to, 'ACCOUNT_SWEEP')
    // an account sweep moves a fixed amount, never an open delta, so no settle can net it exactly
    this.trackAccountFundOut(currency, CONTRACT_BALANCE, to, 'ACCOUNT_SWEEP')
    return this.add(MarginAction.ACCOUNT_SWEEP, [currency, amount, to])
  }

  /** Asserts the active account's LTV in `market` is at most `maxLtv` (WAD; 0 skips the check). */
  assertHealth(adapter: Address, market: Market, maxLtv: bigint): this {
    return this.add(MarginAction.ASSERT_HEALTH, [adapter, market, maxLtv])
  }

  /**
   * Routes a swap through `universalRouter` (sourcing liquidity across v2/v3/v4) behind a
   * flash-take of up to `maxIn` of `input`: the router funds the Universal Router via a scoped
   * Permit2 allowance of exactly `maxIn`, runs the caller-built `commands`/`inputs` (which MUST
   * deliver the bought output to the active account and self-settle — see `buildV4ExactOutRoute`),
   * then settles the unspent take. Leaves the same net delta a native v4 swap would, so a
   * downstream borrow/settle nets via `OPEN_DELTA`. Follow with {@link assertAccountBalance} to
   * make an exact-output route all-or-nothing.
   */
  routeSwap(p: { universalRouter: Address; input: Address; maxIn: bigint; commands: Hex; inputs: Hex[] }): this {
    if (isAddressEqual(p.universalRouter, zeroAddress)) {
      throw new MarginSdkError(
        'UNIVERSAL_ROUTER_REQUIRED',
        'ROUTE_SWAP dispatches the swap to universalRouter; it must not be the zero address'
      )
    }
    if (p.maxIn <= 0n) {
      throw new MarginSdkError('SLIPPAGE_BOUND_REQUIRED', 'ROUTE_SWAP maxIn caps the flash-take and must be non-zero')
    }
    this.touchDelta(p.input)
    return this.add(MarginAction.ROUTE_SWAP, [p.universalRouter, p.input, p.maxIn, p.commands, p.inputs])
  }

  /**
   * Asserts the active account's wallet balance of `currency` is at least `minAmount`, reverting
   * `IncompleteFill` otherwise — used after {@link routeSwap} to catch an exact-output under-fill
   * before the position is built on it.
   */
  assertAccountBalance(currency: Address, minAmount: bigint): this {
    return this.add(MarginAction.ASSERT_ACCOUNT_BALANCE, [currency, minAmount])
  }

  // -------------------------------------------------------------------------
  // v4 routing actions
  // -------------------------------------------------------------------------

  swapExactInSingle(p: {
    poolKey: PoolKey
    zeroForOne: boolean
    amountIn: bigint
    amountOutMinimum: bigint
    minHopPriceX36?: bigint
    hookData?: Hex
  }): this {
    this.touchDelta(p.poolKey.currency0, p.poolKey.currency1)
    return this.add(V4RouterAction.SWAP_EXACT_IN_SINGLE, [
      {
        poolKey: p.poolKey,
        zeroForOne: p.zeroForOne,
        amountIn: p.amountIn,
        amountOutMinimum: p.amountOutMinimum,
        minHopPriceX36: p.minHopPriceX36 ?? 0n,
        hookData: p.hookData ?? '0x',
      },
    ])
  }

  swapExactOutSingle(p: {
    poolKey: PoolKey
    zeroForOne: boolean
    amountOut: bigint
    amountInMaximum: bigint
    minHopPriceX36?: bigint
    hookData?: Hex
  }): this {
    this.touchDelta(p.poolKey.currency0, p.poolKey.currency1)
    return this.add(V4RouterAction.SWAP_EXACT_OUT_SINGLE, [
      {
        poolKey: p.poolKey,
        zeroForOne: p.zeroForOne,
        amountOut: p.amountOut,
        amountInMaximum: p.amountInMaximum,
        minHopPriceX36: p.minHopPriceX36 ?? 0n,
        hookData: p.hookData ?? '0x',
      },
    ])
  }

  swapExactIn(p: {
    currencyIn: Address
    path: PathKey[]
    amountIn: bigint
    amountOutMinimum: bigint
    /** Per-hop price bounds; defaults to a zero (disabled) entry per hop. */
    minHopPriceX36?: bigint[]
  }): this {
    this.touchDelta(p.currencyIn, ...p.path.map((hop) => hop.intermediateCurrency))
    return this.add(V4RouterAction.SWAP_EXACT_IN, [
      {
        currencyIn: p.currencyIn,
        path: p.path,
        minHopPriceX36: p.minHopPriceX36 ?? p.path.map(() => 0n),
        amountIn: p.amountIn,
        amountOutMinimum: p.amountOutMinimum,
      },
    ])
  }

  swapExactOut(p: {
    currencyOut: Address
    path: PathKey[]
    amountOut: bigint
    amountInMaximum: bigint
    minHopPriceX36?: bigint[]
  }): this {
    this.touchDelta(p.currencyOut, ...p.path.map((hop) => hop.intermediateCurrency))
    return this.add(V4RouterAction.SWAP_EXACT_OUT, [
      {
        currencyOut: p.currencyOut,
        path: p.path,
        minHopPriceX36: p.minHopPriceX36 ?? p.path.map(() => 0n),
        amountOut: p.amountOut,
        amountInMaximum: p.amountInMaximum,
      },
    ])
  }

  /**
   * Pays `amount` of `currency` into the PoolManager (0 == `OPEN_DELTA` full debt). The router
   * paying exactly the open delta drains an `OPEN_DELTA` borrow or withdrawal to the router only
   * when no swap, settle or take in that currency ran between the two: anything that moves the open
   * delta in between makes the settle pay a different amount than the deposit delivered.
   */
  settle(currency: Address, amount: bigint, payerIsUser: boolean): this {
    // the router paying exactly the open delta consumes exactly what an OPEN_DELTA borrow or
    // withdrawal sent it; any fixed amount may leave a remainder, so it does not count as drained
    if (!payerIsUser && amount === OPEN_DELTA && this.routerHeld.get(currency.toLowerCase())?.delta) {
      this.drain(currency)
    } else {
      this.touchDelta(currency)
    }
    return this.add(V4RouterAction.SETTLE, [currency, amount, payerIsUser])
  }

  /** Settles the full open debt in `currency`, reverting if it exceeds `maxAmount`. */
  settleAll(currency: Address, maxAmount: bigint): this {
    this.touchDelta(currency)
    return this.add(V4RouterAction.SETTLE_ALL, [currency, maxAmount])
  }

  /** Takes `amount` of `currency` from the PoolManager to `recipient` (0 == full credit). */
  take(currency: Address, recipient: Address, amount: bigint): this {
    validateRecipient(recipient, 'TAKE')
    this.touchDelta(currency)
    if (this.isRouterLevelRecipient(recipient)) this.hold(currency, false, 'TAKE')
    return this.add(V4RouterAction.TAKE, [currency, recipient, amount])
  }

  /** Takes the full open credit in `currency`, reverting if it is below `minAmount`. */
  takeAll(currency: Address, minAmount: bigint): this {
    this.touchDelta(currency)
    return this.add(V4RouterAction.TAKE_ALL, [currency, minAmount])
  }

  /** Takes `bips` (out of 10_000) of the full credit in `currency` to `recipient`. */
  takePortion(currency: Address, recipient: Address, bips: bigint): this {
    validateRecipient(recipient, 'TAKE_PORTION')
    this.touchDelta(currency)
    if (this.isRouterLevelRecipient(recipient)) this.hold(currency, false, 'TAKE_PORTION')
    return this.add(V4RouterAction.TAKE_PORTION, [currency, recipient, bips])
  }

  /** Sweeps the router's entire balance of `currency` to `to` (use to net the router to zero). */
  sweep(currency: Address, to: Address): this {
    validateRecipient(to, 'SWEEP')
    if (this.isRouterLevelRecipient(to)) {
      throw new MarginSdkError('INVALID_RECIPIENT', 'SWEEP to the router itself leaves the balance on the router')
    }
    this.drain(currency)
    return this.add(V4RouterAction.SWEEP, [currency, to])
  }

  /**
   * Wraps `amount` of the router's native ETH to WETH (`CONTRACT_BALANCE` == entire balance,
   * `OPEN_DELTA` == exactly the open WETH debt). Requires the planner's `weth9`.
   */
  wrap(amount: bigint): this {
    const weth9 = this.requireWeth9('WRAP')
    // native value on the router becomes WETH on the router; an OPEN_DELTA wrap mints exactly the
    // WETH debt, which a delta-for-delta settle then consumes
    if (amount === CONTRACT_BALANCE) this.drain(zeroAddress)
    this.hold(weth9, amount === OPEN_DELTA, 'WRAP')
    return this.add(V4RouterAction.WRAP, [amount])
  }

  /**
   * Unwraps `amount` of the router's WETH to native ETH (`CONTRACT_BALANCE` == entire balance).
   * Requires the planner's `weth9`.
   */
  unwrap(amount: bigint): this {
    const weth9 = this.requireWeth9('UNWRAP')
    // WETH on the router becomes native value on the router
    if (amount === CONTRACT_BALANCE) this.drain(weth9)
    this.hold(zeroAddress, false, 'UNWRAP')
    return this.add(V4RouterAction.UNWRAP, [amount])
  }

  // -------------------------------------------------------------------------
  // Finalization
  // -------------------------------------------------------------------------

  /** The router-residual check must know the WETH9 a wrap or unwrap converts to or from. */
  private requireWeth9(action: string): Address {
    if (this.weth9 === undefined) {
      throw new MarginSdkError(
        'INVALID_PLAN',
        `${action} converts between native ETH and WETH on the router: construct the planner with { weth9 }`
      )
    }
    return this.weth9
  }

  /**
   * Records that `currency` may now sit on the router. A delta deposit stays settle-drainable only
   * while it is the sole deposit: two OPEN_DELTA deposits each resolve to the full open delta, so
   * one settle would pay for only one of them.
   */
  private hold(currency: Address, delta: boolean, source: string): void {
    const key = currency.toLowerCase()
    const held = this.routerHeld.get(key)
    this.routerHeld.set(key, { currency, delta: delta && held === undefined, source: held?.source ?? source })
  }

  /**
   * Records that an action moved the open pool delta in each currency, so a held `OPEN_DELTA`
   * deposit in it is no longer exactly what a later `OPEN_DELTA` settle pays.
   */
  private touchDelta(...currencies: Address[]): void {
    for (const currency of currencies) {
      const held = this.routerHeld.get(currency.toLowerCase())
      if (held) held.delta = false
    }
  }

  /** Records that the router's balance of `currency` has been drained. */
  private drain(currency: Address): void {
    this.routerHeld.delete(currency.toLowerCase())
  }

  /** Whether a router-level recipient (`TAKE`, `SWEEP`) is the router itself. */
  private isRouterLevelRecipient(to: Address): boolean {
    return isAddressEqual(to, ADDRESS_THIS) || isAddressEqual(to, this.marginRouter)
  }

  /**
   * An account fund-out goes to the owner or the router (the account rejects anyone else). The plan
   * is bound to `marginRouter` (see {@link finalize}), so on the router it runs on any recipient that
   * is not this router is the owner: a different router is not the account's manager and reverts
   * `ReceiverNotAllowed`.
   */
  private trackAccountFundOut(currency: Address, amount: bigint, to: Address, source: string): void {
    if (!isAddressEqual(to, this.marginRouter)) return
    this.hold(currency, amount === OPEN_DELTA, source)
  }

  /**
   * Encodes the plan as `execute` `unlockData` (`abi.encode(bytes actions, bytes[] params)`) and binds
   * it to the router and native value the residual check assumed: pass the result to `executeCall`
   * whole rather than re-entering either. Rejects empty plans, plans that run an account-scoped action before any `SET_ACCOUNT` (which
   * would revert `NoActiveAccount` onchain), and plans that leave a currency on the router: any
   * balance left there after `execute` is claimable by the next caller. Drain each currency with
   * {@link sweep} (or consume it with `pullToAccount(currency, CONTRACT_BALANCE, false)` or a
   * delta-for-delta `settle`), or pass `allowRouterResidual` when a later transaction will.
   */
  finalize(options: FinalizeOptions = {}): FinalizedPlan {
    if (this.actions.length === 0) {
      throw new MarginSdkError('INVALID_PLAN', 'cannot finalize an empty plan')
    }
    let accountSet = false
    for (const action of this.actions) {
      if (action === MarginAction.SET_ACCOUNT) accountSet = true
      else if (!accountSet && ACCOUNT_SCOPED_ACTIONS.has(action)) {
        throw new MarginSdkError(
          'INVALID_PLAN',
          `action 0x${action.toString(16)} is account-scoped: open the section with setAccount(subId)`
        )
      }
    }
    if (!options.allowRouterResidual && this.routerHeld.size > 0) {
      const list = [...this.routerHeld.values()].map((h) => `${h.currency} (from ${h.source})`).join(', ')
      throw new MarginSdkError(
        'ROUTER_RESIDUAL',
        `the plan leaves ${list} on the router, where the next caller can claim it. Terminate with ` +
          `sweep(currency, MSG_SENDER) for each.`
      )
    }
    const packedActions = concatHex(this.actions.map((a) => numberToHex(a, { size: 1 })))
    return {
      marginRouter: this.marginRouter,
      unlockData: encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], [packedActions, this.params]),
      value: this.nativeValue,
    }
  }
}

/** Options for {@link MarginPlanner}. */
export interface MarginPlannerOptions {
  /**
   * The MarginRouter the plan will run on. Lets the planner tell an account fund-out to the owner
   * (which leaves nothing on the router) from one to the router (which must be swept). `finalize`
   * binds the plan to it, so `executeCall` sends the plan to this router and no other.
   */
  marginRouter: Address
  /** The router's WETH9, so `wrap`/`unwrap` can track the currency they convert. Required by both. */
  weth9?: Address
  /**
   * The native value to send with this plan (default 0). `finalize` returns it as the plan's `value`,
   * which `executeCall` sends. `execute` is payable and refunds nothing, so a positive value counts as
   * native ETH on the router until a `wrap(CONTRACT_BALANCE)`, a `sweep(zeroAddress, ...)`, or a
   * native pull consumes it.
   */
  nativeValue?: bigint
}

/**
 * A finalized `execute` plan: the `unlockData` together with the router and native value the
 * router-residual check assumed. Spread it into `executeCall` (`executeCall({ ...plan, deadline })`)
 * so neither can drift from what was checked.
 */
export interface FinalizedPlan {
  /** The MarginRouter the plan was checked against and must run on. */
  marginRouter: Address
  /** `abi.encode(bytes actions, bytes[] params)`, the `execute` argument. */
  unlockData: Hex
  /** The native value to send with `execute` (the planner's `nativeValue`, 0 when none). */
  value: bigint
}

/** Options for {@link MarginPlanner.finalize}. */
export interface FinalizeOptions {
  /**
   * Skip the router-residual check. Only for plans whose router balance is drained by a later
   * action in the same transaction (for example a multicall): a balance left after `execute`
   * returns is claimable by anyone.
   */
  allowRouterResidual?: boolean
}

// ---------------------------------------------------------------------------
// Curated plans
// ---------------------------------------------------------------------------

/** Parameters for {@link withdrawCollateralPlan}. */
export interface WithdrawCollateralPlanParams {
  /** The MarginRouter the plan runs on (the account's manager). */
  marginRouter: Address
  /** The lending adapter the position was opened with. */
  adapter: Address
  /** The (collateral, debt) pair to withdraw from. */
  market: Market
  /**
   * The exact collateral to withdraw, in the collateral token's native decimals. Must be positive:
   * there is no full-balance sentinel on this action (see {@link MarginPlanner.withdrawCollateral}).
   * Derive it from a live `getPosition` read.
   */
  amount: bigint
  /**
   * The recipient: the account's owner. The account reverts `ReceiverNotAllowed` for anyone but
   * the owner or the MarginRouter, and the `MSG_SENDER`/`ADDRESS_THIS` sentinels are not resolved
   * for account-scoped actions. The plan always ends with a `SWEEP` of the collateral to the
   * caller, so a router recipient is forwarded rather than stranded, but the owner is the direct
   * path.
   */
  to: Address
  /**
   * The maximum LTV the position may have afterwards (WAD; 1e18 == 100%). **Mandatory here.**
   * Withdrawing collateral raises LTV, and the underlying `ASSERT_HEALTH` opcode treats zero as
   * "skip", so a zero bound would let a single transaction walk the position to the liquidation
   * edge without reverting. Must sit strictly below 1e18: a bound at or above 100% can never bind.
   * Size it from `maxLtv` on a `getPosition` read.
   */
  maxLtvAfter: bigint
  /** Sub-account index identifying which MarginAccount to withdraw from. Default 0. */
  subId?: bigint
}

/**
 * Builds the `unlockData` for a swap-free collateral withdrawal — reducing a position's collateral
 * without touching its debt.
 *
 * The router has no curated `withdrawCollateral` entry point (its only write entry points are
 * `increasePosition`, `decreasePosition`, `addCollateral`, and `execute`), so this composes the
 * `IMarginAccount.withdrawCollateral` primitive into a minimal `execute` plan and closes the three
 * footguns of hand-rolling it: the non-sentinel recipient, the explicit amount, and the mandatory
 * health bound. It ends with a `SWEEP` of the collateral to the caller so nothing can be left on
 * the router (a no-op when the owner received it directly). Spread the result into `executeCall`.
 *
 * To exit as native ETH from a WETH-collateral market, build the plan with
 * `new MarginPlanner({ marginRouter, weth9 })`: withdraw to the router, `unwrap(CONTRACT_BALANCE)`,
 * then `sweep(zeroAddress, MSG_SENDER)`.
 *
 * @example
 * ```ts
 * const position = await getPosition(client, { adapter, account, market })
 * const plan = withdrawCollateralPlan({
 *   marginRouter,
 *   adapter,
 *   market,
 *   amount: position.collateralAmount / 4n,
 *   to: owner,
 *   maxLtvAfter: (position.maxLtv * 80n) / 100n, // keep 20% headroom under liquidation
 * })
 * await walletClient.writeContract(executeCall({ ...plan, deadline }))
 * ```
 */
export function withdrawCollateralPlan(params: WithdrawCollateralPlanParams): FinalizedPlan {
  validateMarket(params.market)
  if (params.amount <= 0n) {
    throw new MarginSdkError(
      'INVALID_AMOUNT',
      'amount must be positive: ACCOUNT_WITHDRAW_COLLATERAL has no full-balance sentinel, and a zero ' +
        'amount resolves to the (empty) pool delta in a swap-free plan, withdrawing nothing'
    )
  }
  if (params.maxLtvAfter <= 0n) {
    throw new MarginSdkError(
      'LTV_BOUND_REQUIRED',
      'maxLtvAfter is mandatory for a withdrawal: withdrawing collateral raises LTV, and ASSERT_HEALTH ' +
        'skips a zero bound, so the withdrawal would be unbounded against liquidation'
    )
  }
  if (params.maxLtvAfter >= WAD) {
    throw new MarginSdkError(
      'INEFFECTIVE_LTV_BOUND',
      `maxLtvAfter must sit strictly below 100% (1e18) to be able to bind, got ${params.maxLtvAfter}`
    )
  }
  return new MarginPlanner({ marginRouter: params.marginRouter })
    .setAccount(params.subId ?? 0n)
    .withdrawCollateral(params.adapter, params.market, params.amount, params.to)
    .assertHealth(params.adapter, params.market, params.maxLtvAfter)
    .sweep(params.market.collateral, MSG_SENDER)
    .finalize()
}
