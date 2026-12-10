import { describe, expect, test } from 'bun:test'
import { parseUnits } from 'viem'

import { sizeFullClose } from './accrual.js'
import { MAX_UINT128, MAX_UINT256, WAD } from './constants.js'
import { MarginSdkError } from './errors.js'
import {
  collateralToBuyForLeverage,
  collateralToBuyForLeverageCap,
  estimateLtv,
  healthFactor,
  impliedLtv,
  leverageForLtv,
  parseLeverageX18,
  quoteCollateralForDebt,
  quoteDebtForCollateral,
  sizeDecrease,
  sizeIncrease,
  sizeIncreaseForLeverageCap,
  toUint128,
  totalExposure,
  withSlippageDown,
  withSlippageUp,
} from './math.js'

describe('parseLeverageX18', () => {
  test('parses numbers and strings', () => {
    expect(parseLeverageX18(2)).toBe(2n * WAD)
    expect(parseLeverageX18('2.5')).toBe(25n * 10n ** 17n)
    expect(parseLeverageX18(1)).toBe(WAD)
  })

  test('rejects sub-1x leverage (LeverageBelowOne mirror)', () => {
    expect(() => parseLeverageX18(0.5)).toThrow(MarginSdkError)
    expect(() => parseLeverageX18('0.99')).toThrow(MarginSdkError)
    expect(() => parseLeverageX18(NaN)).toThrow(MarginSdkError)
  })
})

describe('leverage & exposure', () => {
  const equity = parseUnits('1', 18) // 1 WETH

  test('2x doubles exposure and buys equity-worth of collateral', () => {
    expect(totalExposure(equity, 2n * WAD)).toBe(2n * equity)
    expect(collateralToBuyForLeverage(equity, 2n * WAD)).toBe(equity)
  })

  test('1x buys nothing', () => {
    expect(collateralToBuyForLeverage(equity, WAD)).toBe(0n)
  })

  test('impliedLtv: 2x≈50%, 3x≈67%, 4x≈75%', () => {
    expect(impliedLtv(2n * WAD)).toBe(5n * 10n ** 17n)
    expect(impliedLtv(3n * WAD)).toBe(666666666666666666n)
    expect(impliedLtv(4n * WAD)).toBe(75n * 10n ** 16n)
    expect(impliedLtv(WAD)).toBe(0n)
  })

  test('leverageForLtv inverts impliedLtv', () => {
    expect(leverageForLtv(5n * 10n ** 17n)).toBe(2n * WAD)
    expect(leverageForLtv(75n * 10n ** 16n)).toBe(4n * WAD)
    // the mainnet Morpho WETH/USDC LLTV: 86% → ~7.14x
    expect(leverageForLtv(86n * 10n ** 16n)).toBe(7142857142857142857n)
    expect(() => leverageForLtv(WAD)).toThrow(MarginSdkError)
  })

  test('healthFactor mirrors describePosition semantics', () => {
    expect(healthFactor(86n * 10n ** 16n, 43n * 10n ** 16n)).toBe(2n * WAD)
    expect(healthFactor(86n * 10n ** 16n, 0n)).toBe(MAX_UINT256)
  })
})

describe('quotes & slippage (decimal-aware)', () => {
  test('long quote: WETH amount → USDC cost at 3000 USDC/WETH', () => {
    expect(
      quoteDebtForCollateral({
        collateralAmount: parseUnits('1', 18),
        priceDebtPerCollateralToken: parseUnits('3000', 6),
        collateralDecimals: 18,
      })
    ).toBe(parseUnits('3000', 6))
  })

  test('short quote (reversed decimals): USDC amount → WETH cost at 1/3000 WETH/USDC', () => {
    expect(
      quoteCollateralForDebt({
        debtAmount: parseUnits('3000', 6),
        priceCollateralPerDebtToken: parseUnits('0.000333333333333333', 18),
        debtDecimals: 6,
      })
    ).toBe(999999999999999000n) // ≈1 WETH, floor-rounded
  })

  test('slippage helpers', () => {
    expect(withSlippageUp(10_000n, 50)).toBe(10_050n)
    expect(withSlippageDown(10_000n, 50)).toBe(9_950n)
    expect(() => withSlippageUp(1n, -1)).toThrow(MarginSdkError)
    expect(() => withSlippageDown(1n, 10_001)).toThrow(MarginSdkError)
  })

  test('toUint128 bounds', () => {
    expect(toUint128(MAX_UINT128)).toBe(MAX_UINT128)
    expect(() => toUint128(MAX_UINT128 + 1n)).toThrow(MarginSdkError)
    expect(() => toUint128(-1n)).toThrow(MarginSdkError)
  })
})

