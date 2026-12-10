import { type Address, type PublicClient, isAddress, isAddressEqual, zeroAddress } from 'viem'

import {
  AAVE_LENDING_ADAPTER_ABI,
  AAVE_V3_DATA_PROVIDER_ABI,
  AAVE_V4_LENDING_ADAPTER_ABI,
  AAVE_V4_SPOKE_RESERVES_ABI,
  COMPOUND_V3_COMET_ASSETS_ABI,
  COMPOUND_V3_LENDING_ADAPTER_ABI,
} from './abis.js'
import { type LendingVenue, type MarginAddresses } from './addresses.js'
import { MarginSdkError } from './errors.js'
import { EMPTY_MARKET_DATA, encodeAaveV4MarketData, encodeMorphoMarketData } from './market.js'
import { type Market } from './types.js'

/**
 * Market discovery: enumerates the markets each lending venue actually supports, independent of
 * the expected-cost ranking in `selection.ts` (which prices a caller-supplied `MarketCandidate`
 * snapshot rather than discovering one). Aave v3, SparkLend, Aave v4, and Compound v3 are discovered onchain
 * from their own reserve/asset lists; Morpho Blue has no onchain market registry (anyone can
 * permissionlessly create one with an arbitrary oracle/irm), so it is discovered from Morpho's
 * public API instead.
 *
 * Discovery returns the pairs each venue currently lists as usable, after the cheap gates below;
 * it does not prove a position will open. Venue-level limits it does not model (supply and borrow
 * cap headroom on Aave, borrow caps and liquidity everywhere, siloed borrowing) are left to
 * `isSupportedMarket` and to simulating the position call.
 */

export interface DiscoveredMarket {
  venue: LendingVenue
  adapter: Address
  market: Market
}

export interface MarketDiscoveryFilter {
  /** Restrict to markets with this exact collateral token. */
  collateralToken?: Address
  /** Restrict to markets with this exact debt token. */
  debtToken?: Address
}

function marketPasses(collateral: Address, debt: Address, filter?: MarketDiscoveryFilter): boolean {
  if (filter?.collateralToken && !isAddressEqual(collateral, filter.collateralToken)) return false
  if (filter?.debtToken && !isAddressEqual(debt, filter.debtToken)) return false
  return true
}

// ---------------------------------------------------------------------------
// Aave v3: any reserve can sit on either side of a market. Discovery enumerates every reserve via
// the adapter's own data provider and gates on the flags that decide whether a new position can
// open (active, not frozen, not paused, and collateral- or borrow-enabled).
// ---------------------------------------------------------------------------

/**
 * Discovers the (collateral, debt) pairs the Aave v3 adapter lists as usable, by enumerating all
 * Aave reserves through the data provider the adapter itself resolves (`adapter.dataProvider()`).
 * Both sides must be active, unfrozen, and unpaused. Collateral must also have a nonzero LTV
 * (`usageAsCollateralEnabled` only reflects a nonzero liquidation threshold, so an LTV-0 asset
 * being phased out cannot back a new borrow) and no debt ceiling (isolation-mode collateral can
 * only borrow isolation-enabled assets up to that ceiling, which discovery does not model). Debt
 * must be borrow-enabled. `market.data` is always empty: Aave v3 has one market per asset pair,
 * fully determined by the Pool the adapter is bound to.
 */
export async function discoverAaveV3Markets(
  client: PublicClient,
  adapter: Address,
  filter?: MarketDiscoveryFilter
): Promise<DiscoveredMarket[]> {
  return discoverAaveV3StyleMarkets(client, adapter, 'aaveV3', filter)
}

/**
 * Discovers the (collateral, debt) pairs the SparkLend adapter lists as usable. SparkLend is an Aave v3
 * fork and its adapter is the `AaveLendingAdapter` bound to Spark's PoolAddressesProvider, so this
 * is Aave v3 discovery over Spark's data provider (same `getAllReservesTokens` and ten-output
 * `getReserveConfigurationData`, verified against the live mainnet deployment), tagged `sparkLend`.
 * Spark's stablecoins are borrow-only, so they appear only on the debt side.
 */
