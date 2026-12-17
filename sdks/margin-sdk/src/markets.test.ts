import { afterEach, describe, expect, test } from 'bun:test'
import { type Address, type PublicClient } from 'viem'

import { getMarginAddresses } from './addresses.js'
import { MarginSdkError } from './errors.js'
import { decodeMorphoMarketData } from './market.js'
import {
  MORPHO_MAX_PAGES,
  discoverAaveV3Markets,
  discoverAaveV4Markets,
  discoverAllMarkets,
  discoverCompoundV3Markets,
  discoverMorphoMarkets,
  discoverSparkLendMarkets,
} from './markets.js'

const WETH: Address = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'
const USDC: Address = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
const ORACLE: Address = '0xdC6fd5831277c693b1054e19E94047cB37c77615'
const IRM: Address = '0x870aC11D48B15DB9a138Cf899d20F13F79Ba00BC'
const ADAPTER: Address = '0x000000006cEcF4ed693de06e4B3538Fc6ce8b4ea'
const SECOND_ADAPTER: Address = '0x0000000000000000000000000000000000000001'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

/** Installs a fetch stub that records every request URL and returns scripted JSON pages in order. */
function stubFetch(pages: Array<{ data: unknown[]; cursor: string | null }>): { calls: string[] } {
  const calls: string[] = []
  let page = 0
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input))
    const body = pages[Math.min(page, pages.length - 1)]
    page++
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { calls }
}

