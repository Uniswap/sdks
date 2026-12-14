import { type Address, type PublicClient } from 'viem'

import { LENDING_ADAPTER_ABI } from './abis.js'
import { getBlockTimeMs } from './chains.js'
import { WAD } from './constants.js'
import { MarginSdkError } from './errors.js'
import { MAX_SLIPPAGE_BPS, quoteCollateralForDebt, toUint128, withSlippageUp } from './math.js'
import { type Market } from './types.js'

/**
 * Interest-accrual estimation for sizing the full-close swap buffer. A close route must buy AT
 * LEAST the live debt, and debt keeps accruing between the quote and inclusion — but a Universal
 * Router route is static calldata, so the exact-output amount has to be fixed offchain. A flat
 * slippage buffer conflates two different risks (swap price movement vs. interest accrual) and is
 * wrong in both directions: too small on a high-utilization market, pure over-buy on a quiet one.
 *
 * This module splits the accrual side out and sizes it from the position's own realized growth:
 * 1. {@link measureBorrowRatePerSecond} samples the interest-accrued debt (`adapter.positionOf`)
 *    at two blocks and derives the realized per-second growth rate. Venue-agnostic: the same
 *    read works on Morpho Blue, Aave v3, Aave v4, and Compound v3, and it prices in venue quirks
 *    (share rounding, premium-inclusive debt) that a nominal APR read would miss.
 * 2. {@link projectDebt} / {@link estimateInterestAccrual} compound the rate over the expected
 *    inclusion horizon (3-term Taylor of e^x, the same series Morpho accrues with).
 * 3. {@link sizeFullClose} composes both with the swap-slippage cap, mirroring `sizeDecrease`.
 */

/**
 * A chain's block time: a supported chain id (resolved through `BLOCK_TIME_MS`) or an explicit
 * milliseconds-per-block. There is no default: a mainnet 12-second assumption misstates L2
 * horizons by about 50x.
 */
export type BlockTime = { chainId: number } | { msPerBlock: bigint }

function resolveMsPerBlock(blockTime: BlockTime): bigint {
  // TypeScript enforces the shape; a plain-JavaScript caller can still omit it or pass a primitive
  if (typeof blockTime !== 'object' || blockTime === null) {
    throw new MarginSdkError(
      'INVALID_INPUT',
      `blockTime is required: { chainId } for a chain in BLOCK_TIME_MS or { msPerBlock } (a bigint), got ${String(
        blockTime
      )}`
    )
  }
  if ('msPerBlock' in blockTime) {
    if (typeof blockTime.msPerBlock !== 'bigint' || blockTime.msPerBlock <= 0n) {
      throw new MarginSdkError(
        'INVALID_INPUT',
        `msPerBlock must be a positive bigint, got ${String(blockTime.msPerBlock)}`
      )
    }
    return blockTime.msPerBlock
  }
  if (!('chainId' in blockTime) || typeof blockTime.chainId !== 'number') {
    throw new MarginSdkError('INVALID_INPUT', 'blockTime must hold a numeric chainId or a msPerBlock bigint')
  }
  return getBlockTimeMs(blockTime.chainId)
}

/** Converts a block-count horizon into seconds at the chain's block time, rounded up. */
export function blocksToSeconds(blocks: bigint, blockTime: BlockTime): bigint {
  if (blocks < 0n) throw new MarginSdkError('INVALID_INPUT', `blocks must be non-negative, got ${blocks}`)
  const ms = resolveMsPerBlock(blockTime)
  return (blocks * ms + 999n) / 1000n
}

/**
 * The wall-clock window {@link measureBorrowRatePerSecond} samples by default: 768 seconds, about
 * 64 mainnet blocks. Sized by time rather than blocks so the measured growth has the same
 * resolution on every chain.
 */
export const DEFAULT_RATE_LOOKBACK_SECONDS = 768n

/**
 * The interest a position accrues on `debtAmount` at `ratePerSecondWad` over `seconds`, rounded
 * up (a buffer must cover, never undershoot). Growth compounds with the 3-term Taylor expansion
 * of `e^(rate * seconds) - 1` — the exact series Morpho Blue accrues with, an upper bound on
 * Compound v3's linear accrual, and within dust of Aave's binomial compounding on any realistic
 * inclusion horizon (minutes, not months).
 */