export async function discoverSparkLendMarkets(
  client: PublicClient,
  adapter: Address,
  filter?: MarketDiscoveryFilter
): Promise<DiscoveredMarket[]> {
  return discoverAaveV3StyleMarkets(client, adapter, 'sparkLend', filter)
}

async function discoverAaveV3StyleMarkets(
  client: PublicClient,
  adapter: Address,
  venue: 'aaveV3' | 'sparkLend',
  filter?: MarketDiscoveryFilter
): Promise<DiscoveredMarket[]> {
  const dataProvider = await client.readContract({
    address: adapter,
    abi: AAVE_LENDING_ADAPTER_ABI,
    functionName: 'dataProvider',
  })
  const tokens = await client.readContract({
    address: dataProvider,
    abi: AAVE_V3_DATA_PROVIDER_ABI,
    functionName: 'getAllReservesTokens',
  })
  const call = <F extends 'getReserveConfigurationData' | 'getPaused' | 'getDebtCeiling'>(functionName: F) =>
    tokens.map(
      (t) => ({ address: dataProvider, abi: AAVE_V3_DATA_PROVIDER_ABI, functionName, args: [t.tokenAddress] } as const)
    )
  const [configs, paused, debtCeilings] = await Promise.all([
    client.multicall({ contracts: call('getReserveConfigurationData'), allowFailure: false }),
    client.multicall({ contracts: call('getPaused'), allowFailure: false }),
    client.multicall({ contracts: call('getDebtCeiling'), allowFailure: false }),
  ])

  // getReserveConfigurationData has ten separate top-level outputs (not one struct), so viem
  // decodes it as a positional tuple: [decimals, ltv, liquidationThreshold, liquidationBonus,
  // reserveFactor, usageAsCollateralEnabled, borrowingEnabled, stableBorrowRateEnabled, isActive,
  // isFrozen] — verified against the live mainnet DataProvider.
  const collateralEligible: Address[] = []
  const debtEligible: Address[] = []
  tokens.forEach((token, i) => {
    const [, ltv, , , , usageAsCollateralEnabled, borrowingEnabled, , isActive, isFrozen] = configs[i]
    const usable = isActive && !isFrozen && !paused[i]
    if (usable && usageAsCollateralEnabled && ltv > 0n && debtCeilings[i] === 0n) {
      collateralEligible.push(token.tokenAddress)
    }
    if (usable && borrowingEnabled) debtEligible.push(token.tokenAddress)
  })

  const out: DiscoveredMarket[] = []
  for (const collateral of collateralEligible) {
    for (const debt of debtEligible) {
      if (isAddressEqual(collateral, debt)) continue
      if (!marketPasses(collateral, debt, filter)) continue
      out.push({ venue, adapter, market: { collateral, debt, data: EMPTY_MARKET_DATA } })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Aave v4: reserves are keyed by a dense `reserveId` sequence starting at 0, bounded by the
// Spoke's `getReserveCount`; an unused id reverts `ReserveNotListed` (verified onchain), so
// discovery scans every id below the count and keeps only the ones that resolved.
// ---------------------------------------------------------------------------

/**
 * The most reserve ids {@link discoverAaveV4Markets} scans when `opts.maxReserveId` is not set: a
 * guard on the multicall size, far above any live Spoke (15 reserves on mainnet in 2026-12).
 */
export const AAVE_V4_DEFAULT_MAX_RESERVE_ID = 256

/**
 * Discovers the (collateral, debt) reserve pairs the Aave v4 adapter lists as usable, by scanning
 * every reserve id the Spoke the adapter is bound to (`adapter.spoke()`) reports and keeping pairs where
 * both reserves are unpaused/unfrozen, the collateral side has a nonzero collateral factor, and
 * the debt side is borrowable. `market.data` encodes `(collateralReserveId, debtReserveId)`.
 */
export async function discoverAaveV4Markets(
  client: PublicClient,
  adapter: Address,
  filter?: MarketDiscoveryFilter,
  opts?: { maxReserveId?: number }
): Promise<DiscoveredMarket[]> {
  const spoke = await client.readContract({
    address: adapter,
    abi: AAVE_V4_LENDING_ADAPTER_ABI,
    functionName: 'spoke',
  })
  const reserveCount = await client.readContract({
    address: spoke,
    abi: AAVE_V4_SPOKE_RESERVES_ABI,
    functionName: 'getReserveCount',
  })
  const limit = opts?.maxReserveId ?? AAVE_V4_DEFAULT_MAX_RESERVE_ID
  if (reserveCount > BigInt(limit)) {
    // a silently partial list reads as complete: refuse rather than truncate
    throw new MarginSdkError(
      'DISCOVERY_FAILED',
      `aaveV4: the Spoke lists ${reserveCount} reserves, above the scan limit ${limit}; raise maxReserveId`
    )
  }

  const reserveResults = await client.multicall({
    contracts: Array.from(
      { length: Number(reserveCount) },
      (_, id) =>
        ({
          address: spoke,
          abi: AAVE_V4_SPOKE_RESERVES_ABI,
          functionName: 'getReserve',
          args: [BigInt(id)],
        } as const)
    ),
    allowFailure: true,
  })

  const liveIds = reserveResults
    .map((r, id) => (r.status === 'success' && !isAddressEqual(r.result.underlying, zeroAddress) ? id : -1))
    .filter((id) => id >= 0)
  if (liveIds.length === 0) return []

  const underlyingOf = (id: number): Address => {
    const r = reserveResults[id]
    if (r.status !== 'success') throw new Error(`unreachable: reserve ${id} was not live`)
    return r.result.underlying
  }
  const dynamicConfigKeyOf = (id: number): number => {
    const r = reserveResults[id]
    if (r.status !== 'success') throw new Error(`unreachable: reserve ${id} was not live`)
    return r.result.dynamicConfigKey
  }

  const [configResults, dynamicResults] = await Promise.all([
    client.multicall({
      contracts: liveIds.map(
        (id) =>
          ({
            address: spoke,
            abi: AAVE_V4_SPOKE_RESERVES_ABI,
            functionName: 'getReserveConfig',
            args: [BigInt(id)],
          } as const)
      ),
      allowFailure: false,
    }),
    client.multicall({
      contracts: liveIds.map(
        (id) =>
          ({
            address: spoke,
            abi: AAVE_V4_SPOKE_RESERVES_ABI,
            functionName: 'getDynamicReserveConfig',
            args: [BigInt(id), dynamicConfigKeyOf(id)],
          } as const)
      ),
      allowFailure: false,
    }),
  ])

  const collateralEligible: number[] = []
  const debtEligible: number[] = []
  liveIds.forEach((id, i) => {
    const config = configResults[i]
    const dynamic = dynamicResults[i]
    const usable = !config.paused && !config.frozen
    if (usable && dynamic.collateralFactor > 0) collateralEligible.push(id)
    if (usable && config.borrowable) debtEligible.push(id)
  })

  const out: DiscoveredMarket[] = []
  for (const collateralReserveId of collateralEligible) {
    for (const debtReserveId of debtEligible) {
      if (collateralReserveId === debtReserveId) continue
      const collateral = underlyingOf(collateralReserveId)
      const debt = underlyingOf(debtReserveId)
      if (!marketPasses(collateral, debt, filter)) continue
      out.push({
        venue: 'aaveV4',
        adapter,
        market: {
          collateral,
          debt,
          data: encodeAaveV4MarketData({
            collateralReserveId: BigInt(collateralReserveId),
            debtReserveId: BigInt(debtReserveId),
          }),
        },
      })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Compound v3: single-base-asset Comet. Debt is fixed to the Comet's base token; collateral
// options are the Comet's registered asset list.
// ---------------------------------------------------------------------------

/**
 * Discovers the (collateral, debt) pairs the Compound v3 adapter lists as usable. The debt side is
 * always the Comet's base token (`adapter.baseToken()`); collateral options are the Comet's
 * registered assets (`numAssets()` / `getAssetInfo(i)`, read from `adapter.comet()`). Returns
 * nothing while the Comet pauses supply or withdraw (borrowing is a base-token withdraw), and
 * skips assets with a zero borrow collateral factor or no supply-cap headroom. `market.data` is
 * always empty: Compound v3 has one market per Comet, fully determined by the Comet address.
 */
export async function discoverCompoundV3Markets(
  client: PublicClient,
  adapter: Address,
  filter?: MarketDiscoveryFilter
): Promise<DiscoveredMarket[]> {
  const [comet, debt] = await Promise.all([
    client.readContract({ address: adapter, abi: COMPOUND_V3_LENDING_ADAPTER_ABI, functionName: 'comet' }),
    client.readContract({ address: adapter, abi: COMPOUND_V3_LENDING_ADAPTER_ABI, functionName: 'baseToken' }),
  ])
  if (filter?.debtToken && !isAddressEqual(debt, filter.debtToken)) return []

  const [numAssets, supplyPaused, withdrawPaused] = await Promise.all([
    client.readContract({ address: comet, abi: COMPOUND_V3_COMET_ASSETS_ABI, functionName: 'numAssets' }),
    client.readContract({ address: comet, abi: COMPOUND_V3_COMET_ASSETS_ABI, functionName: 'isSupplyPaused' }),
    client.readContract({ address: comet, abi: COMPOUND_V3_COMET_ASSETS_ABI, functionName: 'isWithdrawPaused' }),
  ])
  if (supplyPaused || withdrawPaused) return []
  const assets = await client.multicall({
    contracts: Array.from(
      { length: numAssets },
      (_, i) =>
        ({ address: comet, abi: COMPOUND_V3_COMET_ASSETS_ABI, functionName: 'getAssetInfo', args: [i] } as const)
    ),
    allowFailure: false,
  })
  const totals = await client.multicall({
    contracts: assets.map(
      (info) =>
        ({
          address: comet,
          abi: COMPOUND_V3_COMET_ASSETS_ABI,
          functionName: 'totalsCollateral',
          args: [info.asset],
        } as const)
    ),
    allowFailure: false,
  })

  const out: DiscoveredMarket[] = []
  assets.forEach((info, i) => {
    if (info.borrowCollateralFactor === 0n) return
    const [totalSupplyAsset] = totals[i]
    if (totalSupplyAsset >= info.supplyCap) return
    if (!marketPasses(info.asset, debt, filter)) return
    out.push({ venue: 'compoundV3', adapter, market: { collateral: info.asset, debt, data: EMPTY_MARKET_DATA } })
  })
  return out
}

// ---------------------------------------------------------------------------
// Morpho Blue: no onchain market registry (anyone can permissionlessly create a market with an
// arbitrary oracle/irm), so discovery queries Morpho's public API instead of the chain.
// ---------------------------------------------------------------------------

export interface MorphoMarketFilter extends MarketDiscoveryFilter {
  /**
   * Restrict to markets Morpho's own curation shows in its app (the `listed` flag). Default true:
   * Blue markets are permissionless, so an unlisted market can carry an arbitrary or broken oracle
   * (verified: the API has returned unlisted markets with a zero IRM address). Pass false for the
   * full permissionless universe.
   */
  listedOnly?: boolean
  /** Overrides the Morpho API base URL (e.g. a self-hosted mirror). Default `https://api.morpho.org`. */
  apiUrl?: string
  /** Per-request timeout in milliseconds. Default 10_000. Ignored when `signal` is set. */
  timeoutMs?: number
  /** Aborts the requests (replaces the default timeout). */
  signal?: AbortSignal
}

/** Morpho discovery's result: the markets, and whether pagination stopped before the last page. */
export interface MorphoDiscoveryResult {
  markets: DiscoveredMarket[]
  /**
   * True when the API still had pages after `MORPHO_MAX_PAGES`: the list is incomplete. Narrow the
   * query with `collateralToken`/`debtToken` to get a complete answer.
   */
  truncated: boolean
}

const MORPHO_DEFAULT_API_URL = 'https://api.morpho.org'
const MORPHO_PAGE_LIMIT = 100
/** Caps pagination for an unfiltered query; narrow with `collateralToken`/`debtToken` instead of raising this. */
export const MORPHO_MAX_PAGES = 20
const MORPHO_DEFAULT_TIMEOUT_MS = 10_000

interface MorphoRestMarket {
  loan_token: Address
  collateral_token: Address
  oracle_address: Address
  irm_address: Address
  lltv_wad: string
}

interface MorphoRestMarketsResponse {
  data: MorphoRestMarket[]
  cursor: string | null
}

function discoveryFailed(message: string): MarginSdkError {
  return new MarginSdkError('DISCOVERY_FAILED', `Morpho API: ${message}`)
}

/** Validates the response shape at the API boundary, so a malformed body fails with a clear error. */
function parseMorphoResponse(body: unknown): MorphoRestMarketsResponse {
  if (typeof body !== 'object' || body === null || !Array.isArray((body as { data?: unknown }).data)) {
    throw discoveryFailed('response has no data array')
  }
  const { data, cursor } = body as { data: unknown[]; cursor?: unknown }
  if (cursor !== undefined && cursor !== null && typeof cursor !== 'string') {
    throw discoveryFailed('response cursor is not a string')
  }
  data.forEach((entry, i) => {
    const m = entry as Partial<Record<keyof MorphoRestMarket, unknown>>
    for (const field of ['loan_token', 'collateral_token', 'oracle_address', 'irm_address'] as const) {
      if (typeof m?.[field] !== 'string' || !isAddress(m[field] as string, { strict: false })) {
        throw discoveryFailed(`market ${i} has an invalid ${field}`)
      }
    }
    if (typeof m.lltv_wad !== 'string' || !/^\d+$/.test(m.lltv_wad)) {
      throw discoveryFailed(`market ${i} has an invalid lltv_wad`)
    }
  })
  return { data: data as MorphoRestMarket[], cursor: (cursor as string | null | undefined) ?? null }
}

/** An idle Morpho market (no collateral, oracle, or LLTV) can never back a borrow. */
function isIdleMorphoMarket(m: MorphoRestMarket): boolean {
  return (
    isAddressEqual(m.collateral_token, zeroAddress) ||
    isAddressEqual(m.oracle_address, zeroAddress) ||
    BigInt(m.lltv_wad) === 0n
  )
}

/**
 * Discovers Morpho Blue markets via Morpho's public REST API (`GET /v1/blue/markets`), the
 * documented default over its GraphQL counterpart. `market.data` encodes `(oracle, irm, lltv)`.
 * Idle markets (zero collateral, oracle, or LLTV) are skipped. Each request times out after
 * `timeoutMs`; network failures, non-2xx responses, and malformed bodies throw
 * `DISCOVERY_FAILED`. `truncated` reports a result cut off at {@link MORPHO_MAX_PAGES}.
 */
export async function discoverMorphoMarkets(
  chainId: number,
  adapter: Address,
  filter?: MorphoMarketFilter
): Promise<MorphoDiscoveryResult> {
  const baseUrl = filter?.apiUrl ?? MORPHO_DEFAULT_API_URL
  const listedOnly = filter?.listedOnly ?? true

  const out: DiscoveredMarket[] = []
  let cursor: string | undefined
  for (let page = 0; page < MORPHO_MAX_PAGES; page++) {
    const params = new URLSearchParams({ chain_id: String(chainId), limit: String(MORPHO_PAGE_LIMIT) })
    if (listedOnly) params.set('listed', 'true')
    // The API's two token filters take different shapes: collateral_token is a bare address
    // (chain_id supplies the chain), loan_token must be the combined `<chain_id>:<address>`
    // selector even when chain_id is also present — both verified live against api.morpho.org.
    if (filter?.collateralToken) params.set('collateral_token', filter.collateralToken)
    if (filter?.debtToken) params.set('loan_token', `${chainId}:${filter.debtToken}`)
    if (cursor) params.set('cursor', cursor)

    let response: Response
    try {
      response = await fetch(`${baseUrl}/v1/blue/markets?${params.toString()}`, {
        headers: { accept: 'application/json' },
        signal: filter?.signal ?? AbortSignal.timeout(filter?.timeoutMs ?? MORPHO_DEFAULT_TIMEOUT_MS),
      })
    } catch (error) {
      throw discoveryFailed(`request failed (${(error as Error).name}: ${(error as Error).message})`)
    }
    if (!response.ok) {
      throw discoveryFailed(`request failed: ${response.status} ${response.statusText}`)
    }
    let json: unknown
    try {
      json = await response.json()
    } catch {
      throw discoveryFailed('response is not JSON')
    }
    const body = parseMorphoResponse(json)
    for (const m of body.data) {
      if (isIdleMorphoMarket(m)) continue
      out.push({
        venue: 'morphoBlue',
        adapter,
        market: {
          collateral: m.collateral_token,
          debt: m.loan_token,
          data: encodeMorphoMarketData({ oracle: m.oracle_address, irm: m.irm_address, lltv: BigInt(m.lltv_wad) }),
        },
      })
    }
    if (!body.cursor) return { markets: out, truncated: false }
    cursor = body.cursor
  }
  return { markets: out, truncated: true }
}

// ---------------------------------------------------------------------------
// All venues
// ---------------------------------------------------------------------------

export interface DiscoverAllMarketsOptions extends MarketDiscoveryFilter {
  /**
   * Morpho-specific overrides (`listedOnly`, `apiUrl`, `timeoutMs`, `signal`); the shared token
   * filter applies to it too.
   */
  morpho?: Pick<MorphoMarketFilter, 'listedOnly' | 'apiUrl' | 'timeoutMs' | 'signal'>
  /** Aave v4-specific overrides (the most reserve ids to scan). */
  aaveV4?: { maxReserveId?: number }
}

/** One adapter whose discovery failed; the other venues' markets are still returned. */
export interface DiscoveryFailure {
  venue: LendingVenue
  adapter: Address
  error: unknown
}

/** {@link discoverAllMarkets}'s result: what answered, what failed, and whether anything was cut off. */
export interface MarketDiscoveryResult {
  markets: DiscoveredMarket[]
  /** Adapters whose discovery threw (an API outage, a failed RPC read). Empty when all answered. */
  failures: DiscoveryFailure[]
  /** True when any venue's result was cut off by pagination (see `MorphoDiscoveryResult`). */
  truncated: boolean
}

/**
 * Discovers markets across every adapter `addresses.lendingAdapters` lists, tagging each result
 * with the adapter that routes it. Adapters run concurrently and fail independently: a Morpho API
 * outage or one bad RPC read lands in `failures` while the other venues still return, so a UI can
 * degrade to the venues that answered. A venue absent from `addresses` (not deployed on this
 * chain) is skipped rather than erroring.
 */
export async function discoverAllMarkets(
  client: PublicClient,
  chainId: number,
  addresses: MarginAddresses,
  opts?: DiscoverAllMarketsOptions
): Promise<MarketDiscoveryResult> {
  const filter: MarketDiscoveryFilter = { collateralToken: opts?.collateralToken, debtToken: opts?.debtToken }
  const { morphoBlue = [], aaveV3 = [], aaveV4 = [], compoundV3 = [], sparkLend = [] } = addresses.lendingAdapters
  type Task = { venue: LendingVenue; adapter: Address; run: () => Promise<MorphoDiscoveryResult> }
  const complete = (p: Promise<DiscoveredMarket[]>) => p.then((markets) => ({ markets, truncated: false }))
  const tasks: Task[] = [
    ...morphoBlue.map((adapter) => ({
      venue: 'morphoBlue' as const,
      adapter,
      run: () => discoverMorphoMarkets(chainId, adapter, { ...filter, ...opts?.morpho }),
    })),
    ...aaveV3.map((adapter) => ({
      venue: 'aaveV3' as const,
      adapter,
      run: () => complete(discoverAaveV3Markets(client, adapter, filter)),
    })),
    ...aaveV4.map((adapter) => ({
      venue: 'aaveV4' as const,
      adapter,
      run: () => complete(discoverAaveV4Markets(client, adapter, filter, opts?.aaveV4)),
    })),
    ...compoundV3.map((adapter) => ({
      venue: 'compoundV3' as const,
      adapter,
      run: () => complete(discoverCompoundV3Markets(client, adapter, filter)),
    })),
    ...sparkLend.map((adapter) => ({
      venue: 'sparkLend' as const,
      adapter,
      run: () => complete(discoverSparkLendMarkets(client, adapter, filter)),
    })),
  ]

  const settled = await Promise.allSettled(tasks.map((task) => task.run()))
  const result: MarketDiscoveryResult = { markets: [], failures: [], truncated: false }
  settled.forEach((outcome, i) => {
    if (outcome.status === 'fulfilled') {
      result.markets.push(...outcome.value.markets)
      result.truncated ||= outcome.value.truncated
    } else {
      result.failures.push({ venue: tasks[i].venue, adapter: tasks[i].adapter, error: outcome.reason })
    }
  })
  return result
}