describe('discoverMorphoMarkets', () => {
  test('maps the REST response into DiscoveredMarket with encoded market.data', async () => {
    stubFetch([
      {
        data: [
          {
            loan_token: USDC,
            collateral_token: WETH,
            oracle_address: ORACLE,
            irm_address: IRM,
            lltv_wad: '860000000000000000',
          },
        ],
        cursor: null,
      },
    ])

    const { markets, truncated } = await discoverMorphoMarkets(1, ADAPTER)
    expect(truncated).toBe(false)
    expect(markets).toHaveLength(1)
    expect(markets[0].venue).toBe('morphoBlue')
    expect(markets[0].adapter).toBe(ADAPTER)
    expect(markets[0].market.collateral).toBe(WETH)
    expect(markets[0].market.debt).toBe(USDC)
    expect(decodeMorphoMarketData(markets[0].market.data)).toEqual({
      oracle: ORACLE,
      irm: IRM,
      lltv: 860_000_000_000_000_000n,
    })
  })

  test('defaults to listed=true and chain_id, and omits token filters when unset', async () => {
    const { calls } = stubFetch([{ data: [], cursor: null }])
    await discoverMorphoMarkets(1, ADAPTER)
    const url = new URL(calls[0])
    expect(url.pathname).toBe('/v1/blue/markets')
    expect(url.searchParams.get('chain_id')).toBe('1')
    expect(url.searchParams.get('listed')).toBe('true')
    expect(url.searchParams.has('collateral_token')).toBe(false)
    expect(url.searchParams.has('loan_token')).toBe(false)
  })

  test('listedOnly: false omits the listed filter', async () => {
    const { calls } = stubFetch([{ data: [], cursor: null }])
    await discoverMorphoMarkets(1, ADAPTER, { listedOnly: false })
    expect(new URL(calls[0]).searchParams.has('listed')).toBe(false)
  })

  test('collateralToken is sent bare; debtToken is sent as the chain_id:address selector', async () => {
    const { calls } = stubFetch([{ data: [], cursor: null }])
    await discoverMorphoMarkets(1, ADAPTER, { collateralToken: WETH, debtToken: USDC })
    const url = new URL(calls[0])
    expect(url.searchParams.get('collateral_token')).toBe(WETH)
    expect(url.searchParams.get('loan_token')).toBe(`1:${USDC}`)
  })

  test('follows the cursor across pages and stops when cursor is null', async () => {
    const { calls } = stubFetch([
      {
        data: [{ loan_token: USDC, collateral_token: WETH, oracle_address: ORACLE, irm_address: IRM, lltv_wad: '1' }],
        cursor: 'page2',
      },
      {
        data: [{ loan_token: USDC, collateral_token: WETH, oracle_address: ORACLE, irm_address: IRM, lltv_wad: '2' }],
        cursor: null,
      },
    ])
    const { markets } = await discoverMorphoMarkets(1, ADAPTER)
    expect(markets).toHaveLength(2)
    expect(calls).toHaveLength(2)
    expect(new URL(calls[1]).searchParams.get('cursor')).toBe('page2')
  })

  test('respects a custom apiUrl', async () => {
    const { calls } = stubFetch([{ data: [], cursor: null }])
    await discoverMorphoMarkets(1, ADAPTER, { apiUrl: 'https://mirror.example.com' })
    expect(calls[0].startsWith('https://mirror.example.com/v1/blue/markets')).toBe(true)
  })

  test('throws on a non-ok response', async () => {
    globalThis.fetch = (async () =>
      new Response('nope', { status: 500, statusText: 'Internal Server Error' })) as unknown as typeof fetch
    await expect(discoverMorphoMarkets(1, ADAPTER)).rejects.toThrow(/500/)
    await expect(discoverMorphoMarkets(1, ADAPTER)).rejects.toBeInstanceOf(MarginSdkError)
  })

  const market = (overrides: Record<string, unknown> = {}) => ({
    loan_token: USDC,
    collateral_token: WETH,
    oracle_address: ORACLE,
    irm_address: IRM,
    lltv_wad: '860000000000000000',
    ...overrides,
  })
  const ZERO: Address = '0x0000000000000000000000000000000000000000'

  test('skips idle markets (no collateral, oracle, or LLTV)', async () => {
    stubFetch([
      {
        data: [
          market(),
          market({ collateral_token: ZERO }),
          market({ oracle_address: ZERO }),
          market({ lltv_wad: '0' }),
        ],
        cursor: null,
      },
    ])
    const { markets } = await discoverMorphoMarkets(1, ADAPTER, { listedOnly: false })
    expect(markets).toHaveLength(1)
  })

  test.each([
    ['a missing data array', { cursor: null }],
    ['a non-string cursor', { data: [], cursor: 5 }],
    ['a malformed lltv_wad', { data: [market({ lltv_wad: '8.6e17' })], cursor: null }],
    ['a malformed address', { data: [market({ loan_token: 'usdc' })], cursor: null }],
    ['a missing field', { data: [{ loan_token: USDC }], cursor: null }],
  ])('rejects %s with DISCOVERY_FAILED', async (_label, body) => {
    globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch
    let code: string | undefined
    try {
      await discoverMorphoMarkets(1, ADAPTER)
    } catch (error) {
      code = (error as MarginSdkError).code
    }
    expect(code).toBe('DISCOVERY_FAILED')
  })

  test('a network failure or timeout surfaces as DISCOVERY_FAILED', async () => {
    globalThis.fetch = (async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError')
    }) as unknown as typeof fetch
    await expect(discoverMorphoMarkets(1, ADAPTER)).rejects.toThrow(/TimeoutError/)
  })

  test('passes an abort signal: the caller signal, else a timeout', async () => {
    const signals: Array<AbortSignal | null | undefined> = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      signals.push(init?.signal)
      return new Response(JSON.stringify({ data: [], cursor: null }), { status: 200 })
    }) as unknown as typeof fetch
    await discoverMorphoMarkets(1, ADAPTER)
    const controller = new AbortController()
    await discoverMorphoMarkets(1, ADAPTER, { signal: controller.signal })
    expect(signals[0]).toBeInstanceOf(AbortSignal)
    expect(signals[1]).toBe(controller.signal)
  })

  test('reports truncation when pages remain after MORPHO_MAX_PAGES', async () => {
    const { calls } = stubFetch([{ data: [market()], cursor: 'more' }])
    const { markets, truncated } = await discoverMorphoMarkets(1, ADAPTER)
    expect(truncated).toBe(true)
    expect(calls).toHaveLength(MORPHO_MAX_PAGES)
    expect(markets).toHaveLength(MORPHO_MAX_PAGES)
  })
})