describe('sizeIncrease (docs §7.3 example)', () => {
  test('1 WETH equity, 2x, 3000 USDC/WETH, 50 bps', () => {
    const { collateralToBuy, maxDebtIn, totalCollateral } = sizeIncrease({
      equity: parseUnits('1', 18),
      leverageX18: parseLeverageX18(2),
      priceDebtPerCollateralToken: parseUnits('3000', 6),
      collateralDecimals: 18,
      slippageBps: 50,
    })
    expect(collateralToBuy).toBe(parseUnits('1', 18))
    expect(maxDebtIn).toBe(parseUnits('3015', 6))
    expect(totalCollateral).toBe(parseUnits('2', 18))
  })

  test('short ETH sizing (6-decimal collateral, 18-decimal debt)', () => {
    // 3000 USDC equity at 2x: buy 3000 more USDC, paying WETH at 3000 USDC/WETH ≈ 1 WETH
    const { collateralToBuy, maxDebtIn } = sizeIncrease({
      equity: parseUnits('3000', 6),
      leverageX18: parseLeverageX18(2),
      priceDebtPerCollateralToken: parseUnits('0.000333333333333333', 18),
      collateralDecimals: 6,
      slippageBps: 100,
    })
    expect(collateralToBuy).toBe(parseUnits('3000', 6))
    expect(maxDebtIn).toBe(1009999999999998990n) // ≈1.01 WETH
  })

  test('rejects 1x (nothing to buy) and zero equity', () => {
    expect(() =>
      sizeIncrease({
        equity: parseUnits('1', 18),
        leverageX18: WAD,
        priceDebtPerCollateralToken: parseUnits('3000', 6),
        collateralDecimals: 18,
        slippageBps: 50,
      })
    ).toThrow(MarginSdkError)
    expect(() =>
      sizeIncrease({
        equity: 0n,
        leverageX18: 2n * WAD,
        priceDebtPerCollateralToken: parseUnits('3000', 6),
        collateralDecimals: 18,
        slippageBps: 50,
      })
    ).toThrow(MarginSdkError)
  })
})

