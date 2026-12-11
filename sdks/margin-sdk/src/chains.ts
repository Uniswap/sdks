import { MarginSdkError } from './errors.js'

/**
 * Chains where the margin trading periphery is deployed. Values are numeric chain ids so the SDK
 * stays framework-agnostic: callers map their own chain enum (e.g. sdk-core `ChainId`, a proto
 * chain id, or wagmi's `chain.id`) to a number before calling in.
 */
export enum SupportedChainId {
  MAINNET = 1,
  BASE = 8453,
  ARBITRUM_ONE = 42161,
  ROBINHOOD_CHAIN = 4663,
}

const SUPPORTED_CHAIN_IDS = new Set<number>(
  Object.values(SupportedChainId).filter((v): v is number => typeof v === 'number')
)

/** Whether the margin stack is deployed on `chainId` (i.e. {@link getMarginAddresses} resolves). */
export function isMarginSupportedChain(chainId: number): chainId is SupportedChainId {
  return SUPPORTED_CHAIN_IDS.has(chainId)
}

/**
 * Average block time per chain in milliseconds, measured onchain over at least 10_000 blocks in
 * 2026-12 and rounded up (rounding up overstates an inclusion horizon, which only enlarges an
 * accrual buffer). Converts block horizons and lookbacks to wall-clock time: L2 blocks are
 * sub-second, so a mainnet 12-second default would misstate them about 50x.
 */
export const BLOCK_TIME_MS: Readonly<Record<SupportedChainId, bigint>> = {
  [SupportedChainId.MAINNET]: 12_000n,
  [SupportedChainId.BASE]: 200n,
  [SupportedChainId.ARBITRUM_ONE]: 270n,
  [SupportedChainId.ROBINHOOD_CHAIN]: 110n,
}

/** The average block time of a supported chain in milliseconds (see {@link BLOCK_TIME_MS}). */
export function getBlockTimeMs(chainId: number): bigint {
  if (!isMarginSupportedChain(chainId)) {
    throw new MarginSdkError(
      'UNSUPPORTED_CHAIN',
      `no block time is known for chain ${chainId}; pass a BlockTime of { msPerBlock } (or lookbackBlocks when measuring a rate)`
    )
  }
  return BLOCK_TIME_MS[chainId]
}