describe('discoverAllMarkets', () => {
  test('discovers through every adapter a venue lists and tags each market with its adapter', async () => {
    stubFetch([
      {
        data: [
          {
            loan_token: USDC,
            collateral_token: WETH,
            oracle_address: ORACLE,
            irm_address: IRM,
            lltv_wad: '860000000000000000',
          },
        ],
        cursor: null,
      },
    ])
    const addresses = { ...getMarginAddresses(1)!, lendingAdapters: { morphoBlue: [ADAPTER, SECOND_ADAPTER] } }

    const { markets, failures } = await discoverAllMarkets({} as PublicClient, 1, addresses)

    expect(failures).toEqual([])
    expect(markets.map((m) => m.adapter)).toEqual([ADAPTER, SECOND_ADAPTER])
    expect(markets.every((m) => m.venue === 'morphoBlue')).toBe(true)
  })

  test('one venue failing does not hide the others', async () => {
    globalThis.fetch = (async () =>
      new Response('busy', { status: 429, statusText: 'Too Many Requests' })) as unknown as typeof fetch
    const SPARK_ADAPTER: Address = '0x000000007C0a502526D37C7B9848451d1cBE6443'
    const addresses = {
      ...getMarginAddresses(1)!,
      lendingAdapters: { morphoBlue: [ADAPTER], sparkLend: [SPARK_ADAPTER] },
    }
    const { markets, failures, truncated } = await discoverAllMarkets(aaveStyleClient(), 1, addresses)
    expect(truncated).toBe(false)
    expect(markets.map((m) => m.venue)).toEqual(['sparkLend'])
    expect(failures).toHaveLength(1)
    expect(failures[0].venue).toBe('morphoBlue')
    expect(failures[0].adapter).toBe(ADAPTER)
    expect((failures[0].error as MarginSdkError).code).toBe('DISCOVERY_FAILED')
  })

  test('surfaces Morpho truncation', async () => {
    stubFetch([
      {
        data: [{ loan_token: USDC, collateral_token: WETH, oracle_address: ORACLE, irm_address: IRM, lltv_wad: '1' }],
        cursor: 'more',
      },
    ])
    const addresses = { ...getMarginAddresses(1)!, lendingAdapters: { morphoBlue: [ADAPTER] } }
    const { truncated } = await discoverAllMarkets({} as PublicClient, 1, addresses)
    expect(truncated).toBe(true)
  })
})

type ReserveConfig = readonly [bigint, bigint, bigint, bigint, bigint, boolean, boolean, boolean, boolean, boolean]
type Reserve = { token: Address; config: ReserveConfig; paused?: boolean; debtCeiling?: bigint }

const USDC_BORROW_ONLY: ReserveConfig = [6n, 0n, 0n, 0n, 1000n, false, true, false, true, false]
const WETH_BOTH: ReserveConfig = [18n, 8500n, 8600n, 10500n, 500n, true, true, false, true, false]

/** An Aave-style client: the data provider answers per-function multicalls for the listed reserves. */
function aaveStyleClient(
  reserves: Reserve[] = [
    { token: USDC, config: USDC_BORROW_ONLY },
    { token: WETH, config: WETH_BOTH },
  ]
): PublicClient {
  return {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === 'dataProvider') return '0xFc21d6d146E6086B8359705C8b28512a983db0cb'
      if (functionName === 'getAllReservesTokens') return reserves.map((r) => ({ symbol: '', tokenAddress: r.token }))
      throw new Error(`unexpected read ${functionName}`)
    },
    multicall: async ({ contracts }: { contracts: Array<{ functionName: string }> }) =>
      reserves.map((r) => {
        const fn = contracts[0].functionName
        if (fn === 'getReserveConfigurationData') return r.config
        if (fn === 'getPaused') return r.paused ?? false
        if (fn === 'getDebtCeiling') return r.debtCeiling ?? 0n
        throw new Error(`unexpected multicall ${fn}`)
      }),
  } as unknown as PublicClient
}