describe('sizeIncreaseForLeverageCap', () => {
  // 1 ETH equity, 2x, 2000 USDC/WETH quote, 1% slippage: buy 0.9804 ETH for at most 1980.39 USDC
  const example = {
    equity: parseUnits('1', 18),
    leverageX18: parseLeverageX18(2),
    priceDebtPerCollateralToken: parseUnits('2000', 6),
    collateralDecimals: 18,
    slippageBps: 100,
  }

  test('buys less than the quote sizing so the worst fill lands on the target', () => {
    const sized = sizeIncreaseForLeverageCap(example)
    expect(sized.collateralToBuy).toBe(980392156862745098n) // 1 / 1.02 ETH
    expect(sized.maxDebtIn).toBe(1980392158n) // 1980.39 USDC; the quote and the headroom each round up
    // impliedLtv, nudged up by the cap's rounding at the debt token's decimals
    expect(sized.maxLtvAfter).toBeGreaterThanOrEqual(impliedLtv(example.leverageX18))
    expect(sized.maxLtvAfter - impliedLtv(example.leverageX18)).toBeLessThan(10n ** 10n)
    expect(sized.totalCollateral).toBe(example.equity + sized.collateralToBuy)
    expect(sized.leverageAtQuoteX18).toBe(1980392156862745098n) // 1.98x at a perfect fill
    expect(sized.collateralToBuy).toBeLessThan(sizeIncrease(example).collateralToBuy)
  })

  test('the worst fill sits on the bound and a better fill sits below it', () => {
    const sized = sizeIncreaseForLeverageCap(example)
    const ltvAt = (debtAmount: bigint) =>
      estimateLtv({
        collateralAmount: sized.totalCollateral,
        debtAmount,
        priceDebtPerCollateralToken: example.priceDebtPerCollateralToken,
        collateralDecimals: example.collateralDecimals,
      })
    const worstFill = ltvAt(sized.maxDebtIn)
    expect(worstFill).toBeLessThanOrEqual(sized.maxLtvAfter)
    expect(worstFill).toBeGreaterThan(sized.maxLtvAfter - 10n ** 12n) // tight, not loose
    const quoteFill = ltvAt(withSlippageDown(sized.maxDebtIn, 100))
    expect(quoteFill).toBeLessThan(worstFill)
  })

  test('holds for other targets and budgets (3x at 50 bps, 5x at 300 bps)', () => {
    for (const [leverage, slippageBps] of [
      [3, 50],
      [5, 300],
    ] as const) {
      const sized = sizeIncreaseForLeverageCap({ ...example, leverageX18: parseLeverageX18(leverage), slippageBps })
      const worstFill = estimateLtv({
        collateralAmount: sized.totalCollateral,
        debtAmount: sized.maxDebtIn,
        priceDebtPerCollateralToken: example.priceDebtPerCollateralToken,
        collateralDecimals: example.collateralDecimals,
      })
      expect(worstFill).toBeLessThanOrEqual(sized.maxLtvAfter)
      expect(worstFill).toBeGreaterThan(sized.maxLtvAfter - 10n ** 12n)
      expect(sized.leverageAtQuoteX18).toBeLessThan(parseLeverageX18(leverage))
    }
  })

  test('zero slippage reduces to the quote sizing', () => {
    const capped = sizeIncreaseForLeverageCap({ ...example, slippageBps: 0 })
    const plain = sizeIncrease({ ...example, slippageBps: 0 })
    expect(capped.collateralToBuy).toBe(plain.collateralToBuy)
    expect(capped.maxDebtIn).toBe(plain.maxDebtIn)
    expect(capped.leverageAtQuoteX18).toBe(example.leverageX18)
    expect(collateralToBuyForLeverageCap(example.equity, example.leverageX18, 0)).toBe(
      collateralToBuyForLeverage(example.equity, example.leverageX18)
    )
  })

  test('short sizing (6-decimal collateral, 18-decimal debt)', () => {
    const sized = sizeIncreaseForLeverageCap({
      equity: parseUnits('3000', 6),
      leverageX18: parseLeverageX18(2),
      priceDebtPerCollateralToken: parseUnits('0.000333333333333333', 18),
      collateralDecimals: 6,
      slippageBps: 100,
    })
    expect(sized.collateralToBuy).toBe(2941176470n) // 3000 / 1.02 USDC
    expect(sized.maxDebtIn).toBe(990196078233332344n) // about 0.99 WETH; the quote and the headroom each round up
  })

  test('rejects 1x (nothing to buy), zero equity and bad slippage', () => {
    expect(() => sizeIncreaseForLeverageCap({ ...example, leverageX18: WAD })).toThrow(MarginSdkError)
    expect(() => sizeIncreaseForLeverageCap({ ...example, equity: 0n })).toThrow(MarginSdkError)
    expect(() => sizeIncreaseForLeverageCap({ ...example, slippageBps: -1 })).toThrow(MarginSdkError)
  })
})

