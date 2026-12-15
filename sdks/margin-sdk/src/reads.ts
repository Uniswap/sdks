import {
  type Abi,
  type Address,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type PublicClient,
  erc20Abi,
} from 'viem'

import { LENDING_ADAPTER_ABI, MARGIN_ACCOUNT_ABI, MARGIN_ROUTER_ABI } from './abis.js'
import { type Market, type PositionData } from './types.js'

/**
 * Read layer. Every read is exposed two ways:
 *  - a pure `*Call` **descriptor** — `{ address, abi, functionName, args }` — that drops straight
 *    into wagmi `useReadContract(s)`, viem multicall, or any rpc client. The SDK never binds a
 *    transport.
 *  - an async helper that executes the descriptor against a viem `PublicClient`, for scripts and
 *    quick server-side use.
 *
 * The `ILendingAdapter` read surface is identical across the Morpho Blue, Aave v3, Aave v4, and
 * Compound v3 adapters, so the same read code works for any venue — only the adapter address
 * changes. All position amounts are interest-accrued.
 */

type ReadMutability = 'pure' | 'view'

/**
 * A framework-agnostic contract read descriptor, typed from the ABI: `functionName` is the literal
 * function and `args` its exact argument tuple, so the descriptor drops into viem `readContract`,
 * `multicall`, or wagmi `useReadContract(s)` without casts and the result type is inferred.
 */
export type ContractCall<
  TAbi extends Abi = Abi,
  TFunctionName extends ContractFunctionName<TAbi, ReadMutability> = ContractFunctionName<TAbi, ReadMutability>
> = {
  address: Address
  abi: TAbi
  functionName: TFunctionName
  args: ContractFunctionArgs<TAbi, ReadMutability, TFunctionName>
}

/** Execute a descriptor against a viem `PublicClient`. */
export async function readContract<T>(client: PublicClient, call: ContractCall): Promise<T> {
  return client.readContract(call as Parameters<PublicClient['readContract']>[0]) as Promise<T>
}

// ---------------------------------------------------------------------------
// Router: accounts
// ---------------------------------------------------------------------------

/** `router.accountOf(owner, subId)` — the deterministic MarginAccount address (deployed or not). */
export function accountOfCall(p: {
  marginRouter: Address
  owner: Address
  subId?: bigint
}): ContractCall<typeof MARGIN_ROUTER_ABI, 'accountOf'> {
  return {
    address: p.marginRouter,
    abi: MARGIN_ROUTER_ABI,
    functionName: 'accountOf',
    args: [p.owner, p.subId ?? 0n],
  }
}

/** Reads the MarginAccount address for `(owner, subId)`. Prefer `predictMarginAccountAddress` offchain. */
export async function getAccount(
  client: PublicClient,
  p: { marginRouter: Address; owner: Address; subId?: bigint }
): Promise<Address> {
  return readContract<Address>(client, accountOfCall(p))
}

// ---------------------------------------------------------------------------
// PoolManager: swap-input inventory
// ---------------------------------------------------------------------------

/**
 * `token.balanceOf(poolManager)`: the PoolManager's inventory of a market token. Every routed swap
 * flash-takes its input from the PoolManager, whichever pools the route trades through, and the
 * router funds at most this much, so it caps the swap input: the debt token on an open, the
 * collateral token on a decrease or close. A position whose close needs more collateral than the
 * PoolManager holds cannot close through `decreasePosition` in one call (delever in chunks, or
 * repay from the wallet with an `execute` plan). `poolManager` is `getMarginAddresses(chainId).poolManager`.
 */
export function poolManagerBalanceCall(p: {
  poolManager: Address
  token: Address
}): ContractCall<typeof erc20Abi, 'balanceOf'> {
  return { address: p.token, abi: erc20Abi, functionName: 'balanceOf', args: [p.poolManager] }
}

/** Reads the PoolManager's balance of `token` (see {@link poolManagerBalanceCall}). */
export async function getPoolManagerBalance(
  client: PublicClient,
  p: { poolManager: Address; token: Address }
): Promise<bigint> {
  return readContract<bigint>(client, poolManagerBalanceCall(p))
}

