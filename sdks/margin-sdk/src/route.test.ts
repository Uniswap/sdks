import { describe, expect, test } from 'bun:test'
import { type Address, decodeAbiParameters } from 'viem'

import { ACTION_ABI, V4RouterAction } from './actions.js'
import { ADDRESS_THIS, CONTRACT_BALANCE, MAX_UINT128, MSG_SENDER, USE_RESOLVED_AMOUNT } from './constants.js'
import { MarginSdkError } from './errors.js'
import {
  type AmountResolution,
  UR_COMMAND_PERMIT2_TRANSFER_FROM,
  UR_COMMAND_RESOLVE,
  UR_COMMAND_UNWRAP_WETH,
  UR_COMMAND_V4_SWAP,
  UR_COMMAND_WRAP_ETH,
  buildV4ExactOutRoute,
  buildV4NativePoolExactOutRoute,
  encodeResolveInput,
  prependResolve,
} from './route.js'
import { type PoolKey } from './types.js'

const WETH: Address = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'
const USDC: Address = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
const ACCOUNT: Address = '0x2222222222222222222222222222222222222222'
const ZERO: Address = '0x0000000000000000000000000000000000000000'

const POOL: PoolKey = { currency0: USDC, currency1: WETH, fee: 500, tickSpacing: 10, hooks: ZERO }

/**
 * Ground truth generated with `cast abi-encode` against the same shapes the Universal Router
 * decodes (`abi.encode(v4Actions, v4Params)` with SWAP_EXACT_OUT_SINGLE / SETTLE / TAKE params),
 * mirroring v4-periphery `test/shared/MarginRouteHelpers.buildV4ExactOutRoute`.
 */
const CAST_ROUTE_INPUT =
  '0x000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000800000000000000000000000000000000000000000000000000000000000000003080b0e0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000300000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000028000000000000000000000000000000000000000000000000000000000000001800000000000000000000000000000000000000000000000000000000000000020000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48000000000000000000000000c02aaa39b223fe8d0a0e5c4f27ead9083c756cc200000000000000000000000000000000000000000000000000000000000001f4000000000000000000000000000000000000000000000000000000000000000a000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000de0b6b3a764000000000000000000000000000000000000000000000000000000000000b2d05e000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000014000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000060000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000060000000000000000000000000c02aaa39b223fe8d0a0e5c4f27ead9083c756cc200000000000000000000000022222222222222222222222222222222222222220000000000000000000000000000000000000000000000000000000000000000'

describe('buildV4ExactOutRoute', () => {
  test('matches cast abi-encode ground truth byte-for-byte (buy WETH with USDC)', () => {
    const route = buildV4ExactOutRoute({
      poolKey: POOL,
      input: USDC,
      output: WETH,
      amountOut: 10n ** 18n,
      amountInMaximum: 3_000n * 10n ** 6n,
      recipient: ACCOUNT,
    })
    expect(route.commands).toBe('0x10')
    expect(UR_COMMAND_V4_SWAP).toBe(0x10)
    expect(route.inputs).toHaveLength(1)
    expect(route.inputs[0]).toBe(CAST_ROUTE_INPUT as `0x${string}`)
  })

  test('derives zeroForOne from the input side of the pool', () => {
    const decode = (input: Address, output: Address) => {
      const route = buildV4ExactOutRoute({
        poolKey: POOL,
        input,
        output,
        amountOut: 1n,
        amountInMaximum: 1n,
        recipient: ACCOUNT,
      })
      const [actions, params] = decodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], route.inputs[0]!)
      expect(actions).toBe('0x080b0e') // SWAP_EXACT_OUT_SINGLE, SETTLE, TAKE
      const [swap] = decodeAbiParameters(
        [
          {
            type: 'tuple',
            components: [
              {
                name: 'poolKey',
                type: 'tuple',
                components: [
                  { name: 'currency0', type: 'address' },
                  { name: 'currency1', type: 'address' },
                  { name: 'fee', type: 'uint24' },
                  { name: 'tickSpacing', type: 'int24' },
                  { name: 'hooks', type: 'address' },
                ],
              },
              { name: 'zeroForOne', type: 'bool' },
              { name: 'amountOut', type: 'uint128' },
              { name: 'amountInMaximum', type: 'uint128' },
              { name: 'minHopPriceX36', type: 'uint256' },
              { name: 'hookData', type: 'bytes' },
            ],
          },
        ],
        params[0]!
      )
      return (swap as { zeroForOne: boolean }).zeroForOne
    }
    expect(decode(USDC, WETH)).toBe(true) // USDC is currency0: selling it is zeroForOne
    expect(decode(WETH, USDC)).toBe(false)
  })

  test('rejects an input/output pair that is not the pool pair', () => {
    expect(() =>
      buildV4ExactOutRoute({
        poolKey: POOL,
        input: USDC,
        output: ACCOUNT,
        amountOut: 1n,
        amountInMaximum: 1n,
        recipient: ACCOUNT,
      })
    ).toThrow(MarginSdkError)
    expect(() =>
      buildV4ExactOutRoute({
        poolKey: POOL,
        input: USDC,
        output: USDC,
        amountOut: 1n,
        amountInMaximum: 1n,
        recipient: ACCOUNT,
      })
    ).toThrow(MarginSdkError)
  })

  test('rejects a zero recipient (the output must reach the MarginAccount)', () => {
    expect(() =>
      buildV4ExactOutRoute({
        poolKey: POOL,
        input: USDC,
        output: WETH,
        amountOut: 1n,
        amountInMaximum: 1n,
        recipient: ZERO,
      })
    ).toThrow(MarginSdkError)
  })

  test('rejects amounts above uint128', () => {
    expect(() =>
      buildV4ExactOutRoute({
        poolKey: POOL,
        input: USDC,
        output: WETH,
        amountOut: 1n << 128n,
        amountInMaximum: 1n,
        recipient: ACCOUNT,
      })
    ).toThrow(MarginSdkError)
  })
})