describe('Aave v3-style discovery filters', () => {
  const AAVE_ADAPTER: Address = '0x0000000099e0dA20B62Bce6A0486522902d0db6D'
  const DAI: Address = '0x6B175474E89094C44Da98b954EedeAC495271d0F'
  const pairs = async (reserves: Reserve[]) =>
    (await discoverAaveV3Markets(aaveStyleClient(reserves), AAVE_ADAPTER)).map((m) => [
      m.market.collateral,
      m.market.debt,
    ])

  test('an LTV-0 asset with a liquidation threshold is not collateral', async () => {
    const phasedOut: ReserveConfig = [18n, 0n, 8600n, 10500n, 500n, true, true, false, true, false]
    expect(
      await pairs([
        { token: WETH, config: phasedOut },
        { token: USDC, config: USDC_BORROW_ONLY },
      ])
    ).toEqual([])
  })

  test('a paused reserve is excluded on both sides', async () => {
    expect(
      await pairs([
        { token: WETH, config: WETH_BOTH, paused: true },
        { token: USDC, config: USDC_BORROW_ONLY },
      ])
    ).toEqual([])
    expect(
      await pairs([
        { token: WETH, config: WETH_BOTH },
        { token: USDC, config: USDC_BORROW_ONLY, paused: true },
      ])
    ).toEqual([])
  })

  test('isolation-mode collateral (nonzero debt ceiling) is excluded', async () => {
    expect(
      await pairs([
        { token: WETH, config: WETH_BOTH, debtCeiling: 1_000_000n },
        { token: DAI, config: WETH_BOTH },
        { token: USDC, config: USDC_BORROW_ONLY },
      ])
    ).toEqual([
      [DAI, WETH],
      [DAI, USDC],
    ])
  })

  test('frozen and inactive reserves stay excluded', async () => {
    const frozen: ReserveConfig = [18n, 8500n, 8600n, 10500n, 500n, true, true, false, true, true]
    const inactive: ReserveConfig = [18n, 8500n, 8600n, 10500n, 500n, true, true, false, false, false]
    expect(
      await pairs([
        { token: WETH, config: frozen },
        { token: USDC, config: USDC_BORROW_ONLY },
      ])
    ).toEqual([])
    expect(
      await pairs([
        { token: WETH, config: inactive },
        { token: USDC, config: USDC_BORROW_ONLY },
      ])
    ).toEqual([])
  })
})