describe('sizeDecrease', () => {
  test('caps collateral sold for a debt repay plus headroom', () => {
    const { maxCollateralIn } = sizeDecrease({
      debtToRepay: parseUnits('3000', 6),
      priceCollateralPerDebtToken: parseUnits('0.000333333333333333', 18),
      debtDecimals: 6,
      slippageBps: 100,
    })
    expect(maxCollateralIn).toBe(1009999999999998990n)
  })

  test('rejects zero debt', () => {
    expect(() =>
      sizeDecrease({ debtToRepay: 0n, priceCollateralPerDebtToken: 1n, debtDecimals: 6, slippageBps: 0 })
    ).toThrow(MarginSdkError)
  })
})

describe('estimateLtv', () => {
  test('2 WETH collateral, 3000 USDC debt at 3000 USDC/WETH → 50%', () => {
    expect(
      estimateLtv({
        collateralAmount: parseUnits('2', 18),
        debtAmount: parseUnits('3000', 6),
        priceDebtPerCollateralToken: parseUnits('3000', 6),
        collateralDecimals: 18,
      })
    ).toBe(5n * 10n ** 17n)
  })
})

describe('swap caps round up (a fill at exactly the quote must fit)', () => {
  test("reviewer's example: 0 bps cap covers the exact cost", () => {
    const equity = 333333333333333333n
    const price = 3000500001n
    const { collateralToBuy, maxDebtIn } = sizeIncrease({
      equity,
      leverageX18: 2n * WAD,
      priceDebtPerCollateralToken: price,
      collateralDecimals: 18,
      slippageBps: 0,
    })
    // exact cost is about 1000166667.0003: the floor (1000166666) sat 1 wei short
    expect(maxDebtIn * 10n ** 18n).toBeGreaterThanOrEqual(collateralToBuy * price)
    expect(maxDebtIn).toBe(1000166667n)
  })

  test('quotes floor by default and ceil on request', () => {
    const p = { collateralAmount: 1n, priceDebtPerCollateralToken: 1n, collateralDecimals: 1 }
    expect(quoteDebtForCollateral(p)).toBe(0n)
    expect(quoteDebtForCollateral({ ...p, rounding: 'up' })).toBe(1n)
    const q = { debtAmount: 1n, priceCollateralPerDebtToken: 1n, debtDecimals: 1 }
    expect(quoteCollateralForDebt(q)).toBe(0n)
    expect(quoteCollateralForDebt({ ...q, rounding: 'up' })).toBe(1n)
  })

  test('withSlippageUp rounds up; exact multiples stay exact', () => {
    expect(withSlippageUp(1n, 1)).toBe(2n)
    expect(withSlippageUp(10_000n, 50)).toBe(10_050n)
  })

  test('sizeDecrease and sizeFullClose cover the exact cost at 0 bps', () => {
    const price = 333333333333333n // WETH-wei per whole USDC, not a divisor of 1e6
    const debt = 1_000_001n
    const { maxCollateralIn } = sizeDecrease({
      debtToRepay: debt,
      priceCollateralPerDebtToken: price,
      debtDecimals: 6,
      slippageBps: 0,
    })
    expect(maxCollateralIn * 10n ** 6n).toBeGreaterThanOrEqual(debt * price)
    const close = sizeFullClose({
      debtAmount: debt,
      ratePerSecondWad: 0n,
      horizonBlocks: 0n,
      blockTime: { chainId: 1 },
      extraBufferBps: 0,
      priceCollateralPerDebtToken: price,
      debtDecimals: 6,
      slippageBps: 0,
    })
    expect(close.maxCollateralIn * 10n ** 6n).toBeGreaterThanOrEqual(close.debtToBuy * price)
  })
})