const NATIVE_POOL: PoolKey = { currency0: ZERO, currency1: USDC, fee: 500, tickSpacing: 10, hooks: ZERO }

/**
 * Ground truth generated with `cast abi-encode` against the Universal Router `Dispatcher` input
 * shapes: `PERMIT2_TRANSFER_FROM(address token, address recipient, uint160 amount)`,
 * `UNWRAP_WETH(address recipient, uint256 amountMin)`, `WRAP_ETH(address recipient, uint256
 * amount)`, and `V4_SWAP(bytes actions, bytes[] params)`.
 */
const SELL_WETH = { amountOut: 3_000n * 10n ** 6n, amountInMaximum: 101n * 10n ** 16n }
const CAST_SELL_PERMIT2_TRANSFER_FROM =
  '0x000000000000000000000000c02aaa39b223fe8d0a0e5c4f27ead9083c756cc200000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000e043da617250000'
const CAST_SELL_UNWRAP =
  '0x00000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000'
const CAST_SELL_V4_SWAP =
  '0x000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000800000000000000000000000000000000000000000000000000000000000000003080b0e00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000003000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000280000000000000000000000000000000000000000000000000000000000000018000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb4800000000000000000000000000000000000000000000000000000000000001f4000000000000000000000000000000000000000000000000000000000000000a0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000b2d05e000000000000000000000000000000000000000000000000000e043da61725000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000140000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000060000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb4800000000000000000000000022222222222222222222222222222222222222220000000000000000000000000000000000000000000000000000000000000000'
const CAST_WRAP_CHANGE_TO_SENDER =
  '0x00000000000000000000000000000000000000000000000000000000000000018000000000000000000000000000000000000000000000000000000000000000'

const BUY_WETH = { amountOut: 10n ** 18n, amountInMaximum: 3_000n * 10n ** 6n }
const CAST_BUY_V4_SWAP =
  '0x000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000800000000000000000000000000000000000000000000000000000000000000003080b0e00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000003000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000280000000000000000000000000000000000000000000000000000000000000018000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb4800000000000000000000000000000000000000000000000000000000000001f4000000000000000000000000000000000000000000000000000000000000000a000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000de0b6b3a764000000000000000000000000000000000000000000000000000000000000b2d05e000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000014000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000060000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000'
const CAST_WRAP_OUTPUT_TO_ACCOUNT =
  '0x00000000000000000000000022222222222222222222222222222222222222220000000000000000000000000000000000000000000000000de0b6b3a7640000'

