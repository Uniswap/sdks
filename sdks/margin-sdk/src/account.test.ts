import { describe, expect, test } from 'bun:test'
import { type Address, keccak256 } from 'viem'

import {
  cloneInitCode,
  getMarginAccountAddress,
  marginAccountArgs,
  marginAccountSalt,
  predictMarginAccountAddress,
} from './account.js'
import { MARGIN_ADDRESSES } from './addresses.js'
import { SupportedChainId } from './chains.js'
import { MarginSdkError } from './errors.js'

const MAINNET = MARGIN_ADDRESSES[SupportedChainId.MAINNET]!
const ROUTER = MAINNET.marginRouter
const IMPL = MAINNET.marginAccountImplementation

/**
 * Ground truth: `MarginRouter.accountOf(owner, subId)` read from the live router
 * (0x000000000291f27af8FCFC5ba9998398EAbDB6A8, the 2026-12-01 CreateX deployment) on mainnet and
 * on Base on 2026-12-07, with identical results: the router and the implementation have the same
 * address on every chain, so an owner's accounts do too.
 */
const ONCHAIN_VECTORS: ReadonlyArray<[Address, bigint, Address]> = [
  ['0x0000000000000000000000000000000000000001', 0n, '0x8249697214eCC9c7E3E28e3CCD2A0eFF02e21cd9'],
  ['0x0000000000000000000000000000000000000001', 1n, '0x0655cc9B22b8B3953EAa70FDE4373b54065e04e3'],
  ['0x0000000000000000000000000000000000000001', 42n, '0x53Bf5EF84b4943C705A2e5d39b69f983098B71b3'],
  ['0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', 0n, '0xfC362365Ab27959d752Cd466B68D4D8F226C2f7C'],
  ['0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', 1n, '0x659F4991cfd798B252BD70A25a68964e34D43627'],
  ['0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', 42n, '0xF4e3F37bcf62f55c662EBECE8b570d610eA34bea'],
  ['0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B', 0n, '0x8e33C2a26ebfD7975C5376F467055a73f121B7B6'],
  ['0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B', 1n, '0x489400E187637036698e2b3e3B4eB091DfF9cF57'],
  ['0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B', 42n, '0x0709beE21f4c2E9556E48550655F45CA58B4143e'],
]

describe('predictMarginAccountAddress', () => {
  test('matches the live router accountOf for every vector', () => {
    for (const [owner, subId, expected] of ONCHAIN_VECTORS) {
      expect(predictMarginAccountAddress({ owner, subId, marginRouter: ROUTER, accountImplementation: IMPL })).toBe(
        expected
      )
    }
  })

  test('getMarginAccountAddress resolves the mainnet deployment', () => {
    expect(getMarginAccountAddress(1, '0x0000000000000000000000000000000000000001', 42n)).toBe(
      '0x53Bf5EF84b4943C705A2e5d39b69f983098B71b3'
    )
  })

  test('getMarginAccountAddress defaults subId to 0', () => {
    expect(getMarginAccountAddress(1, '0x0000000000000000000000000000000000000001')).toBe(
      '0x8249697214eCC9c7E3E28e3CCD2A0eFF02e21cd9'
    )
  })

  test('getMarginAccountAddress gives the same account on every deployed chain', () => {
    for (const chainId of [SupportedChainId.BASE, SupportedChainId.ARBITRUM_ONE, SupportedChainId.ROBINHOOD_CHAIN]) {
      expect(getMarginAccountAddress(chainId, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', 1n)).toBe(
        '0x659F4991cfd798B252BD70A25a68964e34D43627'
      )
    }
  })

  test('getMarginAccountAddress throws UNSUPPORTED_CHAIN off-deployment', () => {
    expect(() => getMarginAccountAddress(84532, '0x0000000000000000000000000000000000000001')).toThrow(MarginSdkError)
  })

  test('addresses are distinct per owner and per subId', () => {
    const a = predictMarginAccountAddress({
      owner: '0x0000000000000000000000000000000000000001',
      subId: 0n,
      marginRouter: ROUTER,
      accountImplementation: IMPL,
    })
    const b = predictMarginAccountAddress({
      owner: '0x0000000000000000000000000000000000000001',
      subId: 1n,
      marginRouter: ROUTER,
      accountImplementation: IMPL,
    })
    const c = predictMarginAccountAddress({
      owner: '0x0000000000000000000000000000000000000002',
      subId: 0n,
      marginRouter: ROUTER,
      accountImplementation: IMPL,
    })
    expect(new Set([a, b, c]).size).toBe(3)
  })
})

describe('CWIA building blocks', () => {
  const OWNER: Address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'

  test('args are abi.encode(owner, manager)', () => {
    const args = marginAccountArgs(OWNER, ROUTER)
    expect(args).toBe(
      `0x${'0'.repeat(24)}${OWNER.slice(2).toLowerCase()}${'0'.repeat(24)}${ROUTER.slice(2).toLowerCase()}`
    )
  })

  test('salt is keccak256(abi.encode(owner, manager, subId))', () => {
    const salt = marginAccountSalt(OWNER, ROUTER, 7n)
    expect(salt).toBe(
      keccak256(
        `0x${'0'.repeat(24)}${OWNER.slice(2).toLowerCase()}${'0'.repeat(24)}${ROUTER.slice(
          2
        ).toLowerCase()}${'0'.repeat(63)}7`
      )
    )
  })

  test('initcode is the Solady CWIA layout with a 0x2d+args runtime length', () => {
    const args = marginAccountArgs(OWNER, ROUTER)
    const initCode = cloneInitCode(IMPL, args)
    // 20-byte prologue + 20-byte implementation + 15-byte suffix + 64-byte args
    expect((initCode.length - 2) / 2).toBe(20 + 20 + 15 + 64)
    // runtime length = 0x2d + 64 = 0x6d, PUSH2-encoded after the 0x61 opcode
    expect(initCode.slice(0, 8)).toBe('0x61006d')
    expect(initCode.toLowerCase()).toContain(IMPL.slice(2).toLowerCase())
    expect(initCode.toLowerCase().endsWith(args.slice(2).toLowerCase())).toBe(true)
  })

  test('rejects oversized immutable args', () => {
    expect(() => cloneInitCode(IMPL, `0x${'00'.repeat(0xffd3)}`)).toThrow(MarginSdkError)
  })
})