describe('slippage ceiling', () => {
  const sizing = {
    equity: 10n ** 18n,
    leverageX18: 2n * WAD,
    priceDebtPerCollateralToken: parseUnits('3000', 6),
    collateralDecimals: 18,
  }
  const code = (fn: () => unknown): string | undefined => {
    try {
      fn()
    } catch (error) {
      return (error as MarginSdkError).code
    }
    return undefined
  }

  test('rejects more than 1_000 bps by default across every cap helper', () => {
    expect(code(() => withSlippageUp(1n, 1_001))).toBe('INVALID_SLIPPAGE')
    expect(code(() => sizeIncrease({ ...sizing, slippageBps: 20_000 }))).toBe('INVALID_SLIPPAGE')
    expect(code(() => sizeIncreaseForLeverageCap({ ...sizing, slippageBps: 1_001 }))).toBe('INVALID_SLIPPAGE')
    expect(
      code(() =>
        sizeDecrease({ debtToRepay: 1n, priceCollateralPerDebtToken: 1n, debtDecimals: 0, slippageBps: 1_001 })
      )
    ).toBe('INVALID_SLIPPAGE')
    expect(
      code(() =>
        sizeFullClose({
          debtAmount: 1n,
          ratePerSecondWad: 0n,
          horizonBlocks: 0n,
          blockTime: { chainId: 1 },
          priceCollateralPerDebtToken: 1n,
          debtDecimals: 0,
          slippageBps: 1_001,
        })
      )
    ).toBe('INVALID_SLIPPAGE')
    expect(() => withSlippageUp(1n, 1_000)).not.toThrow()
  })

  test('maxSlippageBps raises the ceiling, never past 10_000', () => {
    expect(withSlippageUp(100n, 2_000, { maxSlippageBps: 2_000 })).toBe(120n)
    expect(() => sizeIncrease({ ...sizing, slippageBps: 2_000, maxSlippageBps: 2_000 })).not.toThrow()
    expect(code(() => withSlippageUp(1n, 10_001, { maxSlippageBps: 10_001 }))).toBe('INVALID_SLIPPAGE')
    expect(code(() => withSlippageUp(1n, 10_001, { maxSlippageBps: 10_000 }))).toBe('INVALID_SLIPPAGE')
    expect(code(() => withSlippageUp(1n, 5, { maxSlippageBps: 1.5 }))).toBe('INVALID_SLIPPAGE')
  })
})

describe('invalid inputs raise MarginSdkError, not RangeError', () => {
  const base = {
    equity: 10n ** 18n,
    leverageX18: 2n * WAD,
    priceDebtPerCollateralToken: parseUnits('3000', 6),
    collateralDecimals: 18,
    slippageBps: 50,
  }
  test.each([1.5, -1, 256, Number.NaN])('collateralDecimals %p', (collateralDecimals) => {
    expect(() => sizeIncrease({ ...base, collateralDecimals })).toThrow(MarginSdkError)
    expect(() => sizeIncreaseForLeverageCap({ ...base, collateralDecimals })).toThrow(MarginSdkError)
    expect(() =>
      quoteDebtForCollateral({ collateralAmount: 1n, priceDebtPerCollateralToken: 1n, collateralDecimals })
    ).toThrow(MarginSdkError)
    expect(() =>
      estimateLtv({ collateralAmount: 1n, debtAmount: 1n, priceDebtPerCollateralToken: 1n, collateralDecimals })
    ).toThrow(MarginSdkError)
  })
  test.each([1.5, -1, 256])('debtDecimals %p', (debtDecimals) => {
    expect(() =>
      sizeDecrease({ debtToRepay: 1n, priceCollateralPerDebtToken: 1n, debtDecimals, slippageBps: 0 })
    ).toThrow(MarginSdkError)
  })
  test('negative amounts and prices', () => {
    expect(() => withSlippageUp(-1n, 0)).toThrow(MarginSdkError)
    expect(() =>
      quoteDebtForCollateral({ collateralAmount: 1n, priceDebtPerCollateralToken: -1n, collateralDecimals: 18 })
    ).toThrow(MarginSdkError)
  })
})