describe('buildV4NativePoolExactOutRoute', () => {
  test('selling WETH: pull the cap, unwrap, swap from the UR balance, wrap the change to the margin router', () => {
    const route = buildV4NativePoolExactOutRoute({
      poolKey: NATIVE_POOL,
      input: WETH,
      output: USDC,
      ...SELL_WETH,
      recipient: ACCOUNT,
      weth9: WETH,
    })
    expect(route.commands).toBe('0x020c100b') // PERMIT2_TRANSFER_FROM, UNWRAP_WETH, V4_SWAP, WRAP_ETH
    expect(route.inputs).toEqual([
      CAST_SELL_PERMIT2_TRANSFER_FROM,
      CAST_SELL_UNWRAP,
      CAST_SELL_V4_SWAP,
      CAST_WRAP_CHANGE_TO_SENDER,
    ] as `0x${string}`[])
  })

  test('selling WETH pulls at most the PoolManager balance the router can fund', () => {
    const sell = (poolManagerInputBalance?: bigint) =>
      buildV4NativePoolExactOutRoute({
        poolKey: NATIVE_POOL,
        input: WETH,
        output: USDC,
        ...SELL_WETH,
        recipient: ACCOUNT,
        weth9: WETH,
        poolManagerInputBalance,
      })
    const pulled = (route: { inputs: `0x${string}`[] }) =>
      decodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint160' }], route.inputs[0]!)[2]
    expect(pulled(sell(5n * 10n ** 17n))).toBe(5n * 10n ** 17n)
    // a balance above the cap leaves the cap, byte-for-byte the unclamped route
    expect(sell(10n ** 20n).inputs[0]).toBe(CAST_SELL_PERMIT2_TRANSFER_FROM as `0x${string}`)
    expect(() => sell(0n)).toThrow(MarginSdkError)
  })

  test('the balance only changes the up-front pull of a WETH sale', () => {
    const buy = buildV4NativePoolExactOutRoute({
      poolKey: NATIVE_POOL,
      input: USDC,
      output: WETH,
      ...BUY_WETH,
      recipient: ACCOUNT,
      weth9: WETH,
      poolManagerInputBalance: 1n,
    })
    expect(buy.inputs).toEqual([CAST_BUY_V4_SWAP, CAST_WRAP_OUTPUT_TO_ACCOUNT] as `0x${string}`[])
  })

  test('buying WETH: swap paid via Permit2, take the ETH into the UR, wrap exactly amountOut to the account', () => {
    const route = buildV4NativePoolExactOutRoute({
      poolKey: NATIVE_POOL,
      input: USDC,
      output: WETH,
      ...BUY_WETH,
      recipient: ACCOUNT,
      weth9: WETH,
    })
    expect(route.commands).toBe('0x100b') // V4_SWAP, WRAP_ETH
    expect(route.inputs).toEqual([CAST_BUY_V4_SWAP, CAST_WRAP_OUTPUT_TO_ACCOUNT] as `0x${string}`[])
  })

  test('buildV4ExactOutRoute dispatches a native pool when given weth9, and says what is missing otherwise', () => {
    const direct = buildV4NativePoolExactOutRoute({
      poolKey: NATIVE_POOL,
      input: USDC,
      output: WETH,
      ...BUY_WETH,
      recipient: ACCOUNT,
      weth9: WETH,
    })
    expect(
      buildV4ExactOutRoute({
        poolKey: NATIVE_POOL,
        input: USDC,
        output: WETH,
        ...BUY_WETH,
        recipient: ACCOUNT,
        weth9: WETH,
      })
    ).toEqual(direct)
    expect(() =>
      buildV4ExactOutRoute({ poolKey: NATIVE_POOL, input: USDC, output: WETH, ...BUY_WETH, recipient: ACCOUNT })
    ).toThrow(/pass weth9/)
  })

  test('rejects an ERC-20 pool, address(0) market tokens, and pairs off the pool', () => {
    const base = { ...BUY_WETH, recipient: ACCOUNT, weth9: WETH }
    expect(() => buildV4NativePoolExactOutRoute({ ...base, poolKey: POOL, input: USDC, output: WETH })).toThrow(
      /not a native pool/
    )
    expect(() => buildV4NativePoolExactOutRoute({ ...base, poolKey: NATIVE_POOL, input: ZERO, output: USDC })).toThrow(
      MarginSdkError
    )
    expect(() =>
      buildV4NativePoolExactOutRoute({ ...base, poolKey: NATIVE_POOL, input: WETH, output: ACCOUNT })
    ).toThrow(MarginSdkError)
    expect(() => buildV4NativePoolExactOutRoute({ ...base, poolKey: NATIVE_POOL, input: USDC, output: USDC })).toThrow(
      MarginSdkError
    )
    expect(() =>
      buildV4NativePoolExactOutRoute({ ...base, poolKey: NATIVE_POOL, input: USDC, output: WETH, recipient: ZERO })
    ).toThrow(MarginSdkError)
  })

  test('command bytes and recipient sentinels match the Universal Router', () => {
    expect(UR_COMMAND_PERMIT2_TRANSFER_FROM).toBe(0x02)
    expect(UR_COMMAND_WRAP_ETH).toBe(0x0b)
    expect(UR_COMMAND_UNWRAP_WETH).toBe(0x0c)
    expect(UR_COMMAND_V4_SWAP).toBe(0x10)
    expect(MSG_SENDER).toBe('0x0000000000000000000000000000000000000001')
    expect(ADDRESS_THIS).toBe('0x0000000000000000000000000000000000000002')
    expect(CONTRACT_BALANCE).toBe(1n << 255n)
  })
})

