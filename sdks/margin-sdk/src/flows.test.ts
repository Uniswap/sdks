import { describe, expect, test } from 'bun:test'
import { type Address, decodeFunctionData } from 'viem'

import { MARGIN_ROUTER_ABI } from './abis.js'
import { getMarginAccountAddress } from './account.js'
import { getMarginAddresses } from './addresses.js'
import { FULL_CLOSE } from './constants.js'
import { encodeDecreasePosition, encodeIncreasePosition } from './encode.js'
import { MarginSdkError } from './errors.js'
import { buildDecreasePosition, buildIncreasePosition } from './flows.js'
import { buildV4ExactOutRoute } from './route.js'
import { type PoolKey } from './types.js'

const WETH: Address = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'
const USDC: Address = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
const ADAPTER: Address = '0x9A7f8F5A9496D3c9dc0BEEfb44cCaC17CAAF28fa'
const OWNER: Address = '0x3333333333333333333333333333333333333333'
const UNIVERSAL_ROUTER: Address = '0x000000006783f81d94E13BbC0A0b530d97E02913'
const ZERO: Address = '0x0000000000000000000000000000000000000000'
const MARKET = { collateral: WETH, debt: USDC, data: '0x' } as const
const POOL: PoolKey = { currency0: USDC, currency1: WETH, fee: 500, tickSpacing: 10, hooks: ZERO }
const NATIVE_POOL: PoolKey = { currency0: ZERO, currency1: USDC, fee: 500, tickSpacing: 10, hooks: ZERO }

const mainnet = getMarginAddresses(1)!

const increaseParams = {
  adapter: ADAPTER,
  market: MARKET,
  equity: 10n ** 18n,
  collateralToBuy: 10n ** 18n,
  maxDebtIn: 3_015n * 10n ** 6n,
  universalRouter: UNIVERSAL_ROUTER,
  maxLtvAfter: 51n * 10n ** 16n,
  subId: 3n,
  deadline: 2_000_000_000n,
}

describe('buildIncreasePosition', () => {
  test('derives the route from the position params and targets the canonical router', () => {
    const call = buildIncreasePosition({ chainId: 1, owner: OWNER, poolKey: POOL, params: increaseParams })
    expect(call.address).toBe(mainnet.marginRouter)
    expect(call.functionName).toBe('increasePosition')
    const expected = buildV4ExactOutRoute({
      poolKey: POOL,
      input: USDC,
      output: WETH,
      amountOut: increaseParams.collateralToBuy,
      amountInMaximum: increaseParams.maxDebtIn,
      recipient: getMarginAccountAddress(1, OWNER, 3n),
    })
    const [args] = call.args
    expect(args.routeCommands).toBe(expected.commands)
    expect(args.routeInputs).toEqual(expected.inputs)
    expect(args.subId).toBe(3n)
  })

  test('encodes the same calldata as the hand-assembled route', () => {
    const call = buildIncreasePosition({ chainId: 1, owner: OWNER, poolKey: POOL, params: increaseParams })
    const route = buildV4ExactOutRoute({
      poolKey: POOL,
      input: USDC,
      output: WETH,
      amountOut: increaseParams.collateralToBuy,
      amountInMaximum: increaseParams.maxDebtIn,
      recipient: getMarginAccountAddress(1, OWNER, 3n),
    })
    const manual = encodeIncreasePosition({
      ...increaseParams,
      routeCommands: route.commands,
      routeInputs: route.inputs,
    })
    const decoded = decodeFunctionData({ abi: MARGIN_ROUTER_ABI, data: manual })
    expect(decoded.args).toEqual(call.args as never)
  })

  test('the route recipient follows subId: a different sub-account gets a different route', () => {
    const a = buildIncreasePosition({
      chainId: 1,
      owner: OWNER,
      poolKey: POOL,
      params: { ...increaseParams, subId: 0n },
    })
    const b = buildIncreasePosition({
      chainId: 1,
      owner: OWNER,
      poolKey: POOL,
      params: { ...increaseParams, subId: 1n },
    })
    expect(a.args[0].routeInputs).not.toEqual(b.args[0].routeInputs)
  })

  test('routes a native pool through WETH9 from the registry', () => {
    const shortMarket = { collateral: USDC, debt: WETH, data: '0x' } as const
    const call = buildIncreasePosition({
      chainId: 1,
      owner: OWNER,
      poolKey: NATIVE_POOL,
      params: { ...increaseParams, market: shortMarket },
    })
    // sells WETH over the native pool: PERMIT2_TRANSFER_FROM, UNWRAP_WETH, V4_SWAP, WRAP_ETH
    expect(call.args[0].routeCommands).toBe('0x020c100b')
  })

  test('passes nativeEquity through as the transaction value', () => {
    const call = buildIncreasePosition({
      chainId: 1,
      owner: OWNER,
      poolKey: POOL,
      params: { ...increaseParams, equity: 0n },
      nativeEquity: 10n ** 18n,
    })
    expect(call.value).toBe(10n ** 18n)
  })

  test('rejects native equity when the collateral is not the registry WETH9', () => {
    const usdcCollateral = { collateral: USDC, debt: WETH, data: '0x' } as const
    expect(() =>
      buildIncreasePosition({
        chainId: 1,
        owner: OWNER,
        poolKey: POOL,
        params: { ...increaseParams, market: usdcCollateral, equity: 0n },
        nativeEquity: 10n ** 18n,
      })
    ).toThrow(/native equity funds WETH collateral only/)
  })

  test('rejects an unsupported chain', () => {
    expect(() => buildIncreasePosition({ chainId: 10, owner: OWNER, poolKey: POOL, params: increaseParams })).toThrow(
      MarginSdkError
    )
  })
})