describe('sizeIncrease maxLtvAfter', () => {
  const p = {
    equity: 10n ** 18n,
    leverageX18: 2n * WAD,
    priceDebtPerCollateralToken: parseUnits('3000', 6),
    collateralDecimals: 18,
    slippageBps: 50,
  }

  test('bounds the worst in-budget fill, padded by the oracle tolerance', () => {
    const sized = sizeIncrease(p)
    const worst = estimateLtv({
      collateralAmount: p.equity + sized.collateralToBuy,
      debtAmount: sized.maxDebtIn,
      priceDebtPerCollateralToken: p.priceDebtPerCollateralToken,
      collateralDecimals: 18,
    })
    expect(sized.maxLtvAfter).toBeGreaterThan(worst)
    // 2x at 50 bps: worst fill about 50.25%, plus 1% relative is about 50.75%
    expect(sized.maxLtvAfter).toBeGreaterThan(parseUnits('0.5074', 18))
    expect(sized.maxLtvAfter).toBeLessThan(parseUnits('0.5076', 18))
    // the fill at the quote sits below the bound
    expect(impliedLtv(p.leverageX18)).toBeLessThan(sized.maxLtvAfter)
  })

  test('oracleToleranceBps 0 bounds exactly the worst fill', () => {
    const sized = sizeIncrease({ ...p, oracleToleranceBps: 0 })
    const worst = estimateLtv({
      collateralAmount: p.equity + sized.collateralToBuy,
      debtAmount: sized.maxDebtIn,
      priceDebtPerCollateralToken: p.priceDebtPerCollateralToken,
      collateralDecimals: 18,
    })
    expect(sized.maxLtvAfter).toBeGreaterThanOrEqual(worst)
    expect(sized.maxLtvAfter - worst).toBeLessThanOrEqual(1n)
  })

  test('rejects a sizing whose worst fill leaves no equity', () => {
    expect(() =>
      sizeIncrease({ ...p, leverageX18: 100n * WAD, slippageBps: 1_000, oracleToleranceBps: 10_000 })
    ).toThrow(MarginSdkError)
  })
})

describe('increase sizing against an existing position', () => {
  const p = {
    equity: 10n ** 18n,
    leverageX18: 2n * WAD,
    priceDebtPerCollateralToken: parseUnits('3000', 6),
    collateralDecimals: 18,
    slippageBps: 50,
  }
  // 1 WETH backing 1_800 USDC: an account already at 60% LTV
  const existing = { collateralAmount: 10n ** 18n, debtAmount: parseUnits('1800', 6) }
  const combinedLtv = (debtIn: bigint, collateralToBuy: bigint) =>
    estimateLtv({
      collateralAmount: existing.collateralAmount + p.equity + collateralToBuy,
      debtAmount: existing.debtAmount + debtIn,
      priceDebtPerCollateralToken: p.priceDebtPerCollateralToken,
      collateralDecimals: 18,
    })

  test('a fresh-position bound would reject a top-up of a riskier account even at the quote', () => {
    const fresh = sizeIncrease(p)
    const atQuote = combinedLtv(parseUnits('3000', 6), fresh.collateralToBuy)
    expect(fresh.maxLtvAfter).toBeLessThan(atQuote)
  })

  test('sizeIncrease bounds the combined worst fill when given the existing position', () => {
    const sized = sizeIncrease({ ...p, existing })
    expect(sized.maxLtvAfter).toBeGreaterThan(combinedLtv(sized.maxDebtIn, sized.collateralToBuy))
    expect(sized.maxLtvAfter).toBeLessThan(WAD)
  })

  test('sizeIncreaseForLeverageCap bounds the combined worst fill exactly', () => {
    const sized = sizeIncreaseForLeverageCap({ ...p, existing })
    const worst = combinedLtv(sized.maxDebtIn, sized.collateralToBuy)
    expect(sized.maxLtvAfter).toBeGreaterThanOrEqual(worst)
    expect(sized.maxLtvAfter - worst).toBeLessThan(10n ** 10n)
  })

  test('rejects a negative existing position', () => {
    expect(() => sizeIncrease({ ...p, existing: { collateralAmount: -1n, debtAmount: 0n } })).toThrow(MarginSdkError)
  })
})