const RESOLUTION: AmountResolution = { resolver: '0x3333333333333333333333333333333333333333', context: '0xdeadbeef' }

/** Ground truth from `cast abi-encode 'f(address,bytes)' 0x3333…3333 0xdeadbeef`, the `RESOLVE` input shape. */
const CAST_RESOLVE_INPUT =
  '0x000000000000000000000000333333333333333333333333333333333333333300000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000004deadbeef00000000000000000000000000000000000000000000000000000000'

/** Decodes the `amountOut` and `amountInMaximum` a `V4_SWAP` input's exact-output swap carries. */
function decodeSwapAmounts(v4SwapInput: `0x${string}`): { amountOut: bigint; amountInMaximum: bigint } {
  const [, params] = decodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], v4SwapInput)
  const [swap] = decodeAbiParameters([...ACTION_ABI[V4RouterAction.SWAP_EXACT_OUT_SINGLE]], params[0]!)
  const { amountOut, amountInMaximum } = swap as { amountOut: bigint; amountInMaximum: bigint }
  return { amountOut, amountInMaximum }
}

describe('RESOLVE (Universal Router 2.3.0+)', () => {
  test('command byte and sentinel match the Universal Router', () => {
    expect(UR_COMMAND_RESOLVE).toBe(0x15)
    expect(USE_RESOLVED_AMOUNT).toBe(MAX_UINT128)
  })

  test('encodes the RESOLVE input like cast abi-encode', () => {
    expect(encodeResolveInput(RESOLUTION)).toBe(CAST_RESOLVE_INPUT)
  })

  test('ERC-20 pool: prepends RESOLVE and swaps the sentinel in for amountOut, keeping the cap literal', () => {
    const route = buildV4ExactOutRoute({
      poolKey: POOL,
      input: USDC,
      output: WETH,
      resolveAmountOut: RESOLUTION,
      amountInMaximum: 3_000n * 10n ** 6n,
      recipient: ACCOUNT,
    })
    expect(route.commands).toBe('0x1510')
    expect(route.inputs).toHaveLength(2)
    expect(route.inputs[0]).toBe(CAST_RESOLVE_INPUT)
    expect(decodeSwapAmounts(route.inputs[1]!)).toEqual({
      amountOut: USE_RESOLVED_AMOUNT,
      amountInMaximum: 3_000n * 10n ** 6n,
    })
  })

  test('prependResolve puts RESOLVE first on any route and leaves the rest untouched', () => {
    const route = { commands: '0x0b10' as const, inputs: ['0xaa', '0xbb'] as `0x${string}`[] }
    expect(prependResolve(route, RESOLUTION)).toEqual({
      commands: '0x150b10',
      inputs: [CAST_RESOLVE_INPUT, '0xaa', '0xbb'],
    })
  })

  test('native pool, buying WETH: the swap and the WRAP_ETH to the account both read the resolved amount', () => {
    const route = buildV4NativePoolExactOutRoute({
      poolKey: NATIVE_POOL,
      input: USDC,
      output: WETH,
      resolveAmountOut: RESOLUTION,
      amountInMaximum: BUY_WETH.amountInMaximum,
      recipient: ACCOUNT,
      weth9: WETH,
    })
    expect(route.commands).toBe('0x15100b')
    expect(route.inputs[0]).toBe(CAST_RESOLVE_INPUT)
    expect(decodeSwapAmounts(route.inputs[1]!).amountOut).toBe(USE_RESOLVED_AMOUNT)
    expect(decodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], route.inputs[2]!)).toEqual([
      ACCOUNT,
      USE_RESOLVED_AMOUNT,
    ])
  })

  test('native pool, selling WETH: only the swap reads the resolved amount; the Permit2 pull stays the cap', () => {
    const route = buildV4NativePoolExactOutRoute({
      poolKey: NATIVE_POOL,
      input: WETH,
      output: USDC,
      resolveAmountOut: RESOLUTION,
      amountInMaximum: SELL_WETH.amountInMaximum,
      recipient: ACCOUNT,
      weth9: WETH,
    })
    expect(route.commands).toBe('0x15020c100b')
    expect(route.inputs[1]).toBe(CAST_SELL_PERMIT2_TRANSFER_FROM)
    expect(decodeSwapAmounts(route.inputs[3]!).amountOut).toBe(USE_RESOLVED_AMOUNT)
    expect(route.inputs[4]).toBe(CAST_WRAP_CHANGE_TO_SENDER)
  })

  test('fixed routes are unchanged: no RESOLVE command unless resolveAmountOut is set', () => {
    const route = buildV4ExactOutRoute({
      poolKey: POOL,
      input: USDC,
      output: WETH,
      amountOut: 10n ** 18n,
      amountInMaximum: 3_000n * 10n ** 6n,
      recipient: ACCOUNT,
    })
    expect(route.commands).toBe('0x10')
    expect(route.inputs[0]).toBe(CAST_ROUTE_INPUT as `0x${string}`)
  })

  test('rejects a literal amount equal to the sentinel wherever the Universal Router would resolve it', () => {
    const literal = (amountOut: bigint, amountInMaximum: bigint) =>
      buildV4ExactOutRoute({ poolKey: POOL, input: USDC, output: WETH, amountOut, amountInMaximum, recipient: ACCOUNT })
    expect(() => literal(MAX_UINT128, 1n)).toThrow(/USE_RESOLVED_AMOUNT/)
    // amountInMaximum is a cap inside the v4 swap, which the Universal Router never resolves
    expect(decodeSwapAmounts(literal(1n, MAX_UINT128).inputs[0]!).amountInMaximum).toBe(MAX_UINT128)
    // but the native sell path also pulls it via PERMIT2_TRANSFER_FROM, which does resolve
    expect(() =>
      buildV4NativePoolExactOutRoute({
        poolKey: NATIVE_POOL,
        input: WETH,
        output: USDC,
        amountOut: 1n,
        amountInMaximum: MAX_UINT128,
        recipient: ACCOUNT,
        weth9: WETH,
      })
    ).toThrow(/USE_RESOLVED_AMOUNT/)
  })

  test('requires exactly one of amountOut and resolveAmountOut, and a non-zero resolver', () => {
    const base = { poolKey: POOL, input: USDC, output: WETH, amountInMaximum: 1n, recipient: ACCOUNT }
    const both = { ...base, amountOut: 1n, resolveAmountOut: RESOLUTION } as unknown as Parameters<
      typeof buildV4ExactOutRoute
    >[0]
    const neither = base as unknown as Parameters<typeof buildV4ExactOutRoute>[0]
    expect(() => buildV4ExactOutRoute(both)).toThrow(/not both/)
    expect(() => buildV4ExactOutRoute(neither)).toThrow(/amountOut is required/)
    expect(() => buildV4ExactOutRoute({ ...base, resolveAmountOut: { resolver: ZERO, context: '0x' } })).toThrow(
      MarginSdkError
    )
  })
})