/** Whether the account at `address` has been deployed yet (positions can exist only after deploy). */
export async function isAccountDeployed(client: PublicClient, account: Address): Promise<boolean> {
  const code = await client.getCode({ address: account })
  return !!code && code !== '0x'
}

// ---------------------------------------------------------------------------
// Adapter: market support and position state
// ---------------------------------------------------------------------------

/**
 * `adapter.isSupportedMarket(market)` — whether the market is routable: the adapter decodes and
 * validates `market.data` itself (there is no onchain allowlist; market selection is permissionless).
 */
export function isSupportedMarketCall(p: {
  adapter: Address
  market: Market
}): ContractCall<typeof LENDING_ADAPTER_ABI, 'isSupportedMarket'> {
  return { address: p.adapter, abi: LENDING_ADAPTER_ABI, functionName: 'isSupportedMarket', args: [p.market] }
}

/** Reads whether the adapter routes `market`. */
export async function getIsSupportedMarket(
  client: PublicClient,
  p: { adapter: Address; market: Market }
): Promise<boolean> {
  return readContract<boolean>(client, isSupportedMarketCall(p))
}

/** `adapter.positionOf(account, market)` — (collateral, debt) amounts with accrued interest. */
export function positionOfCall(p: {
  adapter: Address
  account: Address
  market: Market
}): ContractCall<typeof LENDING_ADAPTER_ABI, 'positionOf'> {
  return { address: p.adapter, abi: LENDING_ADAPTER_ABI, functionName: 'positionOf', args: [p.account, p.market] }
}

/** `adapter.maxLtvWad(market)` — the market's maximum (liquidation) LTV (WAD, 1e18 == 100%). */
export function maxLtvCall(p: {
  adapter: Address
  market: Market
}): ContractCall<typeof LENDING_ADAPTER_ABI, 'maxLtvWad'> {
  return { address: p.adapter, abi: LENDING_ADAPTER_ABI, functionName: 'maxLtvWad', args: [p.market] }
}

/** `adapter.currentLtvWad(account, market)` — the position's current LTV (WAD). */
export function currentLtvCall(p: {
  adapter: Address
  account: Address
  market: Market
}): ContractCall<typeof LENDING_ADAPTER_ABI, 'currentLtvWad'> {
  return { address: p.adapter, abi: LENDING_ADAPTER_ABI, functionName: 'currentLtvWad', args: [p.account, p.market] }
}

/**
 * `adapter.describePosition(account, market)` — the consolidated snapshot: amounts, max/current
 * LTV, and health factor in one call.
 */
export function describePositionCall(p: {
  adapter: Address
  account: Address
  market: Market
}): ContractCall<typeof LENDING_ADAPTER_ABI, 'describePosition'> {
  return {
    address: p.adapter,
    abi: LENDING_ADAPTER_ABI,
    functionName: 'describePosition',
    args: [p.account, p.market],
  }
}

/**
 * Reads the consolidated position snapshot. Note for account-level venues (Aave v3/v4, Compound
 * v3): LTV and health factor are account-level, so keep one position per `(owner, subId)` — never
 * co-locate two markets of the same venue under one sub-account.
 */
export async function getPosition(
  client: PublicClient,
  p: { adapter: Address; account: Address; market: Market }
): Promise<PositionData> {
  return readContract<PositionData>(client, describePositionCall(p))
}

// ---------------------------------------------------------------------------
// Account views
// ---------------------------------------------------------------------------

/** `account.owner()` — the immutable owner baked into the clone bytecode. */
export function accountOwnerCall(account: Address): ContractCall<typeof MARGIN_ACCOUNT_ABI, 'owner'> {
  return { address: account, abi: MARGIN_ACCOUNT_ABI, functionName: 'owner', args: [] }
}

/** `account.manager()` — the immutable manager (the MarginRouter) baked into the clone bytecode. */
export function accountManagerCall(account: Address): ContractCall<typeof MARGIN_ACCOUNT_ABI, 'manager'> {
  return { address: account, abi: MARGIN_ACCOUNT_ABI, functionName: 'manager', args: [] }
}