describe('buildDecreasePosition', () => {
  const decreaseParams = {
    adapter: ADAPTER,
    market: MARKET,
    debtToRepay: 1_000n * 10n ** 6n,
    maxCollateralIn: 4n * 10n ** 17n,
    universalRouter: UNIVERSAL_ROUTER,
    maxLtvAfter: 4n * 10n ** 17n,
    deadline: 2_000_000_000n,
  }

  test('a partial decrease buys exactly debtToRepay, selling at most maxCollateralIn', () => {
    const call = buildDecreasePosition({ chainId: 1, owner: OWNER, poolKey: POOL, params: decreaseParams })
    const expected = buildV4ExactOutRoute({
      poolKey: POOL,
      input: WETH,
      output: USDC,
      amountOut: decreaseParams.debtToRepay,
      amountInMaximum: decreaseParams.maxCollateralIn,
      recipient: getMarginAccountAddress(1, OWNER, 0n),
    })
    expect(call.args[0].routeCommands).toBe(expected.commands)
    expect(call.args[0].routeInputs).toEqual(expected.inputs)
    const manual = encodeDecreasePosition({
      ...decreaseParams,
      routeCommands: expected.commands,
      routeInputs: expected.inputs,
    })
    expect(decodeFunctionData({ abi: MARGIN_ROUTER_ABI, data: manual }).args).toEqual(call.args as never)
  })

  test('a full close buys debtToBuy and requires it', () => {
    const full = { ...decreaseParams, debtToRepay: FULL_CLOSE, maxLtvAfter: 0n }
    const call = buildDecreasePosition({
      chainId: 1,
      owner: OWNER,
      poolKey: POOL,
      params: full,
      debtToBuy: 1_001n * 10n ** 6n,
    })
    const expected = buildV4ExactOutRoute({
      poolKey: POOL,
      input: WETH,
      output: USDC,
      amountOut: 1_001n * 10n ** 6n,
      amountInMaximum: decreaseParams.maxCollateralIn,
      recipient: getMarginAccountAddress(1, OWNER, 0n),
    })
    expect(call.args[0].routeInputs).toEqual(expected.inputs)
    expect(() => buildDecreasePosition({ chainId: 1, owner: OWNER, poolKey: POOL, params: full })).toThrow(
      /pass debtToBuy/
    )
  })

  test('a full close rejects a zero debtToBuy', () => {
    const full = { ...decreaseParams, debtToRepay: FULL_CLOSE, maxLtvAfter: 0n }
    expect(() =>
      buildDecreasePosition({ chainId: 1, owner: OWNER, poolKey: POOL, params: full, debtToBuy: 0n })
    ).toThrow(/debtToBuy must be positive/)
  })

  test('debtToBuy is rejected on a partial decrease', () => {
    expect(() =>
      buildDecreasePosition({ chainId: 1, owner: OWNER, poolKey: POOL, params: decreaseParams, debtToBuy: 1n })
    ).toThrow(/only to a full close/)
  })
})