describe('route builder guards', () => {
  const base = { poolKey: POOL, input: USDC, output: WETH, amountOut: 10n ** 18n, amountInMaximum: 3_000n * 10n ** 6n }
  const code = (fn: () => unknown): string | undefined => {
    try {
      fn()
    } catch (error) {
      return (error as MarginSdkError).code
    }
    return undefined
  }

  test('rejects a sentinel recipient (it would resolve to a router, not the account)', () => {
    expect(code(() => buildV4ExactOutRoute({ ...base, recipient: MSG_SENDER }))).toBe('INVALID_RECIPIENT')
    expect(code(() => buildV4ExactOutRoute({ ...base, recipient: ADDRESS_THIS }))).toBe('INVALID_RECIPIENT')
    const native: PoolKey = { ...POOL, currency0: ZERO, currency1: USDC }
    expect(
      code(() =>
        buildV4NativePoolExactOutRoute({
          ...base,
          poolKey: native,
          input: WETH,
          output: USDC,
          recipient: MSG_SENDER,
          weth9: WETH,
        })
      )
    ).toBe('INVALID_RECIPIENT')
  })

  test('rejects a zero amountInMaximum', () => {
    expect(code(() => buildV4ExactOutRoute({ ...base, recipient: ACCOUNT, amountInMaximum: 0n }))).toBe(
      'SLIPPAGE_BOUND_REQUIRED'
    )
  })
})