describe('Compound v3 discovery filters', () => {
  const COMP_ADAPTER: Address = '0x00000000e119c054270f2c2e1b3CBd24D4EbC692'
  const COMET: Address = '0xc3d688B66703497DAA19211EEdff47f25384cdc3'
  const COMP: Address = '0xc00e94Cb662C3520282E6f5717214004A7f26888'
  type Asset = { asset: Address; borrowCollateralFactor: bigint; supplyCap: bigint; totalSupply: bigint }

  function cometClient(
    assets: Asset[],
    flags: { supplyPaused?: boolean; withdrawPaused?: boolean } = {}
  ): PublicClient {
    return {
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === 'comet') return COMET
        if (functionName === 'baseToken') return USDC
        if (functionName === 'numAssets') return assets.length
        if (functionName === 'isSupplyPaused') return flags.supplyPaused ?? false
        if (functionName === 'isWithdrawPaused') return flags.withdrawPaused ?? false
        throw new Error(`unexpected read ${functionName}`)
      },
      multicall: async ({ contracts }: { contracts: Array<{ functionName: string }> }) =>
        contracts[0].functionName === 'getAssetInfo'
          ? assets.map((a) => ({
              asset: a.asset,
              borrowCollateralFactor: a.borrowCollateralFactor,
              supplyCap: a.supplyCap,
            }))
          : assets.map((a) => [a.totalSupply, 0n] as const),
    } as unknown as PublicClient
  }

  const weth: Asset = {
    asset: WETH,
    borrowCollateralFactor: 8n * 10n ** 17n,
    supplyCap: 10n ** 24n,
    totalSupply: 10n ** 20n,
  }

  test('keeps a borrowable asset with cap headroom', async () => {
    const markets = await discoverCompoundV3Markets(cometClient([weth]), COMP_ADAPTER)
    expect(markets.map((m) => [m.market.collateral, m.market.debt])).toEqual([[WETH, USDC]])
  })

  test('skips assets at their supply cap or with a zero borrow collateral factor', async () => {
    const full: Asset = { asset: COMP, borrowCollateralFactor: 5n * 10n ** 17n, supplyCap: 100n, totalSupply: 100n }
    const unborrowable: Asset = { ...weth, borrowCollateralFactor: 0n }
    expect(await discoverCompoundV3Markets(cometClient([full, unborrowable]), COMP_ADAPTER)).toEqual([])
  })

  test('returns nothing while supply or withdraw (borrow) is paused', async () => {
    expect(await discoverCompoundV3Markets(cometClient([weth], { supplyPaused: true }), COMP_ADAPTER)).toEqual([])
    expect(await discoverCompoundV3Markets(cometClient([weth], { withdrawPaused: true }), COMP_ADAPTER)).toEqual([])
  })
})

describe('discoverSparkLendMarkets', () => {
  // Spark's data provider and two of its reserves as the live mainnet deployment reports them:
  // WETH is collateral- and borrow-enabled, USDC is borrow-only (usageAsCollateralEnabled false).
  const SPARK_ADAPTER: Address = '0x000000007C0a502526D37C7B9848451d1cBE6443'
  const SPARK_DATA_PROVIDER: Address = '0xFc21d6d146E6086B8359705C8b28512a983db0cb'

  function sparkClient(): { client: PublicClient; reads: string[] } {
    const reads: string[] = []
    const client = {
      readContract: async ({ address, functionName }: { address: Address; functionName: string }) => {
        reads.push(`${address}.${functionName}`)
        if (functionName === 'dataProvider') return SPARK_DATA_PROVIDER
        if (functionName === 'getAllReservesTokens') {
          return [
            { symbol: 'USDC', tokenAddress: USDC },
            { symbol: 'WETH', tokenAddress: WETH },
          ]
        }
        throw new Error(`unexpected read ${functionName}`)
      },
      multicall: async ({ contracts }: { contracts: Array<{ functionName: string }> }) => {
        const fn = contracts[0].functionName
        if (fn === 'getReserveConfigurationData') {
          return [
            [6n, 0n, 0n, 0n, 1000n, false, true, false, true, false],
            [18n, 8500n, 8600n, 10500n, 500n, true, true, false, true, false],
          ]
        }
        return fn === 'getPaused' ? [false, false] : [0n, 0n]
      },
    } as unknown as PublicClient
    return { client, reads }
  }

  test('runs Aave v3 discovery over the adapter-resolved Spark data provider, tagged sparkLend', async () => {
    const { client, reads } = sparkClient()
    const markets = await discoverSparkLendMarkets(client, SPARK_ADAPTER)

    expect(reads).toEqual([`${SPARK_ADAPTER}.dataProvider`, `${SPARK_DATA_PROVIDER}.getAllReservesTokens`])
    // the borrow-only USDC never appears as collateral
    expect(markets).toEqual([
      { venue: 'sparkLend', adapter: SPARK_ADAPTER, market: { collateral: WETH, debt: USDC, data: '0x' } },
    ])
  })

  test('discoverAllMarkets routes the sparkLend adapters through Spark discovery', async () => {
    const { client } = sparkClient()
    const addresses = { ...getMarginAddresses(1)!, lendingAdapters: { sparkLend: [SPARK_ADAPTER] } }

    const { markets } = await discoverAllMarkets(client, 1, addresses)

    expect(markets.map((m) => [m.venue, m.adapter])).toEqual([['sparkLend', SPARK_ADAPTER]])
  })
})