export function estimateInterestAccrual(p: {
  /** The current debt, in the debt token's native decimals. */
  debtAmount: bigint
  /** The per-second borrow growth rate, WAD-scaled (1e18 == 100% per second). */
  ratePerSecondWad: bigint
  /** The horizon to accrue over, in seconds (see {@link blocksToSeconds}). */
  seconds: bigint
}): bigint {
  if (p.debtAmount < 0n || p.ratePerSecondWad < 0n || p.seconds < 0n) {
    throw new MarginSdkError('INVALID_INPUT', 'debtAmount, ratePerSecondWad, and seconds must be non-negative')
  }
  const x = p.ratePerSecondWad * p.seconds
  const secondTerm = (x * x) / (2n * WAD)
  const thirdTerm = (secondTerm * x) / (3n * WAD)
  const growth = x + secondTerm + thirdTerm
  // ceil: the buffer must cover the projected debt, so rounding always works against undershoot
  return (p.debtAmount * growth + WAD - 1n) / WAD
}

/** `debtAmount` projected forward by {@link estimateInterestAccrual} over the same horizon. */
export function projectDebt(p: { debtAmount: bigint; ratePerSecondWad: bigint; seconds: bigint }): bigint {
  return p.debtAmount + estimateInterestAccrual(p)
}

/** A realized borrow-rate measurement returned by {@link measureBorrowRatePerSecond}. */
export interface BorrowRateSample {
  /** The realized per-second growth rate of the position's debt, WAD-scaled. */
  ratePerSecondWad: bigint
  /** The wall-clock seconds between the two sampled blocks. */
  elapsedSeconds: bigint
  /** The interest-accrued debt at the lookback block. */
  debtBefore: bigint
  /** The interest-accrued debt at the latest block. */
  debtAfter: bigint
  /** The lookback block number the first sample was read at. */
  fromBlock: bigint
  /** The latest block number the second sample was read at. */
  toBlock: bigint
}

/**
 * Measures the position's realized per-second borrow growth by reading its interest-accrued debt
 * (`adapter.positionOf`) at two blocks `lookbackBlocks` apart. Venue-agnostic and
 * position-specific: whatever the venue's rate model, share rounding, or debt premium does shows
 * up in the measurement.
 *
 * The lookback window MUST NOT contain a mutation of this position. A repay inside the window
 * makes the debt shrink and this throws; a borrow inside the window silently inflates the
 * measured rate (a conservative failure for buffer sizing, but a wrong rate). After mutating a
 * position, measure with a `lookbackBlocks` small enough to start after the mutation.
 *
 * Without `lookbackBlocks` the window is {@link DEFAULT_RATE_LOOKBACK_SECONDS} at the block time
 * of `chainId` (or the client's chain): 64 blocks on mainnet, which non-archive nodes serve, but
 * thousands of blocks on an L2, which needs an RPC that serves historical state (hosted providers
 * generally do); a node that refuses the historical read throws `RPC_READ_FAILED`. Throws when the
 * debt did not grow across the window, since a measured zero would size the close buffer to
 * nothing. A market that genuinely accrues nothing (a zero-rate IRM) has no rate to measure: pass
 * `ratePerSecondWad: 0n` to {@link sizeFullClose} directly.
 */
export async function measureBorrowRatePerSecond(
  client: PublicClient,
  p: { adapter: Address; account: Address; market: Market; lookbackBlocks?: bigint; chainId?: number }
): Promise<BorrowRateSample> {
  const lookback = p.lookbackBlocks ?? defaultLookbackBlocks(p.chainId ?? client.chain?.id)
  if (lookback <= 0n) {
    throw new MarginSdkError('INVALID_INPUT', 'lookbackBlocks must be positive')
  }
  const toBlock = await client.getBlock()
  const fromBlockNumber = toBlock.number - lookback
  if (fromBlockNumber < 0n) {
    throw new MarginSdkError('INVALID_INPUT', `lookbackBlocks ${lookback} reaches below block 0`)
  }
  const positionAt = (blockNumber: bigint) =>
    client.readContract({
      address: p.adapter,
      abi: LENDING_ADAPTER_ABI,
      functionName: 'positionOf',
      args: [p.account, p.market],
      blockNumber,
    }) as Promise<readonly [bigint, bigint]>
  let fromBlock: Awaited<ReturnType<PublicClient['getBlock']>>
  let debtBefore: bigint
  let debtAfter: bigint
  try {
    fromBlock = await client.getBlock({ blockNumber: fromBlockNumber })
    ;[[, debtBefore], [, debtAfter]] = await Promise.all([positionAt(fromBlockNumber), positionAt(toBlock.number)])
  } catch (error) {
    const detail = (error as { shortMessage?: string }).shortMessage ?? (error as Error).message
    throw new MarginSdkError(
      'RPC_READ_FAILED',
      `could not read the position ${lookback} blocks back (block ${fromBlockNumber}): ${detail}. ` +
        'The RPC may not serve historical state: use one that does, or pass a smaller lookbackBlocks'
    )
  }

  const elapsedSeconds = toBlock.timestamp - fromBlock.timestamp
  if (elapsedSeconds <= 0n) {
    throw new MarginSdkError('INVALID_INPUT', 'sampled blocks are not separated in time; increase lookbackBlocks')
  }
  if (debtBefore === 0n) {
    throw new MarginSdkError(
      'INVALID_INPUT',
      'no debt at the lookback block (position opened or fully repaid inside the window) — shrink lookbackBlocks'
    )
  }
  if (debtAfter < debtBefore) {
    throw new MarginSdkError(
      'INVALID_INPUT',
      'debt decreased across the window (a repay landed inside it) — shrink lookbackBlocks past the mutation'
    )
  }

  if (debtAfter === debtBefore) {
    throw new MarginSdkError(
      'INVALID_INPUT',
      `debt did not grow across the ${elapsedSeconds}s window, so the rate is unmeasurable at this resolution; ` +
        'lengthen lookbackBlocks, or for a zero-rate market pass ratePerSecondWad 0n to sizeFullClose'
    )
  }

  // ceil: an understated rate undersizes the close buffer, an overstated one only over-buys dust
  const denominator = debtBefore * elapsedSeconds
  return {
    ratePerSecondWad: ((debtAfter - debtBefore) * WAD + denominator - 1n) / denominator,
    elapsedSeconds,
    debtBefore,
    debtAfter,
    fromBlock: fromBlockNumber,
    toBlock: toBlock.number,
  }
}