describe('discoverAaveV4Markets', () => {
  const SPOKE: Address = '0x94e7A5dCbE816e498b89aB752661904E2F56c485'
  const DAI: Address = '0x6B175474E89094C44Da98b954EedeAC495271d0F'
  type Reserve = { underlying: Address; paused?: boolean; collateralFactor: number; borrowable: boolean }

  /** A Spoke stub: reserve ids 0..n-1 resolve to `reserves`; records how many ids each scan read. */
  function stubSpoke(reserves: Reserve[], count = BigInt(reserves.length)) {
    const scanned: number[] = []
    const client = {
      readContract: async ({ functionName }: { functionName: string }) => (functionName === 'spoke' ? SPOKE : count),
      multicall: async ({ contracts }: { contracts: Array<{ functionName: string; args: [bigint] }> }) => {
        const fn = contracts[0]?.functionName
        if (fn === 'getReserve') {
          scanned.push(contracts.length)
          return contracts.map(({ args: [id] }) => ({
            status: 'success',
            result: { underlying: reserves[Number(id)].underlying, dynamicConfigKey: 0 },
          }))
        }
        if (fn === 'getReserveConfig') {
          return contracts.map(({ args: [id] }) => ({
            paused: reserves[Number(id)].paused ?? false,
            frozen: false,
            borrowable: reserves[Number(id)].borrowable,
          }))
        }
        return contracts.map(({ args: [id] }) => ({ collateralFactor: reserves[Number(id)].collateralFactor }))
      },
    } as unknown as PublicClient
    return { client, scanned }
  }

  test('scans exactly the reserve ids the Spoke reports and pairs only usable reserves', async () => {
    const { client, scanned } = stubSpoke([
      { underlying: WETH, collateralFactor: 8_000, borrowable: true },
      { underlying: USDC, collateralFactor: 0, borrowable: true },
      { underlying: DAI, paused: true, collateralFactor: 8_000, borrowable: true },
    ])
    const markets = await discoverAaveV4Markets(client, ADAPTER)
    expect(scanned).toEqual([3])
    expect(markets.map((m) => [m.market.collateral, m.market.debt])).toEqual([[WETH, USDC]])
    expect(markets[0].venue).toBe('aaveV4')
  })

  test('refuses to return a silently partial list when the Spoke outgrows the scan limit', async () => {
    const { client } = stubSpoke([{ underlying: WETH, collateralFactor: 8_000, borrowable: true }], 300n)
    const err = await discoverAaveV4Markets(client, ADAPTER).catch((e) => e)
    expect(err).toBeInstanceOf(MarginSdkError)
    expect((err as MarginSdkError).code).toBe('DISCOVERY_FAILED')
    expect((err as MarginSdkError).message).toMatch(/raise maxReserveId/)
  })
})

describe('discoverAllMarkets Morpho options', () => {
  test('forwards the caller signal to the Morpho request', async () => {
    let seen: AbortSignal | undefined
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen = init?.signal ?? undefined
      return new Response(JSON.stringify({ data: [], cursor: null }), { status: 200 })
    }) as typeof fetch
    const controller = new AbortController()
    const addresses = { ...getMarginAddresses(1)!, lendingAdapters: { morphoBlue: [ADAPTER] } }
    await discoverAllMarkets({} as PublicClient, 1, addresses, { morpho: { signal: controller.signal } })
    expect(seen).toBe(controller.signal)
  })
})