function defaultLookbackBlocks(chainId: number | undefined): bigint {
  if (chainId === undefined) {
    throw new MarginSdkError(
      'INVALID_INPUT',
      'pass lookbackBlocks or chainId (the client has no chain): the default window depends on the block time'
    )
  }
  const ms = getBlockTimeMs(chainId)
  return (DEFAULT_RATE_LOOKBACK_SECONDS * 1000n + ms - 1n) / ms
}

/**
 * Sizes a full close: the accrual-buffered exact-output the route must buy (`debtToBuy`) and the
 * slippage-buffered collateral cap (`maxCollateralIn`), keeping the two risks separately priced.
 * `debtToBuy` is the route's `amountOut` (and what the router's coverage assert is measured
 * against); `maxCollateralIn` is the binding spend cap. The over-buy is now just the projected
 * accrual plus `extraBufferBps`, instead of a flat slippage haircut on the whole debt.
 */
export function sizeFullClose(p: {
  /** The current debt (read via `describePosition`/`positionOf`), in native decimals. */
  debtAmount: bigint
  /** The per-second borrow rate, from {@link measureBorrowRatePerSecond} or the caller's own source. */
  ratePerSecondWad: bigint
  /** The expected blocks until inclusion. */
  horizonBlocks: bigint
  /** The chain's block time, converting `horizonBlocks` to seconds. Required: L2 blocks are sub-second. */
  blockTime: BlockTime
  /**
   * Safety margin in bps on top of the projection (default 1), covering rate drift between the
   * measurement and inclusion and venue rounding at wei scale.
   */
  extraBufferBps?: number
  /** Quoted price: collateral-wei per one whole debt token (see `sizeDecrease`). */
  priceCollateralPerDebtToken: bigint
  /** The debt token's decimals. */
  debtDecimals: number
  /** Swap-slippage headroom in bps applied to the quoted collateral cost. */
  slippageBps: number
  /** Raises the slippage ceiling (default 1_000 bps, at most 10_000). */
  maxSlippageBps?: number
}): { debtToBuy: bigint; maxCollateralIn: bigint; accrualBuffer: bigint } {
  if (p.debtAmount <= 0n) {
    throw new MarginSdkError('INVALID_AMOUNT', 'debtAmount must be positive (a zero-debt close is swap-free)')
  }
  const projected = projectDebt({
    debtAmount: p.debtAmount,
    ratePerSecondWad: p.ratePerSecondWad,
    seconds: blocksToSeconds(p.horizonBlocks, p.blockTime),
  })
  // a buffer, not slippage: allowed up to 100% without raising the slippage ceiling
  const debtToBuy = toUint128(
    withSlippageUp(projected, p.extraBufferBps ?? 1, { maxSlippageBps: MAX_SLIPPAGE_BPS }),
    'debtToBuy'
  )
  const quoted = quoteCollateralForDebt({
    debtAmount: debtToBuy,
    priceCollateralPerDebtToken: p.priceCollateralPerDebtToken,
    debtDecimals: p.debtDecimals,
    rounding: 'up',
  })
  return {
    debtToBuy,
    maxCollateralIn: toUint128(
      withSlippageUp(quoted, p.slippageBps, { maxSlippageBps: p.maxSlippageBps }),
      'maxCollateralIn'
    ),
    accrualBuffer: debtToBuy - p.debtAmount,
  }
}
