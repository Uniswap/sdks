import { expect } from 'chai'
import { BigNumber, utils } from 'ethers'
import { defaultAbiCoder } from 'ethers/lib/utils'
import { Route as V3RouteSDK } from '@uniswap/v3-sdk'
import { Trade as RouterTrade } from '@uniswap/router-sdk'
import { Currency, CurrencyAmount, Percent, Token, TradeType } from '@uniswap/sdk-core'
import { URVersion, V4BaseActionsParser } from '@uniswap/v4-sdk'
import { SwapRouter } from '../../src/swapRouter'
import { MAX_FEE_RECIPIENTS, TokenTransferMode } from '../../src/entities/actions/uniswap'
import {
  Fee,
  NormalizedSwapSpecification,
  SwapSpecification,
  SwapStep,
  V2SwapExactIn,
  V3SwapExactIn,
  V3SwapExactOut,
  V4Action,
  V4Swap,
} from '../../src/types/encodeSwaps'
import { encodeSwapStep } from '../../src/utils/encodeSwapStep'
import { validateEncodeSwaps } from '../../src/utils/validateEncodeSwaps'
import { applyRouterBalanceInputToSteps } from '../../src/utils/routerBalanceSteps'
import { encodeFee1e18 } from '../../src/utils/numbers'
import { computeEncodeSwapsAmounts } from '../../src/utils/computeEncodeSwapsAmounts'
import { ENCODE_SWAPS_GOLDEN } from './fixtures/encodeSwapsGolden'
import {
  CONTRACT_BALANCE,
  ETH_ADDRESS,
  ROUTER_AS_RECIPIENT,
  SENDER_AS_RECIPIENT,
  UNIVERSAL_ROUTER_ADDRESS,
  UniversalRouterVersion,
  ZERO_ADDRESS,
  MAX_UINT256,
} from '../../src/utils/constants'
import { CommandType, RoutePlanner } from '../../src/utils/routerCommands'
import { TEST_FEE_RECIPIENT_ADDRESS, TEST_RECIPIENT_ADDRESS } from '../utils/addresses'
import { DAI, ETHER as ETH, USDC, WETH, makeV3Pool, parseCommands, swapOptions } from '../utils/uniswapData'

const TEST_RECIPIENT = TEST_RECIPIENT_ADDRESS
const FEE_RECIPIENT = TEST_FEE_RECIPIENT_ADDRESS
const TEST_PERMIT = {
  details: {
    token: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
    amount: '1000000',
    expiration: '1000000000',
    nonce: 0,
  },
  spender: '0x0000000000000000000000000000000000000001',
  sigDeadline: '1000000000',
  signature: '0x' + '00'.repeat(65),
}

const PROXY_INTERFACE = new utils.Interface([
  'function execute(address router, address token, uint256 amount, bytes commands, bytes[] inputs, uint256 deadline) external payable',
])

function packV3Path(tokens: string[], fees: number[]): string {
  const types: string[] = ['address']
  const values: Array<string | number> = [tokens[0]]

  for (let i = 0; i < fees.length; i++) {
    types.push('uint24', 'address')
    values.push(fees[i], tokens[i + 1])
  }

  return utils.solidityPack(types, values)
}

function packV3ExactOutPath(tokens: string[], fees: number[]): string {
  const types: string[] = ['address']
  const values: Array<string | number> = [tokens[tokens.length - 1]]

  for (let i = fees.length - 1; i >= 0; i--) {
    types.push('uint24', 'address')
    values.push(fees[i], tokens[i])
  }

  return utils.solidityPack(types, values)
}

function decodeExecute(calldata: string): { commands: string; inputs: string[]; deadline?: BigNumber } {
  try {
    const decoded = SwapRouter.INTERFACE.decodeFunctionData('execute(bytes,bytes[],uint256)', calldata)
    return {
      commands: decoded.commands as string,
      inputs: decoded.inputs as string[],
      deadline: decoded.deadline as BigNumber,
    }
  } catch {
    const decoded = SwapRouter.INTERFACE.decodeFunctionData('execute(bytes,bytes[])', calldata)
    return {
      commands: decoded.commands as string,
      inputs: decoded.inputs as string[],
    }
  }
}

function exactInputGrossMin(quote: BigNumber, slippageTolerance: Percent): BigNumber {
  const numerator = BigNumber.from(slippageTolerance.numerator.toString())
  const denominator = BigNumber.from(slippageTolerance.denominator.toString())
  return quote.mul(denominator.sub(numerator)).div(denominator)
}

function exactOutputMaxIn(quote: BigNumber, slippageTolerance: Percent): BigNumber {
  const numerator = BigNumber.from(slippageTolerance.numerator.toString())
  const denominator = BigNumber.from(slippageTolerance.denominator.toString())
  return quote.mul(denominator.add(numerator)).div(denominator)
}

function portionAmount(amount: BigNumber, fee: Percent): BigNumber {
  return amount.mul(fee.numerator.toString()).div(fee.denominator.toString())
}

function buildSpec(
  overrides: Partial<SwapSpecification> = {},
  routingOverrides: Partial<SwapSpecification['routing']> = {}
): NormalizedSwapSpecification {
  const base: NormalizedSwapSpecification = {
    tradeType: TradeType.EXACT_INPUT,
    routing: {
      inputToken: USDC,
      outputToken: WETH,
      amount: CurrencyAmount.fromRawAmount(USDC, '1000000'),
      quote: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
    },
    recipient: TEST_RECIPIENT,
    slippageTolerance: new Percent(5, 100),
    tokenTransferMode: TokenTransferMode.Permit2,
    urVersion: UniversalRouterVersion.V2_0,
    safeMode: false,
    allowDirectTransfers: false,
  }

  return {
    ...base,
    ...overrides,
    recipient: overrides.recipient ?? base.recipient,
    tokenTransferMode: overrides.tokenTransferMode ?? base.tokenTransferMode,
    urVersion: overrides.urVersion ?? base.urVersion,
    safeMode: overrides.safeMode ?? base.safeMode,
    allowDirectTransfers: overrides.allowDirectTransfers ?? base.allowDirectTransfers,
    routing: {
      ...base.routing,
      ...routingOverrides,
    },
  }
}

function buildV3ExactInStep(
  overrides: Partial<V3SwapExactIn> = {},
  tokens: Currency[] = [USDC, WETH],
  fees: number[] = [500]
): V3SwapExactIn {
  return {
    type: 'V3_SWAP_EXACT_IN',
    recipient: ROUTER_AS_RECIPIENT,
    amountIn: '1000000',
    amountOutMin: '0',
    path: packV3Path(
      tokens.map((token) => token.wrapped.address),
      fees
    ),
    ...overrides,
  }
}

function buildV3ExactOutStep(
  overrides: Partial<V3SwapExactOut> = {},
  tokens: Currency[] = [USDC, WETH],
  fees: number[] = [500]
): V3SwapExactOut {
  return {
    type: 'V3_SWAP_EXACT_OUT',
    recipient: ROUTER_AS_RECIPIENT,
    amountOut: '500000000000000000',
    amountInMax: '1050000',
    path: packV3ExactOutPath(
      tokens.map((token) => token.wrapped.address),
      fees
    ),
    ...overrides,
  }
}

describe('encodeSwaps', () => {
  describe('validateEncodeSwaps', () => {
    it('rejects empty swap steps', () => {
      expect(() => validateEncodeSwaps(buildSpec(), [])).to.throw('EMPTY_SWAP_STEPS')
    })

    it('rejects ApproveProxy without chainId', () => {
      expect(() =>
        validateEncodeSwaps(buildSpec({ tokenTransferMode: TokenTransferMode.ApproveProxy, chainId: undefined }), [
          buildV3ExactInStep(),
        ])
      ).to.throw('PROXY_MISSING_CHAIN_ID')
    })

    it('rejects ApproveProxy with native input', () => {
      expect(() =>
        validateEncodeSwaps(
          buildSpec(
            { tokenTransferMode: TokenTransferMode.ApproveProxy, chainId: 1 },
            {
              inputToken: ETH,
              amount: CurrencyAmount.fromRawAmount(ETH, '1000000000000000000'),
              quote: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
            }
          ),
          [buildV3ExactInStep({ amountIn: '1000000000000000000' }, [WETH, WETH])]
        )
      ).to.throw('PROXY_NATIVE_INPUT')
    })

    it('rejects ApproveProxy with permit', () => {
      expect(() =>
        validateEncodeSwaps(
          buildSpec({
            tokenTransferMode: TokenTransferMode.ApproveProxy,
            chainId: 1,
            permit: TEST_PERMIT,
          }),
          [buildV3ExactInStep()]
        )
      ).to.throw('PROXY_PERMIT_CONFLICT')
    })

    it('rejects ApproveProxy without an explicit recipient', () => {
      expect(() =>
        validateEncodeSwaps(
          buildSpec({
            tokenTransferMode: TokenTransferMode.ApproveProxy,
            chainId: 1,
            recipient: SENDER_AS_RECIPIENT,
          }),
          [buildV3ExactInStep()]
        )
      ).to.throw('PROXY_EXPLICIT_RECIPIENT_REQUIRED')
    })

    it('rejects native input with permit', () => {
      expect(() =>
        validateEncodeSwaps(
          buildSpec(
            { permit: TEST_PERMIT },
            {
              inputToken: ETH,
              outputToken: USDC,
              amount: CurrencyAmount.fromRawAmount(ETH, '1000000000000000000'),
              quote: CurrencyAmount.fromRawAmount(USDC, '2000000000'),
            }
          ),
          [buildV3ExactInStep({ amountIn: '1000000000000000000' }, [WETH, USDC])]
        )
      ).to.throw('NATIVE_INPUT_PERMIT')
    })

    it('rejects zero address as the final recipient', () => {
      expect(() => validateEncodeSwaps(buildSpec({ recipient: ZERO_ADDRESS }), [buildV3ExactInStep()])).to.throw(
        'RECIPIENT_CANNOT_BE_ZERO'
      )
    })

    it('rejects router as the final recipient in Permit2 mode', () => {
      expect(() => validateEncodeSwaps(buildSpec({ recipient: ROUTER_AS_RECIPIENT }), [buildV3ExactInStep()])).to.throw(
        'RECIPIENT_CANNOT_BE_ROUTER'
      )
    })

    it('rejects router as the final recipient in ApproveProxy mode', () => {
      expect(() =>
        validateEncodeSwaps(
          buildSpec({
            recipient: ROUTER_AS_RECIPIENT,
            tokenTransferMode: TokenTransferMode.ApproveProxy,
            chainId: 1,
          }),
          [buildV3ExactInStep()]
        )
      ).to.throw('RECIPIENT_CANNOT_BE_ROUTER')
    })

    it('rejects negative slippage', () => {
      expect(() =>
        validateEncodeSwaps(buildSpec({ slippageTolerance: new Percent(-1, 100) }), [buildV3ExactInStep()])
      ).to.throw('SLIPPAGE_TOLERANCE')
    })

    it('rejects exact-input routing amounts with the wrong currency', () => {
      expect(() =>
        validateEncodeSwaps(buildSpec({}, { amount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000') }), [
          buildV3ExactInStep(),
        ])
      ).to.throw('INVALID_ROUTING_AMOUNT_CURRENCY')
    })

    it('rejects exact-input routing quotes with the wrong currency', () => {
      expect(() =>
        validateEncodeSwaps(buildSpec({}, { quote: CurrencyAmount.fromRawAmount(USDC, '1000000') }), [
          buildV3ExactInStep(),
        ])
      ).to.throw('INVALID_ROUTING_QUOTE_CURRENCY')
    })

    it('rejects exact-output routing amounts with the wrong currency', () => {
      expect(() =>
        validateEncodeSwaps(
          buildSpec(
            { tradeType: TradeType.EXACT_OUTPUT },
            {
              amount: CurrencyAmount.fromRawAmount(USDC, '1000000'),
              quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
            }
          ),
          [buildV3ExactOutStep()]
        )
      ).to.throw('INVALID_ROUTING_AMOUNT_CURRENCY')
    })

    it('rejects exact-output routing quotes with the wrong currency', () => {
      expect(() =>
        validateEncodeSwaps(
          buildSpec(
            { tradeType: TradeType.EXACT_OUTPUT },
            {
              amount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
              quote: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
            }
          ),
          [buildV3ExactOutStep()]
        )
      ).to.throw('INVALID_ROUTING_QUOTE_CURRENCY')
    })

    it('rejects V3 swap recipients that are not router custody', () => {
      expect(() =>
        validateEncodeSwaps(buildSpec(), [
          buildV3ExactInStep({
            recipient: TEST_RECIPIENT,
          }),
        ])
      ).to.throw('STEP_RECIPIENT_MUST_BE_ROUTER')
    })

    it('rejects V2 swap recipients that use SENDER_AS_RECIPIENT', () => {
      const step: V2SwapExactIn = {
        type: 'V2_SWAP_EXACT_IN',
        recipient: SENDER_AS_RECIPIENT,
        amountIn: '1000',
        amountOutMin: '0',
        path: [USDC.address, WETH.address],
      }

      expect(() => validateEncodeSwaps(buildSpec(), [step])).to.throw('STEP_RECIPIENT_MUST_BE_ROUTER')
    })

    it('rejects wrap recipients that are not router custody', () => {
      expect(() =>
        validateEncodeSwaps(
          buildSpec(
            {},
            {
              inputToken: ETH,
              outputToken: USDC,
              amount: CurrencyAmount.fromRawAmount(ETH, '1000000000000000000'),
              quote: CurrencyAmount.fromRawAmount(USDC, '2000000000'),
            }
          ),
          [
            {
              type: 'WRAP_ETH',
              recipient: TEST_RECIPIENT,
              amount: '1000000000000000000',
            },
            buildV3ExactInStep({ amountIn: '1000000000000000000' }, [WETH, USDC]),
          ]
        )
      ).to.throw('STEP_RECIPIENT_MUST_BE_ROUTER')
    })

    it('rejects V4 TAKE recipients that are not router custody', () => {
      const step: V4Swap = {
        type: 'V4_SWAP',
        v4Actions: [
          {
            action: 'TAKE',
            currency: USDC.address,
            recipient: TEST_RECIPIENT,
            amount: '1000',
          },
        ],
      }

      expect(() => validateEncodeSwaps(buildSpec(), [step])).to.throw('V4_ACTION_RECIPIENT_MUST_BE_ROUTER')
    })

    it('allows router-custody recipients in swap steps', () => {
      expect(() => validateEncodeSwaps(buildSpec(), [buildV3ExactInStep()])).not.to.throw()
    })

    it('rejects portion fees on non exact-input trades', () => {
      const fee: Fee = { kind: 'portion', recipient: FEE_RECIPIENT, fee: new Percent(5, 100) }
      expect(() =>
        validateEncodeSwaps(
          buildSpec(
            { tradeType: TradeType.EXACT_OUTPUT, fee },
            {
              amount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
              quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
            }
          ),
          [buildV3ExactOutStep()]
        )
      ).to.throw('INVALID_PORTION_FEE_TRADE_TYPE')
    })

    it('rejects flat fees on non exact-output trades', () => {
      const fee: Fee = { kind: 'flat', recipient: FEE_RECIPIENT, amount: '1000' }
      expect(() => validateEncodeSwaps(buildSpec({ fee }), [buildV3ExactInStep()])).to.throw(
        'INVALID_FLAT_FEE_TRADE_TYPE'
      )
    })

    it('rejects flat fees that exceed the gross output amount', () => {
      const fee: Fee = { kind: 'flat', recipient: FEE_RECIPIENT, amount: '600000000000000000' }
      expect(() =>
        validateEncodeSwaps(
          buildSpec(
            { tradeType: TradeType.EXACT_OUTPUT, fee },
            {
              amount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
              quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
            }
          ),
          [buildV3ExactOutStep()]
        )
      ).to.throw('FLAT_FEE_GT_AMOUNT')
    })

    it('rejects minHopPriceX36 on UR 2.0 steps', () => {
      expect(() =>
        validateEncodeSwaps(buildSpec({ urVersion: UniversalRouterVersion.V2_0 }), [
          buildV3ExactInStep({ minHopPriceX36: ['100'] }),
        ])
      ).to.throw('MIN_HOP_PRICE_X36_UNSUPPORTED_ON_V2_0')
    })

    it('rejects minHopPriceX36 on UR 2.0 v4 actions', () => {
      const v4Step: V4Swap = {
        type: 'V4_SWAP',
        v4Actions: [
          {
            action: 'SWAP_EXACT_OUT_SINGLE',
            poolKey: {
              currency0: USDC.address,
              currency1: WETH.address,
              fee: 500,
              tickSpacing: 10,
              hooks: ETH_ADDRESS,
            },
            zeroForOne: true,
            amountOut: '1000',
            amountInMaximum: '2000',
            minHopPriceX36: '123',
            hookData: '0x',
          },
        ],
      }

      expect(() => validateEncodeSwaps(buildSpec({ urVersion: UniversalRouterVersion.V2_0 }), [v4Step])).to.throw(
        'MIN_HOP_PRICE_X36_UNSUPPORTED_ON_V2_0'
      )
    })

    it('rejects fractional-bps portion fees on UR 2.0', () => {
      const fee: Fee = { kind: 'portion', recipient: FEE_RECIPIENT, fee: new Percent(1, 3) }
      expect(() =>
        validateEncodeSwaps(buildSpec({ urVersion: UniversalRouterVersion.V2_0, fee }), [buildV3ExactInStep()])
      ).to.throw('FRACTIONAL_BPS_PORTION_FEE_UNSUPPORTED_ON_V2_0')
    })

    it('rejects V2 hop-count mismatches', () => {
      const step: V2SwapExactIn = {
        type: 'V2_SWAP_EXACT_IN',
        recipient: ROUTER_AS_RECIPIENT,
        amountIn: '1000',
        amountOutMin: '0',
        path: [USDC.address, WETH.address],
        minHopPriceX36: ['10', '20'],
      }

      expect(() => validateEncodeSwaps(buildSpec({ urVersion: UniversalRouterVersion.V2_1_1 }), [step])).to.throw(
        'V2_MIN_HOP_PRICE_X36_LENGTH_MISMATCH'
      )
    })

    it('rejects V4 path hop-count mismatches', () => {
      const step: V4Swap = {
        type: 'V4_SWAP',
        v4Actions: [
          {
            action: 'SWAP_EXACT_IN',
            currencyIn: USDC.address,
            path: [
              {
                intermediateCurrency: WETH.address,
                fee: 500,
                tickSpacing: 10,
                hooks: ETH_ADDRESS,
                hookData: '0x',
              },
            ],
            amountIn: '1000',
            amountOutMinimum: '0',
            minHopPriceX36: ['10', '20'],
          },
        ],
      }

      expect(() => validateEncodeSwaps(buildSpec({ urVersion: UniversalRouterVersion.V2_1_1 }), [step])).to.throw(
        'V4_MIN_HOP_PRICE_X36_LENGTH_MISMATCH'
      )
    })

    it('rejects V3 path-count mismatches when the path can be counted', () => {
      const step = buildV3ExactInStep({
        minHopPriceX36: ['10', '20'],
      })

      expect(() => validateEncodeSwaps(buildSpec({ urVersion: UniversalRouterVersion.V2_1_1 }), [step])).to.throw(
        'V3_MIN_HOP_PRICE_X36_LENGTH_MISMATCH'
      )
    })

    it('rejects an exact UNWRAP_WETH amount before UR 2.3.0', () => {
      const step: SwapStep = {
        type: 'UNWRAP_WETH',
        recipient: ROUTER_AS_RECIPIENT,
        amountMin: '0',
        amount: '1000',
      }

      for (const urVersion of [UniversalRouterVersion.V2_0, UniversalRouterVersion.V2_1_1]) {
        expect(() => validateEncodeSwaps(buildSpec({ urVersion }), [step])).to.throw(
          'UNWRAP_WETH_AMOUNT_UNSUPPORTED_BEFORE_V2_3_0'
        )
      }
    })

    it('accepts an exact UNWRAP_WETH amount on UR 2.3.0', () => {
      const step: SwapStep = {
        type: 'UNWRAP_WETH',
        recipient: ROUTER_AS_RECIPIENT,
        amountMin: '0',
        amount: '1000',
      }

      expect(() => validateEncodeSwaps(buildSpec({ urVersion: UniversalRouterVersion.V2_3_0 }), [step])).to.not.throw()
    })

    it('accepts UNWRAP_WETH without an exact amount on any UR version', () => {
      const step: SwapStep = {
        type: 'UNWRAP_WETH',
        recipient: ROUTER_AS_RECIPIENT,
        amountMin: '0',
      }

      for (const urVersion of [
        UniversalRouterVersion.V2_0,
        UniversalRouterVersion.V2_1_1,
        UniversalRouterVersion.V2_3_0,
      ]) {
        expect(() => validateEncodeSwaps(buildSpec({ urVersion }), [step])).to.not.throw()
      }
    })
  })

  describe('encodeSwapStep', () => {
    let planner: RoutePlanner

    beforeEach(() => {
      planner = new RoutePlanner()
    })

    it('encodes V2 swap minHopPriceX36 on UR 2.1.1', () => {
      const step: V2SwapExactIn = {
        type: 'V2_SWAP_EXACT_IN',
        recipient: ROUTER_AS_RECIPIENT,
        amountIn: '1000',
        amountOutMin: '0',
        path: [USDC.address, WETH.address, DAI.address],
        minHopPriceX36: ['10', '20'],
      }

      encodeSwapStep(planner, step, UniversalRouterVersion.V2_1_1)

      const decoded = defaultAbiCoder.decode(
        ['address', 'uint256', 'uint256', 'address[]', 'bool', 'uint256[]'],
        planner.inputs[0]
      )
      expect(decoded[4]).to.equal(false)
      expect(decoded[5].map((value: BigNumber) => value.toString())).to.deep.equal(['10', '20'])
    })

    it('omits V3 minHopPriceX36 on UR 2.0', () => {
      encodeSwapStep(planner, buildV3ExactInStep(), UniversalRouterVersion.V2_0)

      const decoded = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], planner.inputs[0])
      expect(decoded[4]).to.equal(false)
    })

    it('encodes V3 minHopPriceX36 on UR 2.1.1', () => {
      encodeSwapStep(
        planner,
        buildV3ExactInStep({ minHopPriceX36: ['500', '600'] }, [USDC, WETH, DAI], [500, 3000]),
        UniversalRouterVersion.V2_1_1
      )

      const decoded = defaultAbiCoder.decode(
        ['address', 'uint256', 'uint256', 'bytes', 'bool', 'uint256[]'],
        planner.inputs[0]
      )
      expect(decoded[4]).to.equal(false)
      expect(decoded[5].map((value: BigNumber) => value.toString())).to.deep.equal(['500', '600'])
    })

    it('encodes V3 exact-output paths in reverse pool order', () => {
      encodeSwapStep(planner, buildV3ExactOutStep({}, [USDC, WETH, DAI], [500, 3000]), UniversalRouterVersion.V2_0)

      const decoded = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], planner.inputs[0])
      expect(decoded[3]).to.equal(packV3ExactOutPath([USDC.address, WETH.address, DAI.address], [500, 3000]))
    })

    it('encodes V3 exact-output minHopPriceX36 on UR 2.1.1', () => {
      const step = buildV3ExactOutStep({ minHopPriceX36: ['750'] }, [WETH, USDC], [500])

      encodeSwapStep(planner, step, UniversalRouterVersion.V2_1_1)

      const decoded = defaultAbiCoder.decode(
        ['address', 'uint256', 'uint256', 'bytes', 'bool', 'uint256[]'],
        planner.inputs[0]
      )

      expect(decoded[3]).to.equal(packV3ExactOutPath([WETH.address, USDC.address], [500]))
      expect(decoded[4]).to.equal(false)
      expect(decoded[5].map((value: BigNumber) => value.toString())).to.deep.equal(['750'])
    })

    it('encodes V4 path minHopPriceX36 on UR 2.1.1', () => {
      const step: V4Swap = {
        type: 'V4_SWAP',
        v4Actions: [
          {
            action: 'SWAP_EXACT_IN',
            currencyIn: USDC.address,
            path: [
              {
                intermediateCurrency: WETH.address,
                fee: 500,
                tickSpacing: 10,
                hooks: ETH_ADDRESS,
                hookData: '0x',
              },
              {
                intermediateCurrency: DAI.address,
                fee: 3000,
                tickSpacing: 60,
                hooks: ETH_ADDRESS,
                hookData: '0x',
              },
            ],
            amountIn: '1000',
            amountOutMinimum: '0',
            minHopPriceX36: ['100', '200'],
          },
        ],
      }

      encodeSwapStep(planner, step, UniversalRouterVersion.V2_1_1)

      const parsed = V4BaseActionsParser.parseCalldata(planner.inputs[0], URVersion.V2_1_1)
      const action = parsed.actions[0].params[0].value as any
      expect(action.minHopPriceX36.map((value: BigNumber) => value.toString())).to.deep.equal(['100', '200'])
    })

    it('encodes V4 single minHopPriceX36 on UR 2.1.1', () => {
      const step: V4Swap = {
        type: 'V4_SWAP',
        v4Actions: [
          {
            action: 'SWAP_EXACT_OUT_SINGLE',
            poolKey: {
              currency0: USDC.address,
              currency1: WETH.address,
              fee: 500,
              tickSpacing: 10,
              hooks: ETH_ADDRESS,
            },
            zeroForOne: true,
            amountOut: '1000',
            amountInMaximum: '2000',
            minHopPriceX36: '123456',
            hookData: '0x',
          },
        ],
      }

      encodeSwapStep(planner, step, UniversalRouterVersion.V2_1_1)

      const parsed = V4BaseActionsParser.parseCalldata(planner.inputs[0], URVersion.V2_1_1)
      const action = parsed.actions[0].params[0].value as any
      expect(action.minHopPriceX36.toString()).to.equal('123456')
    })

    it('defaults V4 SETTLE payerIsUser to false', () => {
      const step: V4Swap = {
        type: 'V4_SWAP',
        v4Actions: [
          {
            action: 'SETTLE',
            currency: USDC.address,
            amount: '1000',
          },
        ],
      }

      encodeSwapStep(planner, step, UniversalRouterVersion.V2_1_1)

      const parsed = V4BaseActionsParser.parseCalldata(planner.inputs[0], URVersion.V2_1_1)
      expect(parsed.actions[0].params[2].value).to.equal(false)
    })

    it('encodes the legacy 2-param UNWRAP_WETH before UR 2.3.0', () => {
      const step: SwapStep = { type: 'UNWRAP_WETH', recipient: ROUTER_AS_RECIPIENT, amountMin: '123' }

      encodeSwapStep(planner, step, UniversalRouterVersion.V2_1_1)

      const decoded = defaultAbiCoder.decode(['address', 'uint256'], planner.inputs[0])
      expect(decoded[0]).to.equal(ROUTER_AS_RECIPIENT)
      expect(decoded[1].toString()).to.equal('123')
    })

    it('encodes 3-param UNWRAP_WETH with the CONTRACT_BALANCE default on UR 2.3.0', () => {
      const step: SwapStep = { type: 'UNWRAP_WETH', recipient: ROUTER_AS_RECIPIENT, amountMin: '123' }

      encodeSwapStep(planner, step, UniversalRouterVersion.V2_3_0)

      const decoded = defaultAbiCoder.decode(['address', 'uint256', 'uint256'], planner.inputs[0])
      expect(decoded[0]).to.equal(ROUTER_AS_RECIPIENT)
      expect(decoded[1].toString()).to.equal(CONTRACT_BALANCE.toString())
      expect(decoded[2].toString()).to.equal('123')
    })

    it('passes an exact UNWRAP_WETH amount through on UR 2.3.0', () => {
      const step: SwapStep = {
        type: 'UNWRAP_WETH',
        recipient: ROUTER_AS_RECIPIENT,
        amountMin: '123',
        amount: '456',
      }

      encodeSwapStep(planner, step, UniversalRouterVersion.V2_3_0)

      const decoded = defaultAbiCoder.decode(['address', 'uint256', 'uint256'], planner.inputs[0])
      expect(decoded[0]).to.equal(ROUTER_AS_RECIPIENT)
      expect(decoded[1].toString()).to.equal('456')
      expect(decoded[2].toString()).to.equal('123')
    })
  })

  describe('SwapRouter.encodeSwaps', () => {
    it('encodes exact-input ERC20 to ERC20 with ingress and final sweep', () => {
      const spec = buildSpec({
        slippageTolerance: new Percent(25, 1000),
      })

      const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])
      const { commands, inputs } = decodeExecute(result.calldata)

      expect(result.value).to.equal('0x00')
      expect(commands).to.equal('0x020004')

      const transfer = defaultAbiCoder.decode(['address', 'address', 'uint160'], inputs[0])
      expect(transfer[0].toLowerCase()).to.equal(USDC.address.toLowerCase())
      expect(transfer[1]).to.equal(ROUTER_AS_RECIPIENT)
      expect(transfer[2].toString()).to.equal('1000000')

      const sweep = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[2])
      const expectedGrossMin = exactInputGrossMin(
        BigNumber.from(spec.routing.quote.quotient.toString()),
        spec.slippageTolerance
      )
      expect(sweep[0].toLowerCase()).to.equal(WETH.address.toLowerCase())
      expect(sweep[1].toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())
      expect(sweep[2].toString()).to.equal(expectedGrossMin.toString())
    })

    it('appends a final SWEEP(ETH, recipient, 0) when safeMode is enabled on exact-input plans', () => {
      const spec = buildSpec({
        slippageTolerance: new Percent(25, 1000),
        safeMode: true,
      })

      const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(commandTypes).to.deep.equal([
        CommandType.PERMIT2_TRANSFER_FROM,
        CommandType.V3_SWAP_EXACT_IN,
        CommandType.SWEEP,
        CommandType.SWEEP,
      ])
      expect(commandTypes[commandTypes.length - 1]).to.equal(CommandType.SWEEP)

      const settlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[2])
      expect(settlement[0].toLowerCase()).to.equal(WETH.address.toLowerCase())

      const safeSweep = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[inputs.length - 1])
      expect(safeSweep[0].toLowerCase()).to.equal(ETH_ADDRESS.toLowerCase())
      expect(safeSweep[1].toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())
      expect(safeSweep[2].toString()).to.equal('0')
    })

    it('treats primitive zero deadlines as absent on direct UR plans', () => {
      const result = SwapRouter.encodeSwaps(buildSpec({ deadline: 0 }), [buildV3ExactInStep()])
      const decoded = decodeExecute(result.calldata)

      expect(decoded.deadline).to.equal(undefined)
    })

    it('treats BigNumber zero deadlines as explicit on direct UR plans', () => {
      const result = SwapRouter.encodeSwaps(buildSpec({ deadline: BigNumber.from(0) }), [buildV3ExactInStep()])
      const decoded = decodeExecute(result.calldata)

      expect(decoded.deadline?.toString()).to.equal('0')
    })

    it('passes through nonzero deadlines on direct UR plans', () => {
      const deadline = 1700000000
      const result = SwapRouter.encodeSwaps(buildSpec({ deadline }), [buildV3ExactInStep()])
      const decoded = decodeExecute(result.calldata)

      expect(decoded.deadline?.toString()).to.equal(deadline.toString())
    })

    it('encodes ERC20 permit ingress with permit before transfer-from', () => {
      const spec = buildSpec({
        permit: TEST_PERMIT,
      })

      const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])
      const { commands, inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(commandTypes).to.deep.equal([
        CommandType.PERMIT2_PERMIT,
        CommandType.PERMIT2_TRANSFER_FROM,
        CommandType.V3_SWAP_EXACT_IN,
        CommandType.SWEEP,
      ])
      expect(result.value).to.equal('0x00')

      const permitInput = defaultAbiCoder.decode(
        [
          '((address token,uint160 amount,uint48 expiration,uint48 nonce) details,address spender,uint256 sigDeadline)',
          'bytes',
        ],
        inputs[0]
      )
      expect(permitInput[0][0][0].toLowerCase()).to.equal(TEST_PERMIT.details.token.toLowerCase())

      const transfer = defaultAbiCoder.decode(['address', 'address', 'uint160'], inputs[1])
      expect(transfer[0].toLowerCase()).to.equal(USDC.address.toLowerCase())
      expect(transfer[1]).to.equal(ROUTER_AS_RECIPIENT)
      expect(transfer[2].toString()).to.equal(spec.routing.amount.quotient.toString())

      const sweep = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[3])
      expect(sweep[0].toLowerCase()).to.equal(WETH.address.toLowerCase())
      expect(sweep[1].toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())
    })

    it('encodes ERC20 permit ingress with an EIP-2098 permit signature', () => {
      const permit = {
        ...TEST_PERMIT,
        signature: `0x${'11'.repeat(32)}${'22'.repeat(32)}`,
      }
      const spec = buildSpec({
        permit,
      })

      const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(commandTypes).to.deep.equal([
        CommandType.PERMIT2_PERMIT,
        CommandType.PERMIT2_TRANSFER_FROM,
        CommandType.V3_SWAP_EXACT_IN,
        CommandType.SWEEP,
      ])

      const permitInput = defaultAbiCoder.decode(
        [
          '((address token,uint160 amount,uint48 expiration,uint48 nonce) details,address spender,uint256 sigDeadline)',
          'bytes',
        ],
        inputs[0]
      )
      expect(permitInput[0][0][0].toLowerCase()).to.equal(permit.details.token.toLowerCase())

      const transfer = defaultAbiCoder.decode(['address', 'address', 'uint160'], inputs[1])
      expect(transfer[0].toLowerCase()).to.equal(USDC.address.toLowerCase())
      expect(transfer[2].toString()).to.equal('1000000')
    })

    it('encodes exact-input native to ERC20 with wrap step and tx value', () => {
      const spec = buildSpec(
        {
          slippageTolerance: new Percent(25, 1000),
        },
        {
          inputToken: ETH,
          outputToken: USDC,
          amount: CurrencyAmount.fromRawAmount(ETH, '1000000000000000000'),
          quote: CurrencyAmount.fromRawAmount(USDC, '2056807919'),
        }
      )

      const swapSteps: SwapStep[] = [
        { type: 'WRAP_ETH', recipient: ROUTER_AS_RECIPIENT, amount: '1000000000000000000' },
        buildV3ExactInStep({ amountIn: '1000000000000000000' }, [WETH, USDC]),
      ]

      const result = SwapRouter.encodeSwaps(spec, swapSteps)
      const { commands, inputs } = decodeExecute(result.calldata)

      expect(commands).to.equal('0x0b0004')
      expect(result.value).to.equal(BigNumber.from('1000000000000000000').toHexString())

      const wrap = defaultAbiCoder.decode(['address', 'uint256'], inputs[0])
      expect(wrap[0]).to.equal(ROUTER_AS_RECIPIENT)
      expect(wrap[1].toString()).to.equal('1000000000000000000')
    })

    it('encodes exact-input ERC20 to native with router-owned output normalization before settlement', () => {
      const spec = buildSpec(
        {
          slippageTolerance: new Percent(25, 1000),
        },
        {
          outputToken: ETH,
          quote: CurrencyAmount.fromRawAmount(ETH, '500000000000000000'),
        }
      )

      const swapSteps: SwapStep[] = [
        buildV3ExactInStep(),
        {
          type: 'UNWRAP_WETH',
          recipient: ROUTER_AS_RECIPIENT,
          amountMin: '0',
        },
      ]

      const result = SwapRouter.encodeSwaps(spec, swapSteps)
      const { commands, inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(commands).to.equal('0x02000c04')
      expect(commandTypes).to.deep.equal([
        CommandType.PERMIT2_TRANSFER_FROM,
        CommandType.V3_SWAP_EXACT_IN,
        CommandType.UNWRAP_WETH,
        CommandType.SWEEP,
      ])

      const sweep = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[3])
      expect(sweep[0].toLowerCase()).to.equal(ETH_ADDRESS.toLowerCase())
      expect(sweep[1].toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())
    })

    it('encodes 3-param UNWRAP_WETH with the CONTRACT_BALANCE default on UR 2.3.0', () => {
      const spec = buildSpec(
        {
          urVersion: UniversalRouterVersion.V2_3_0,
          slippageTolerance: new Percent(25, 1000),
        },
        {
          outputToken: ETH,
          quote: CurrencyAmount.fromRawAmount(ETH, '500000000000000000'),
        }
      )

      const swapSteps: SwapStep[] = [
        buildV3ExactInStep(),
        {
          type: 'UNWRAP_WETH',
          recipient: ROUTER_AS_RECIPIENT,
          amountMin: '0',
        },
      ]

      const result = SwapRouter.encodeSwaps(spec, swapSteps)
      const { commands, inputs } = decodeExecute(result.calldata)

      expect(commands).to.equal('0x02000c04')

      const unwrap = defaultAbiCoder.decode(['address', 'uint256', 'uint256'], inputs[2])
      expect(unwrap[0]).to.equal(ROUTER_AS_RECIPIENT)
      expect(unwrap[1].toString()).to.equal(CONTRACT_BALANCE.toString())
      expect(unwrap[2].toString()).to.equal('0')
    })

    it('encodes an exact UNWRAP_WETH amount on UR 2.3.0', () => {
      const spec = buildSpec(
        {
          urVersion: UniversalRouterVersion.V2_3_0,
          slippageTolerance: new Percent(25, 1000),
        },
        {
          outputToken: ETH,
          quote: CurrencyAmount.fromRawAmount(ETH, '500000000000000000'),
        }
      )

      const swapSteps: SwapStep[] = [
        buildV3ExactInStep(),
        {
          type: 'UNWRAP_WETH',
          recipient: ROUTER_AS_RECIPIENT,
          amountMin: '0',
          amount: '250000000000000000',
        },
      ]

      const result = SwapRouter.encodeSwaps(spec, swapSteps)
      const { inputs } = decodeExecute(result.calldata)

      const unwrap = defaultAbiCoder.decode(['address', 'uint256', 'uint256'], inputs[2])
      expect(unwrap[0]).to.equal(ROUTER_AS_RECIPIENT)
      expect(unwrap[1].toString()).to.equal('250000000000000000')
      expect(unwrap[2].toString()).to.equal('0')
    })

    it('rejects an exact UNWRAP_WETH amount when encoding for a pre-2.3.0 router', () => {
      const spec = buildSpec(
        { urVersion: UniversalRouterVersion.V2_0 },
        {
          outputToken: ETH,
          quote: CurrencyAmount.fromRawAmount(ETH, '500000000000000000'),
        }
      )

      expect(() =>
        SwapRouter.encodeSwaps(spec, [
          buildV3ExactInStep(),
          {
            type: 'UNWRAP_WETH',
            recipient: ROUTER_AS_RECIPIENT,
            amountMin: '0',
            amount: '250000000000000000',
          },
        ])
      ).to.throw('UNWRAP_WETH_AMOUNT_UNSUPPORTED_BEFORE_V2_3_0')
    })

    it('encodes exact-output ERC20 to ERC20 with refund sweep', () => {
      const spec = buildSpec(
        {
          tradeType: TradeType.EXACT_OUTPUT,
          slippageTolerance: new Percent(5, 100),
        },
        {
          outputToken: DAI,
          amount: CurrencyAmount.fromRawAmount(DAI, '500000000000000000'),
          quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
        }
      )

      const result = SwapRouter.encodeSwaps(spec, [
        buildV3ExactOutStep(
          {
            amountInMax: exactOutputMaxIn(BigNumber.from('1000000'), spec.slippageTolerance).toString(),
          },
          [USDC, WETH, DAI],
          [500, 3000]
        ),
      ])
      const { commands, inputs } = decodeExecute(result.calldata)

      expect(commands).to.equal('0x02010404')

      const swap = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], inputs[1])
      expect(swap[3]).to.equal(packV3ExactOutPath([USDC.address, WETH.address, DAI.address], [500, 3000]))

      const transfer = defaultAbiCoder.decode(['address', 'address', 'uint160'], inputs[0])
      expect(transfer[2].toString()).to.equal(
        exactOutputMaxIn(BigNumber.from('1000000'), spec.slippageTolerance).toString()
      )

      const settlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[2])
      expect(settlement[0].toLowerCase()).to.equal(DAI.address.toLowerCase())
      expect(settlement[2].toString()).to.equal('500000000000000000')

      const refund = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[3])
      expect(refund[0].toLowerCase()).to.equal(USDC.address.toLowerCase())
      expect(refund[2].toString()).to.equal('0')
    })

    it('appends safeMode ETH sweep after exact-output settlement and refund', () => {
      const spec = buildSpec(
        {
          tradeType: TradeType.EXACT_OUTPUT,
          slippageTolerance: new Percent(5, 100),
          safeMode: true,
        },
        {
          outputToken: DAI,
          amount: CurrencyAmount.fromRawAmount(DAI, '500000000000000000'),
          quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
        }
      )

      const result = SwapRouter.encodeSwaps(spec, [
        buildV3ExactOutStep({
          amountInMax: exactOutputMaxIn(BigNumber.from('1000000'), spec.slippageTolerance).toString(),
        }),
      ])
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(commandTypes).to.deep.equal([
        CommandType.PERMIT2_TRANSFER_FROM,
        CommandType.V3_SWAP_EXACT_OUT,
        CommandType.SWEEP,
        CommandType.SWEEP,
        CommandType.SWEEP,
      ])
      expect(commandTypes[commandTypes.length - 1]).to.equal(CommandType.SWEEP)

      const settlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[2])
      expect(settlement[0].toLowerCase()).to.equal(DAI.address.toLowerCase())

      const refund = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[3])
      expect(refund[0].toLowerCase()).to.equal(USDC.address.toLowerCase())

      const safeSweep = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[inputs.length - 1])
      expect(safeSweep[0].toLowerCase()).to.equal(ETH_ADDRESS.toLowerCase())
      expect(safeSweep[1].toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())
      expect(safeSweep[2].toString()).to.equal('0')
    })

    it('encodes exact-output wrapped-native input with router-owned normalization before refund', () => {
      const spec = buildSpec(
        {
          tradeType: TradeType.EXACT_OUTPUT,
          slippageTolerance: new Percent(5, 100),
        },
        {
          inputToken: WETH,
          outputToken: USDC,
          amount: CurrencyAmount.fromRawAmount(USDC, '2000000000'),
          quote: CurrencyAmount.fromRawAmount(WETH, '1000000000000000000'),
        }
      )

      const maxAmountIn = exactOutputMaxIn(
        BigNumber.from(spec.routing.quote.quotient.toString()),
        spec.slippageTolerance
      )

      const swapSteps: SwapStep[] = [
        {
          type: 'UNWRAP_WETH',
          recipient: ROUTER_AS_RECIPIENT,
          amountMin: '0',
        },
        {
          type: 'V4_SWAP',
          v4Actions: [
            {
              action: 'SWAP_EXACT_OUT_SINGLE',
              poolKey: {
                currency0: ETH_ADDRESS,
                currency1: USDC.address,
                fee: 500,
                tickSpacing: 10,
                hooks: ETH_ADDRESS,
              },
              zeroForOne: true,
              amountOut: '2000000000',
              amountInMaximum: maxAmountIn.toString(),
              hookData: '0x',
            },
          ],
        },
        {
          type: 'WRAP_ETH',
          recipient: ROUTER_AS_RECIPIENT,
          amount: CONTRACT_BALANCE.toString(),
        },
      ]

      const result = SwapRouter.encodeSwaps(spec, swapSteps)
      const { commands, inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(commandTypes).to.deep.equal([
        CommandType.PERMIT2_TRANSFER_FROM,
        CommandType.UNWRAP_WETH,
        CommandType.V4_SWAP,
        CommandType.WRAP_ETH,
        CommandType.SWEEP,
        CommandType.SWEEP,
      ])
      expect(commandTypes[commandTypes.length - 1]).to.equal(CommandType.SWEEP)
      expect(commandTypes.filter((type) => type === CommandType.SWEEP)).to.have.length(2)

      const settlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[4])
      expect(settlement[0].toLowerCase()).to.equal(USDC.address.toLowerCase())

      const refund = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[5])
      expect(refund[0].toLowerCase()).to.equal(WETH.address.toLowerCase())
      expect(refund[1].toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())
      expect(refund[2].toString()).to.equal('0')
    })

    it('encodes exact-output native input with router-owned native refund normalization', () => {
      const spec = buildSpec(
        {
          tradeType: TradeType.EXACT_OUTPUT,
          slippageTolerance: new Percent(5, 100),
        },
        {
          inputToken: ETH,
          outputToken: USDC,
          amount: CurrencyAmount.fromRawAmount(USDC, '2000000000'),
          quote: CurrencyAmount.fromRawAmount(ETH, '1000000000000000000'),
        }
      )

      const maxAmountIn = exactOutputMaxIn(
        BigNumber.from(spec.routing.quote.quotient.toString()),
        spec.slippageTolerance
      )
      const swapSteps: SwapStep[] = [
        { type: 'WRAP_ETH', recipient: ROUTER_AS_RECIPIENT, amount: maxAmountIn.toString() },
        buildV3ExactOutStep({ amountOut: '2000000000', amountInMax: maxAmountIn.toString() }, [WETH, USDC]),
        { type: 'UNWRAP_WETH', recipient: ROUTER_AS_RECIPIENT, amountMin: '0' },
      ]

      const result = SwapRouter.encodeSwaps(spec, swapSteps)
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(result.value).to.equal(maxAmountIn.toHexString())
      expect(commandTypes).to.deep.equal([
        CommandType.WRAP_ETH,
        CommandType.V3_SWAP_EXACT_OUT,
        CommandType.UNWRAP_WETH,
        CommandType.SWEEP,
        CommandType.SWEEP,
      ])
      expect(commandTypes[commandTypes.length - 1]).to.equal(CommandType.SWEEP)
      expect(commandTypes.filter((type) => type === CommandType.SWEEP)).to.have.length(2)

      const settlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[3])
      expect(settlement[0].toLowerCase()).to.equal(USDC.address.toLowerCase())

      const refund = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[4])
      expect(refund[0].toLowerCase()).to.equal(ETH_ADDRESS.toLowerCase())
      expect(refund[1].toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())
      expect(refund[2].toString()).to.equal('0')
    })

    it('refunds exact-output native input with SWEEP on ETH after router normalization', () => {
      const spec = buildSpec(
        {
          tradeType: TradeType.EXACT_OUTPUT,
          slippageTolerance: new Percent(5, 100),
        },
        {
          inputToken: ETH,
          outputToken: USDC,
          amount: CurrencyAmount.fromRawAmount(USDC, '2000000000'),
          quote: CurrencyAmount.fromRawAmount(ETH, '1000000000000000000'),
        }
      )

      const maxAmountIn = exactOutputMaxIn(
        BigNumber.from(spec.routing.quote.quotient.toString()),
        spec.slippageTolerance
      )
      const swapSteps: SwapStep[] = [
        { type: 'WRAP_ETH', recipient: ROUTER_AS_RECIPIENT, amount: maxAmountIn.toString() },
        buildV3ExactOutStep({ amountOut: '2000000000', amountInMax: maxAmountIn.toString() }, [WETH, USDC]),
        { type: 'UNWRAP_WETH', recipient: ROUTER_AS_RECIPIENT, amountMin: '0' },
      ]

      const result = SwapRouter.encodeSwaps(spec, swapSteps)
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(commandTypes[commandTypes.length - 1]).to.equal(CommandType.SWEEP)
      expect(commandTypes[commandTypes.length - 1]).not.to.equal(CommandType.UNWRAP_WETH)
      expect(commandTypes.filter((type) => type === CommandType.UNWRAP_WETH)).to.have.length(1)
      expect(commandTypes.slice(-2)).to.deep.equal([CommandType.SWEEP, CommandType.SWEEP])

      const refund = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[4])
      expect(refund[0].toLowerCase()).to.equal(ETH_ADDRESS.toLowerCase())
      expect(refund[1].toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())
      expect(refund[2].toString()).to.equal('0')
    })

    it('uses PAY_PORTION on UR 2.0 exact-input fees', () => {
      const slippageTolerance = new Percent(25, 1000)
      const feePercent = new Percent(20, 10_000)
      const fee: Fee = { kind: 'portion', recipient: FEE_RECIPIENT, fee: feePercent }
      const spec = buildSpec({
        slippageTolerance,
        fee,
        urVersion: UniversalRouterVersion.V2_0,
      })

      const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])
      const { commands, inputs } = decodeExecute(result.calldata)

      expect(commands).to.equal('0x02000604')

      const feeInput = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[2])
      expect(feeInput[0].toLowerCase()).to.equal(WETH.address.toLowerCase())
      expect(feeInput[1].toLowerCase()).to.equal(FEE_RECIPIENT.toLowerCase())
      expect(feeInput[2].toString()).to.equal('20')

      const grossMin = exactInputGrossMin(BigNumber.from(spec.routing.quote.quotient.toString()), slippageTolerance)
      const expectedNet = grossMin.sub(portionAmount(grossMin, feePercent))
      const settlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[3])
      expect(settlement[2].toString()).to.equal(expectedNet.toString())
    })

    it('rejects fractional exact-input portion fees on UR 2.0', () => {
      const fee: Fee = { kind: 'portion', recipient: FEE_RECIPIENT, fee: new Percent(1, 3) }
      expect(() =>
        SwapRouter.encodeSwaps(buildSpec({ fee, urVersion: UniversalRouterVersion.V2_0 }), [buildV3ExactInStep()])
      ).to.throw('FRACTIONAL_BPS_PORTION_FEE_UNSUPPORTED_ON_V2_0')
    })

    it('uses PAY_PORTION_FULL_PRECISION on UR 2.1.1 exact-input fees', () => {
      const feePercent = new Percent(20, 10_000)
      const fee: Fee = { kind: 'portion', recipient: FEE_RECIPIENT, fee: feePercent }
      const spec = buildSpec({
        fee,
        urVersion: UniversalRouterVersion.V2_1_1,
      })

      const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep({ minHopPriceX36: ['10'] })])
      const { commands, inputs } = decodeExecute(result.calldata)

      expect(commands).to.equal('0x02000704')

      const feeInput = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[2])
      expect(feeInput[0].toLowerCase()).to.equal(WETH.address.toLowerCase())
      expect(feeInput[1].toLowerCase()).to.equal(FEE_RECIPIENT.toLowerCase())
      expect(feeInput[2].toString()).to.equal('2000000000000000')
    })

    it('quantizes UR 2.1.1 fractional exact-input portion fees to command precision', () => {
      const feePercent = new Percent(1, 3)
      const fee: Fee = { kind: 'portion', recipient: FEE_RECIPIENT, fee: feePercent }
      const spec = buildSpec(
        {
          fee,
          urVersion: UniversalRouterVersion.V2_1_1,
          slippageTolerance: new Percent(0, 1),
        },
        {
          quote: CurrencyAmount.fromRawAmount(WETH, '3'),
        }
      )

      const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])
      const { commands, inputs } = decodeExecute(result.calldata)
      const fee1e18 = BigNumber.from(encodeFee1e18(feePercent))
      const expectedSettlement = BigNumber.from(3).sub(BigNumber.from(3).mul(fee1e18).div(BigNumber.from(10).pow(18)))

      expect(commands).to.equal('0x02000704')

      const feeInput = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[2])
      expect(feeInput[2].toString()).to.equal(fee1e18.toString())

      const settlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[3])
      expect(settlement[2].toString()).to.equal(expectedSettlement.toString())
      expect(settlement[2].toString()).not.to.equal('2')
    })

    it('uses flat exact-output fees against the gross routed output and settles the net amount', () => {
      const fee: Fee = { kind: 'flat', recipient: FEE_RECIPIENT, amount: '100000000000000000' }
      const spec = buildSpec(
        {
          tradeType: TradeType.EXACT_OUTPUT,
          fee,
          slippageTolerance: new Percent(5, 100),
        },
        {
          amount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
          quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
        }
      )

      const result = SwapRouter.encodeSwaps(spec, [
        buildV3ExactOutStep({
          amountInMax: exactOutputMaxIn(BigNumber.from('1000000'), spec.slippageTolerance).toString(),
        }),
      ])
      const { commands, inputs } = decodeExecute(result.calldata)

      expect(commands).to.equal('0x0201050404')

      const feeTransfer = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[2])
      expect(feeTransfer[0].toLowerCase()).to.equal(WETH.address.toLowerCase())
      expect(feeTransfer[1].toLowerCase()).to.equal(FEE_RECIPIENT.toLowerCase())
      expect(feeTransfer[2].toString()).to.equal('100000000000000000')

      const settlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[3])
      expect(settlement[2].toString()).to.equal('400000000000000000')
    })

    it('uses flat exact-output fees against ETH when the router outputs ETH', () => {
      const fee: Fee = { kind: 'flat', recipient: FEE_RECIPIENT, amount: '100000000000000000' }
      const spec = buildSpec(
        {
          tradeType: TradeType.EXACT_OUTPUT,
          fee,
          slippageTolerance: new Percent(5, 100),
        },
        {
          outputToken: ETH,
          amount: CurrencyAmount.fromRawAmount(ETH, '500000000000000000'),
          quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
        }
      )

      const maxAmountIn = exactOutputMaxIn(BigNumber.from('1000000'), spec.slippageTolerance)
      const swapSteps: SwapStep[] = [
        buildV3ExactOutStep({ amountOut: '500000000000000000', amountInMax: maxAmountIn.toString() }, [USDC, WETH]),
        {
          type: 'UNWRAP_WETH',
          recipient: ROUTER_AS_RECIPIENT,
          amountMin: '0',
        },
      ]

      const result = SwapRouter.encodeSwaps(spec, swapSteps)
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(commandTypes).to.deep.equal([
        CommandType.PERMIT2_TRANSFER_FROM,
        CommandType.V3_SWAP_EXACT_OUT,
        CommandType.UNWRAP_WETH,
        CommandType.TRANSFER,
        CommandType.SWEEP,
        CommandType.SWEEP,
      ])

      const feeTransfer = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[3])
      expect(feeTransfer[0].toLowerCase()).to.equal(ETH_ADDRESS.toLowerCase())
      expect(feeTransfer[1].toLowerCase()).to.equal(FEE_RECIPIENT.toLowerCase())
      expect(feeTransfer[2].toString()).to.equal('100000000000000000')

      const settlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[4])
      expect(settlement[0].toLowerCase()).to.equal(ETH_ADDRESS.toLowerCase())
      expect(settlement[1].toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())
      expect(settlement[2].toString()).to.equal('400000000000000000')

      const refund = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[5])
      expect(refund[0].toLowerCase()).to.equal(USDC.address.toLowerCase())
      expect(refund[2].toString()).to.equal('0')
    })

    it('takes native output fees from ETH when the router outputs ETH', () => {
      const feePercent = new Percent(20, 10_000)
      const fee: Fee = { kind: 'portion', recipient: FEE_RECIPIENT, fee: feePercent }
      const spec = buildSpec(
        {
          fee,
          urVersion: UniversalRouterVersion.V2_0,
          slippageTolerance: new Percent(25, 1000),
        },
        {
          outputToken: ETH,
          quote: CurrencyAmount.fromRawAmount(ETH, '500000000000000000'),
        }
      )

      const swapSteps: SwapStep[] = [
        buildV3ExactInStep(),
        {
          type: 'UNWRAP_WETH',
          recipient: ROUTER_AS_RECIPIENT,
          amountMin: '0',
        },
      ]

      const result = SwapRouter.encodeSwaps(spec, swapSteps)
      const { inputs } = decodeExecute(result.calldata)

      const feeInput = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[3])
      const settlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[4])

      expect(feeInput[0].toLowerCase()).to.equal(ETH_ADDRESS.toLowerCase())
      expect(settlement[0].toLowerCase()).to.equal(ETH_ADDRESS.toLowerCase())
    })

    it('wraps proxy execution without Permit2 ingress and uses the proxy deadline', () => {
      const deadline = 1700000000
      const spec = buildSpec({
        tokenTransferMode: TokenTransferMode.ApproveProxy,
        chainId: 1,
        deadline,
        urVersion: UniversalRouterVersion.V2_0,
      })

      const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])
      const decoded = PROXY_INTERFACE.decodeFunctionData('execute', result.calldata)

      expect(result.value).to.equal('0x00')
      expect(decoded.router.toLowerCase()).to.equal(
        UNIVERSAL_ROUTER_ADDRESS(UniversalRouterVersion.V2_0, 1).toLowerCase()
      )
      expect(decoded.token.toLowerCase()).to.equal(USDC.address.toLowerCase())
      expect(decoded.amount.toString()).to.equal('1000000')
      expect(decoded.deadline.toString()).to.equal(deadline.toString())
      expect(decoded.commands).to.equal('0x0004')
    })

    it('treats primitive zero deadlines as absent on proxy plans', () => {
      const spec = buildSpec({
        tokenTransferMode: TokenTransferMode.ApproveProxy,
        chainId: 1,
        deadline: 0,
      })

      const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])
      const decoded = PROXY_INTERFACE.decodeFunctionData('execute', result.calldata)
      expect(BigNumber.from(decoded.deadline).isZero()).to.equal(false)
    })

    it('treats BigNumber zero deadlines as explicit on proxy plans', () => {
      const spec = buildSpec({
        tokenTransferMode: TokenTransferMode.ApproveProxy,
        chainId: 1,
        deadline: BigNumber.from(0),
      })

      const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])
      const decoded = PROXY_INTERFACE.decodeFunctionData('execute', result.calldata)
      expect(BigNumber.from(decoded.deadline).toString()).to.equal('0')
    })

    it('uses a sweep refund on exact-output proxy flows', () => {
      const spec = buildSpec(
        {
          tradeType: TradeType.EXACT_OUTPUT,
          tokenTransferMode: TokenTransferMode.ApproveProxy,
          chainId: 1,
          slippageTolerance: new Percent(5, 100),
        },
        {
          amount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
          quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
        }
      )

      const result = SwapRouter.encodeSwaps(spec, [
        buildV3ExactOutStep({
          amountInMax: exactOutputMaxIn(BigNumber.from('1000000'), spec.slippageTolerance).toString(),
        }),
      ])
      const decoded = PROXY_INTERFACE.decodeFunctionData('execute', result.calldata)
      expect(decoded.commands).to.equal('0x010404')
    })

    it('appends safeMode ETH sweep to proxy inner plans', () => {
      const spec = buildSpec(
        {
          tradeType: TradeType.EXACT_OUTPUT,
          tokenTransferMode: TokenTransferMode.ApproveProxy,
          chainId: 1,
          safeMode: true,
          slippageTolerance: new Percent(5, 100),
        },
        {
          amount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
          quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
        }
      )

      const result = SwapRouter.encodeSwaps(spec, [
        buildV3ExactOutStep({
          amountInMax: exactOutputMaxIn(BigNumber.from('1000000'), spec.slippageTolerance).toString(),
        }),
      ])
      const decoded = PROXY_INTERFACE.decodeFunctionData('execute', result.calldata)

      expect(decoded.commands).to.equal('0x01040404')
      expect(decoded.inputs).to.have.length(4)

      const safeSweep = defaultAbiCoder.decode(
        ['address', 'address', 'uint256'],
        decoded.inputs[decoded.inputs.length - 1]
      )
      expect(safeSweep[0].toLowerCase()).to.equal(ETH_ADDRESS.toLowerCase())
      expect(safeSweep[1].toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())
      expect(safeSweep[2].toString()).to.equal('0')
    })

    it('wraps proxy execution with flat exact-output fees in the inner UR plan', () => {
      const fee: Fee = { kind: 'flat', recipient: FEE_RECIPIENT, amount: '100000000000000000' }
      const spec = buildSpec(
        {
          tradeType: TradeType.EXACT_OUTPUT,
          tokenTransferMode: TokenTransferMode.ApproveProxy,
          chainId: 1,
          fee,
          slippageTolerance: new Percent(5, 100),
        },
        {
          amount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
          quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
        }
      )

      const maxAmountIn = exactOutputMaxIn(BigNumber.from('1000000'), spec.slippageTolerance)
      const result = SwapRouter.encodeSwaps(spec, [buildV3ExactOutStep({ amountInMax: maxAmountIn.toString() })])
      const decoded = PROXY_INTERFACE.decodeFunctionData('execute', result.calldata)

      expect(result.value).to.equal('0x00')
      expect(decoded.router.toLowerCase()).to.equal(
        UNIVERSAL_ROUTER_ADDRESS(UniversalRouterVersion.V2_0, 1).toLowerCase()
      )
      expect(decoded.token.toLowerCase()).to.equal(USDC.address.toLowerCase())
      expect(decoded.amount.toString()).to.equal(maxAmountIn.toString())
      expect(decoded.commands).to.equal('0x01050404')

      const feeTransfer = defaultAbiCoder.decode(['address', 'address', 'uint256'], decoded.inputs[1])
      expect(feeTransfer[0].toLowerCase()).to.equal(WETH.address.toLowerCase())
      expect(feeTransfer[1].toLowerCase()).to.equal(FEE_RECIPIENT.toLowerCase())
      expect(feeTransfer[2].toString()).to.equal('100000000000000000')

      const settlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], decoded.inputs[2])
      expect(settlement[0].toLowerCase()).to.equal(WETH.address.toLowerCase())
      expect(settlement[1].toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())
      expect(settlement[2].toString()).to.equal('400000000000000000')
    })

    it('encodes multi-step exact-output swaps with router steps before fee settlement and refund', () => {
      const fee: Fee = { kind: 'flat', recipient: FEE_RECIPIENT, amount: '100000000000000000' }
      const spec = buildSpec(
        {
          tradeType: TradeType.EXACT_OUTPUT,
          fee,
          slippageTolerance: new Percent(5, 100),
        },
        {
          inputToken: USDC,
          outputToken: DAI,
          amount: CurrencyAmount.fromRawAmount(DAI, '500000000000000000'),
          quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
        }
      )

      const maxAmountIn = exactOutputMaxIn(BigNumber.from('1000000'), spec.slippageTolerance)
      const swapSteps: SwapStep[] = [
        buildV3ExactOutStep({ amountOut: '300000000000000000', amountInMax: maxAmountIn.toString() }, [USDC, WETH]),
        {
          type: 'V2_SWAP_EXACT_OUT',
          recipient: ROUTER_AS_RECIPIENT,
          amountOut: '500000000000000000',
          amountInMax: '300000000000000000',
          path: [WETH.address, DAI.address],
        },
      ]

      const result = SwapRouter.encodeSwaps(spec, swapSteps)
      const { commandTypes } = parseCommands(result.calldata)

      expect(commandTypes).to.deep.equal([
        CommandType.PERMIT2_TRANSFER_FROM,
        CommandType.V3_SWAP_EXACT_OUT,
        CommandType.V2_SWAP_EXACT_OUT,
        CommandType.TRANSFER,
        CommandType.SWEEP,
        CommandType.SWEEP,
      ])
      expect(commandTypes.indexOf(CommandType.TRANSFER)).to.be.greaterThan(
        commandTypes.indexOf(CommandType.V2_SWAP_EXACT_OUT)
      )
      expect(commandTypes.indexOf(CommandType.SWEEP)).to.be.greaterThan(commandTypes.indexOf(CommandType.TRANSFER))
      expect(commandTypes[commandTypes.length - 1]).to.equal(CommandType.SWEEP)
    })

    it('rejects non-router step recipients before calldata encoding', () => {
      expect(() =>
        SwapRouter.encodeSwaps(buildSpec(), [
          buildV3ExactInStep({
            recipient: TEST_RECIPIENT,
          }),
        ])
      ).to.throw('STEP_RECIPIENT_MUST_BE_ROUTER')
    })
  })

  describe('multiple fee recipients', () => {
    // deliberately not in ascending order, so an implementation that sorted or deduped would fail
    const RECIPIENT_A = '0xcccccccccccccccccccccccccccccccccccccccc'
    const RECIPIENT_B = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1'
    const RECIPIENT_C = '0xdddddddddddddddddddddddddddddddddddddddd'
    const RECIPIENT_D = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2'

    const portion = (bips: number, recipient: string): Fee => ({
      kind: 'portion',
      recipient,
      fee: new Percent(bips, 10_000),
    })
    const flat = (amount: string, recipient: string): Fee => ({ kind: 'flat', recipient, amount })

    const PORTION_A = portion(25, RECIPIENT_A) // 0.25%
    const PORTION_B = portion(50, RECIPIENT_B) // 0.50%
    const PORTION_C = portion(75, RECIPIENT_C) // 0.75%
    const PORTION_D = portion(100, RECIPIENT_D) // 1.00%

    const SLIPPAGE = new Percent(25, 1000)

    function exactInSpec(fee: SwapSpecification['fee'], urVersion: UniversalRouterVersion) {
      return buildSpec({ fee, urVersion, slippageTolerance: SLIPPAGE })
    }

    function exactOutSpec(fee: SwapSpecification['fee'], urVersion = UniversalRouterVersion.V2_1_1) {
      return buildSpec(
        { tradeType: TradeType.EXACT_OUTPUT, fee, urVersion, slippageTolerance: new Percent(5, 100) },
        {
          amount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
          quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
        }
      )
    }

    const exactOutSteps = () => [
      buildV3ExactOutStep({ amountInMax: exactOutputMaxIn(BigNumber.from('1000000'), new Percent(5, 100)).toString() }),
    ]

    function feeCommandIndexes(commandTypes: number[]): number[] {
      return commandTypes
        .map((type, index) => ({ type, index }))
        .filter(
          ({ type }) =>
            type === CommandType.PAY_PORTION ||
            type === CommandType.PAY_PORTION_FULL_PRECISION ||
            type === CommandType.TRANSFER
        )
        .map(({ index }) => index)
    }

    // the settlement sweep of the output token is the first SWEEP; exact-output adds an input refund after it
    function settlementSweep(commandTypes: number[], inputs: string[]) {
      const index = commandTypes.indexOf(CommandType.SWEEP)
      expect(index, 'expected a settlement SWEEP').to.be.greaterThan(-1)
      return { index, decoded: defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[index]) }
    }

    function decodeFeeCommands(calldata: string) {
      const { commandTypes, inputs } = parseCommands(calldata)
      return feeCommandIndexes(commandTypes).map((index) => ({
        type: commandTypes[index],
        params: defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[index]),
      }))
    }

    describe('one recipient is unchanged', () => {
      it('a one-element array encodes byte-identically to the bare Fee (V2_1_1, exact input)', () => {
        const single = SwapRouter.encodeSwaps(exactInSpec(PORTION_A, UniversalRouterVersion.V2_1_1), [
          buildV3ExactInStep(),
        ])
        const asArray = SwapRouter.encodeSwaps(exactInSpec([PORTION_A], UniversalRouterVersion.V2_1_1), [
          buildV3ExactInStep(),
        ])

        expect(asArray.calldata).to.equal(single.calldata)
        expect(asArray.value).to.equal(single.value)
        expect(decodeFeeCommands(asArray.calldata)).to.have.length(1)
      })

      it('a one-element array encodes byte-identically to the bare Fee (V2_0 bips, exact input)', () => {
        const single = SwapRouter.encodeSwaps(exactInSpec(PORTION_A, UniversalRouterVersion.V2_0), [
          buildV3ExactInStep(),
        ])
        const asArray = SwapRouter.encodeSwaps(exactInSpec([PORTION_A], UniversalRouterVersion.V2_0), [
          buildV3ExactInStep(),
        ])

        expect(asArray.calldata).to.equal(single.calldata)
        expect(decodeFeeCommands(asArray.calldata)[0].type).to.equal(CommandType.PAY_PORTION)
      })

      it('a one-element flat array encodes byte-identically to the bare flat Fee (exact output)', () => {
        const fee = flat('100000000000000000', RECIPIENT_A)
        const single = SwapRouter.encodeSwaps(exactOutSpec(fee), exactOutSteps())
        const asArray = SwapRouter.encodeSwaps(exactOutSpec([fee]), exactOutSteps())

        expect(asArray.calldata).to.equal(single.calldata)
        expect(asArray.value).to.equal(single.value)
      })
    })

    describe('command emission', () => {
      it('emits one PAY_PORTION_FULL_PRECISION per recipient for two recipients', () => {
        const fees = [PORTION_A, PORTION_B]
        const result = SwapRouter.encodeSwaps(exactInSpec(fees, UniversalRouterVersion.V2_1_1), [buildV3ExactInStep()])

        const cmds = decodeFeeCommands(result.calldata)
        expect(cmds).to.have.length(2)
        expect(cmds.map((cmd) => cmd.type)).to.deep.equal([
          CommandType.PAY_PORTION_FULL_PRECISION,
          CommandType.PAY_PORTION_FULL_PRECISION,
        ])
        expect(cmds.map((cmd) => (cmd.params[0] as string).toLowerCase())).to.deep.equal([
          WETH.address.toLowerCase(),
          WETH.address.toLowerCase(),
        ])
        expect(cmds.map((cmd) => (cmd.params[1] as string).toLowerCase())).to.deep.equal([RECIPIENT_A, RECIPIENT_B])
        // The first fee is unscaled; the second is 0.50% / (1 - 0.25%) = 50/9975.
        expect(cmds.map((cmd) => cmd.params[2].toString())).to.deep.equal([
          BigNumber.from(encodeFee1e18((PORTION_A as { fee: Percent }).fee)).toString(),
          BigNumber.from(10).pow(18).mul(50).div(9975).toString(),
        ])
      })

      it('two 2000-bps fees on a 100-unit output pay 20 and 20 (second encoded as 25% of remaining)', () => {
        const fees = [portion(2000, RECIPIENT_A), portion(2000, RECIPIENT_B)]
        const spec = buildSpec(
          { fee: fees, urVersion: UniversalRouterVersion.V2_1_1, slippageTolerance: new Percent(0, 1) },
          { quote: CurrencyAmount.fromRawAmount(WETH, '100') }
        )
        const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])

        const cmds = decodeFeeCommands(result.calldata)
        expect(cmds.map((cmd) => cmd.params[2].toString())).to.deep.equal([
          BigNumber.from(10).pow(17).mul(2).toString(), // 20% of gross
          BigNumber.from(10).pow(17).mul(25).div(10).toString(), // 25% of the remaining 80
        ])

        // simulate the sequential on-chain payments: 20 then 20
        let balance = BigNumber.from(100)
        const paid = cmds.map((cmd) => {
          const p = balance.mul(BigNumber.from(cmd.params[2])).div(BigNumber.from(10).pow(18))
          balance = balance.sub(p)
          return p.toNumber()
        })
        expect(paid).to.deep.equal([20, 20])

        // and the sweep floor deducts exactly 40 of the gross 100
        const { commandTypes, inputs } = parseCommands(result.calldata)
        expect(settlementSweep(commandTypes, inputs).decoded[2].toString()).to.equal('60')
      })

      it('rejects multiple recipients on V2_0, which lacks PAY_PORTION_FULL_PRECISION', () => {
        const fees = [PORTION_A, PORTION_B, PORTION_C, PORTION_D]
        expect(() =>
          SwapRouter.encodeSwaps(exactInSpec(fees, UniversalRouterVersion.V2_0), [buildV3ExactInStep()])
        ).to.throw('MULTIPLE_FEE_RECIPIENTS_REQUIRE_UR_V2_1_1')
      })

      it('preserves the caller ordering rather than sorting or deduping recipients', () => {
        const result = SwapRouter.encodeSwaps(
          exactInSpec([PORTION_C, PORTION_A, PORTION_D, PORTION_B], UniversalRouterVersion.V2_1_1),
          [buildV3ExactInStep()]
        )

        expect(decodeFeeCommands(result.calldata).map((cmd) => (cmd.params[1] as string).toLowerCase())).to.deep.equal([
          RECIPIENT_C,
          RECIPIENT_A,
          RECIPIENT_D,
          RECIPIENT_B,
        ])
      })

      it('emits every fee command before the settlement SWEEP', () => {
        const result = SwapRouter.encodeSwaps(
          exactInSpec([PORTION_A, PORTION_B, PORTION_C], UniversalRouterVersion.V2_1_1),
          [buildV3ExactInStep()]
        )

        const { commandTypes, inputs } = parseCommands(result.calldata)
        const feeIndexes = feeCommandIndexes(commandTypes)
        expect(feeIndexes).to.have.length(3)
        expect(settlementSweep(commandTypes, inputs).index).to.be.greaterThan(Math.max(...feeIndexes))
      })
    })

    describe('cascade sweep floor', () => {
      // Oracle for on-chain behavior, independent of how the SDK computed its deduction.
      function replayEncodedCascade(gross: BigNumber, calldata: string): BigNumber {
        let balance = gross
        for (const cmd of decodeFeeCommands(calldata)) {
          balance = balance.sub(balance.mul(BigNumber.from(cmd.params[2])).div(BigNumber.from(10).pow(18)))
        }
        return balance
      }

      it('sets the exact-input sweep floor to exactly what the sequential encoded portions leave', () => {
        const fees = [PORTION_A, PORTION_B, PORTION_C, PORTION_D]
        const spec = exactInSpec(fees, UniversalRouterVersion.V2_1_1)
        const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])

        const grossMin = exactInputGrossMin(BigNumber.from(spec.routing.quote.quotient.toString()), SLIPPAGE)
        const { commandTypes, inputs } = parseCommands(result.calldata)
        expect(settlementSweep(commandTypes, inputs).decoded[2].toString()).to.equal(
          replayEncodedCascade(grossMin, result.calldata).toString()
        )
        // The cascade pays three wei less than the naive sum here: tighter, never looser.
        expect(settlementSweep(commandTypes, inputs).decoded[2].toString()).to.equal('475312500000000003')
      })

      it('keeps the exact-input sweep floor satisfiable when later rescaled portions capture earlier flooring dust', () => {
        // Here the cascade pays one wei MORE than the naive sum, so a sum-derived sweep floor would revert a legitimate fill.
        const fees = [
          portion(216, RECIPIENT_A),
          portion(519, RECIPIENT_B),
          portion(917, RECIPIENT_C),
          portion(3292, RECIPIENT_D),
        ]
        const spec = buildSpec(
          { fee: fees, urVersion: UniversalRouterVersion.V2_1_1, slippageTolerance: new Percent(0, 1) },
          { quote: CurrencyAmount.fromRawAmount(WETH, '533206710') }
        )
        const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])

        const { commandTypes, inputs } = parseCommands(result.calldata)
        expect(settlementSweep(commandTypes, inputs).decoded[2].toString()).to.equal(
          replayEncodedCascade(BigNumber.from('533206710'), result.calldata).toString()
        )
        expect(settlementSweep(commandTypes, inputs).decoded[2].toString()).to.equal('269589314')
      })

      it('property fuzz: the encoded sweep floor is met by the encoded cascade for random fee sets', () => {
        // Deterministic PRNG so failures reproduce: encode, decode the portions back out, replay, and require the calldata's own SWEEP floor to match.
        let seed = 0x5eed >>> 0
        const rand = () => {
          seed = (seed + 0x6d2b79f5) >>> 0
          let t = seed
          t = Math.imul(t ^ (t >>> 15), t | 1)
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296
        }
        const recipients = [RECIPIENT_A, RECIPIENT_B, RECIPIENT_C, RECIPIENT_D]

        for (let run = 0; run < 150; run++) {
          const count = 1 + Math.floor(rand() * MAX_FEE_RECIPIENTS)
          const fees: Fee[] = []
          for (let i = 0; i < count; i++) {
            // fractional-bps fees in (0, 25%]
            const denominator = 10_000 + Math.floor(rand() * 9_999_999)
            const numerator = 1 + Math.floor(rand() * Math.floor(denominator / 4))
            fees.push({ kind: 'portion', recipient: recipients[i], fee: new Percent(numerator, denominator) })
          }
          const quote = BigNumber.from(Math.floor(1 + rand() * Number.MAX_SAFE_INTEGER)).mul(
            BigNumber.from(10).pow(Math.floor(rand() * 8))
          )
          const spec = buildSpec(
            { fee: fees, urVersion: UniversalRouterVersion.V2_1_1, slippageTolerance: new Percent(0, 1) },
            { quote: CurrencyAmount.fromRawAmount(WETH, quote.toString()) }
          )

          const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])
          const { commandTypes, inputs } = parseCommands(result.calldata)
          const floor = BigNumber.from(settlementSweep(commandTypes, inputs).decoded[2])
          const label = `run ${run}: gross=${quote.toString()} fees=${fees
            .map((fee) => {
              const f = (fee as { fee: Percent }).fee
              return `${f.numerator.toString()}/${f.denominator.toString()}`
            })
            .join(',')}`

          expect(floor.toString(), `${label} (exact fill)`).to.equal(
            replayEncodedCascade(quote, result.calldata).toString()
          )
          for (const bonus of [1, 3]) {
            const remaining = replayEncodedCascade(quote.add(bonus), result.calldata)
            expect(remaining.gte(floor), `${label} (fill +${bonus} wei leaves ${remaining.toString()})`).to.be.true
          }
        }
      })

      it('computeEncodeSwapsAmounts floors the net min-out at what the encoded cascade leaves', () => {
        const fees = [
          portion(216, RECIPIENT_A),
          portion(519, RECIPIENT_B),
          portion(917, RECIPIENT_C),
          portion(3292, RECIPIENT_D),
        ]
        const spec = buildSpec(
          { fee: fees, urVersion: UniversalRouterVersion.V2_1_1, slippageTolerance: new Percent(0, 1) },
          { quote: CurrencyAmount.fromRawAmount(WETH, '533206710') }
        )

        const amounts = computeEncodeSwapsAmounts(spec)
        expect(amounts.grossMinOrExactAmountOut.toString()).to.equal('533206710')
        expect(amounts.netMinOrExactAmountOut.toString()).to.equal('269589314')
      })

      it('refuses three 1/3 portions: together they reach 100% and would pay the swapper nothing', () => {
        const third = new Percent(1, 3)
        const fees: Fee[] = [
          { kind: 'portion', recipient: RECIPIENT_A, fee: third },
          { kind: 'portion', recipient: RECIPIENT_B, fee: third },
          { kind: 'portion', recipient: RECIPIENT_C, fee: third },
        ]
        const spec = buildSpec(
          { fee: fees, urVersion: UniversalRouterVersion.V2_1_1, slippageTolerance: new Percent(0, 1) },
          { quote: CurrencyAmount.fromRawAmount(WETH, '3') }
        )
        expect(() => SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])).to.throw(
          'Portion fees together exceed 100% of the swap output'
        )
      })

      it('deducts strictly more for four recipients than for the first one alone', () => {
        const oneFloor = parseCommands(
          SwapRouter.encodeSwaps(exactInSpec([PORTION_A], UniversalRouterVersion.V2_1_1), [buildV3ExactInStep()])
            .calldata
        )
        const fourFloor = parseCommands(
          SwapRouter.encodeSwaps(
            exactInSpec([PORTION_A, PORTION_B, PORTION_C, PORTION_D], UniversalRouterVersion.V2_1_1),
            [buildV3ExactInStep()]
          ).calldata
        )

        const one = settlementSweep(oneFloor.commandTypes, oneFloor.inputs).decoded[2]
        const four = settlementSweep(fourFloor.commandTypes, fourFloor.inputs).decoded[2]
        expect(BigNumber.from(four).lt(BigNumber.from(one))).to.be.true
      })

      it('the encoded (rescaled) portions pay each recipient their fraction of gross on-chain', () => {
        // Simulating the sequential payments with the encoded portions must pay each recipient its gross fraction.
        const fees = [PORTION_A, PORTION_B, PORTION_C, PORTION_D]
        const spec = exactInSpec(fees, UniversalRouterVersion.V2_1_1)
        const result = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])

        const grossMin = exactInputGrossMin(BigNumber.from(spec.routing.quote.quotient.toString()), SLIPPAGE)
        const encodedPortions = decodeFeeCommands(result.calldata).map((cmd) => BigNumber.from(cmd.params[2]))

        let balance = grossMin
        encodedPortions.forEach((portionValue, i) => {
          const paid = balance.mul(portionValue).div(BigNumber.from(10).pow(18))
          balance = balance.sub(paid)
          const f = (fees[i] as { fee: Percent }).fee
          const idealPaid = grossMin.mul(f.numerator.toString()).div(f.denominator.toString())
          expect(idealPaid.sub(paid).abs().lte(4), `recipient ${i} must receive its fraction of gross`).to.be.true
        })
      })

      it('rejects portions that together exceed the output', () => {
        const fees = [portion(6000, RECIPIENT_A), portion(6000, RECIPIENT_B)]
        expect(() =>
          SwapRouter.encodeSwaps(exactInSpec(fees, UniversalRouterVersion.V2_1_1), [buildV3ExactInStep()])
        ).to.throw('Portion fees together exceed 100% of the swap output')
      })
    })

    describe('100% total boundary', () => {
      const P60 = portion(6000, RECIPIENT_A) // 60%
      const P40 = portion(4000, RECIPIENT_B) // 40%
      const P40_MINUS_1BPS = portion(3999, RECIPIENT_B) // 39.99%
      const P40_PLUS_1BPS = portion(4001, RECIPIENT_B) // 40.01%

      it('throws at exactly 100%: the last portion would take the full remaining balance', () => {
        expect(() =>
          SwapRouter.encodeSwaps(exactInSpec([P60, P40], UniversalRouterVersion.V2_1_1), [buildV3ExactInStep()])
        ).to.throw('Portion fees together exceed 100% of the swap output')
      })

      it('encodes at 100% - 1 bps with a non-zero sweep floor', () => {
        const result = SwapRouter.encodeSwaps(exactInSpec([P60, P40_MINUS_1BPS], UniversalRouterVersion.V2_1_1), [
          buildV3ExactInStep(),
        ])
        const cmds = decodeFeeCommands(result.calldata)
        expect(cmds).to.have.length(2)
        expect(BigNumber.from(cmds[1].params[2]).lt(BigNumber.from(10).pow(18))).to.be.true

        const { commandTypes, inputs } = parseCommands(result.calldata)
        expect(BigNumber.from(settlementSweep(commandTypes, inputs).decoded[2]).gt(0)).to.be.true
      })

      it('throws just over 100% (100% + 1 bps)', () => {
        expect(() =>
          SwapRouter.encodeSwaps(exactInSpec([P60, P40_PLUS_1BPS], UniversalRouterVersion.V2_1_1), [
            buildV3ExactInStep(),
          ])
        ).to.throw('Portion fees together exceed 100% of the swap output')
      })

      it('computeEncodeSwapsAmounts throws at exactly 100% instead of returning a zero net output', () => {
        const spec = buildSpec({ fee: [P60, P40], urVersion: UniversalRouterVersion.V2_1_1 })
        expect(() => computeEncodeSwapsAmounts(spec)).to.throw('Portion fees together exceed 100% of the swap output')
      })

      it('computeEncodeSwapsAmounts throws just over 100% instead of underflowing', () => {
        const spec = buildSpec({ fee: [P60, P40_PLUS_1BPS], urVersion: UniversalRouterVersion.V2_1_1 })
        expect(() => computeEncodeSwapsAmounts(spec)).to.throw('Portion fees together exceed 100% of the swap output')
      })
    })

    describe('byte-identity with pre-multi-fee encoding (golden calldata from main)', () => {
      // Byte equality against calldata captured from unmodified main (48dea05c) proves the single-fee paths are untouched.
      const GOLDEN_PORTION: Fee = { kind: 'portion', recipient: FEE_RECIPIENT, fee: new Percent(5, 100) }
      const GOLDEN_FLAT: Fee = { kind: 'flat', recipient: FEE_RECIPIENT, amount: '100000000000000000' }

      it('single portion fee, exact input, V2_1_1 is byte-identical to main', () => {
        const mp = SwapRouter.encodeSwaps(
          buildSpec({ fee: GOLDEN_PORTION, urVersion: UniversalRouterVersion.V2_1_1 }),
          [buildV3ExactInStep()]
        )
        expect(mp.calldata).to.equal(ENCODE_SWAPS_GOLDEN.portionExactInV2_1_1.calldata)
        expect(mp.value).to.equal(ENCODE_SWAPS_GOLDEN.portionExactInV2_1_1.value)
      })

      it('single portion fee, exact input, V2_0 (bips) is byte-identical to main', () => {
        const mp = SwapRouter.encodeSwaps(buildSpec({ fee: GOLDEN_PORTION, urVersion: UniversalRouterVersion.V2_0 }), [
          buildV3ExactInStep(),
        ])
        expect(mp.calldata).to.equal(ENCODE_SWAPS_GOLDEN.portionExactInV2_0.calldata)
        expect(mp.value).to.equal(ENCODE_SWAPS_GOLDEN.portionExactInV2_0.value)
      })

      it('single flat fee, exact output is byte-identical to main', () => {
        const mp = SwapRouter.encodeSwaps(exactOutSpec(GOLDEN_FLAT), exactOutSteps())
        expect(mp.calldata).to.equal(ENCODE_SWAPS_GOLDEN.flatExactOutV2_1_1.calldata)
        expect(mp.value).to.equal(ENCODE_SWAPS_GOLDEN.flatExactOutV2_1_1.value)
      })

      it('no fee, exact input is byte-identical to main', () => {
        const mp = SwapRouter.encodeSwaps(buildSpec({ urVersion: UniversalRouterVersion.V2_1_1 }), [
          buildV3ExactInStep(),
        ])
        expect(mp.calldata).to.equal(ENCODE_SWAPS_GOLDEN.noFeeExactInV2_1_1.calldata)
        expect(mp.value).to.equal(ENCODE_SWAPS_GOLDEN.noFeeExactInV2_1_1.value)
      })
    })

    describe('flat fees on exact output', () => {
      it('emits one TRANSFER per recipient and settles the summed net amount', () => {
        const fees = [flat('100000000000000000', RECIPIENT_A), flat('50000000000000000', RECIPIENT_B)]
        const result = SwapRouter.encodeSwaps(exactOutSpec(fees), exactOutSteps())

        const cmds = decodeFeeCommands(result.calldata)
        expect(cmds.map((cmd) => cmd.type)).to.deep.equal([CommandType.TRANSFER, CommandType.TRANSFER])
        expect(cmds.map((cmd) => (cmd.params[1] as string).toLowerCase())).to.deep.equal([RECIPIENT_A, RECIPIENT_B])
        expect(cmds.map((cmd) => cmd.params[2].toString())).to.deep.equal(['100000000000000000', '50000000000000000'])

        const { commandTypes, inputs } = parseCommands(result.calldata)
        // flat transfers are absolute, so the deduction is exact rather than an upper bound
        expect(settlementSweep(commandTypes, inputs).decoded[2].toString()).to.equal('350000000000000000')
      })

      it('rejects flat fees whose total exceeds the exact output, even when each fits alone', () => {
        const fees = [flat('300000000000000000', RECIPIENT_A), flat('300000000000000000', RECIPIENT_B)]
        expect(() => SwapRouter.encodeSwaps(exactOutSpec(fees), exactOutSteps())).to.throw('FLAT_FEE_GT_AMOUNT')
      })
    })

    describe('validation', () => {
      it(`rejects more than ${MAX_FEE_RECIPIENTS} recipients`, () => {
        const fees = [PORTION_A, PORTION_B, PORTION_C, PORTION_D, portion(1, FEE_RECIPIENT)]
        expect(() =>
          SwapRouter.encodeSwaps(exactInSpec(fees, UniversalRouterVersion.V2_1_1), [buildV3ExactInStep()])
        ).to.throw('TOO_MANY_FEE_RECIPIENTS')
      })

      it(`accepts exactly ${MAX_FEE_RECIPIENTS} recipients`, () => {
        const fees = [PORTION_A, PORTION_B, PORTION_C, PORTION_D]
        expect(() =>
          SwapRouter.encodeSwaps(exactInSpec(fees, UniversalRouterVersion.V2_1_1), [buildV3ExactInStep()])
        ).to.not.throw()
      })

      it('rejects an empty fee array', () => {
        expect(() =>
          SwapRouter.encodeSwaps(exactInSpec([], UniversalRouterVersion.V2_1_1), [buildV3ExactInStep()])
        ).to.throw('AT_LEAST_ONE_FEE_RECIPIENT_REQUIRED')
      })

      it('rejects a fractional-bips single fee on UR 2.0', () => {
        const fees: Fee[] = [{ kind: 'portion', recipient: RECIPIENT_B, fee: new Percent(1, 3) }]
        expect(() =>
          SwapRouter.encodeSwaps(exactInSpec(fees, UniversalRouterVersion.V2_0), [buildV3ExactInStep()])
        ).to.throw('FRACTIONAL_BPS_PORTION_FEE_UNSUPPORTED_ON_V2_0')
      })

      it('rejects multiple recipients on UR 2.0 even when every fee is whole bips', () => {
        expect(() =>
          SwapRouter.encodeSwaps(exactInSpec([PORTION_A, PORTION_B], UniversalRouterVersion.V2_0), [
            buildV3ExactInStep(),
          ])
        ).to.throw('MULTIPLE_FEE_RECIPIENTS_REQUIRE_UR_V2_1_1')
      })

      it('rejects a portion fee mixed into an exact-output flat fee array', () => {
        const fees = [flat('100000000000000000', RECIPIENT_A), PORTION_B]
        expect(() => SwapRouter.encodeSwaps(exactOutSpec(fees), exactOutSteps())).to.throw(
          'INVALID_PORTION_FEE_TRADE_TYPE'
        )
      })

      it('rejects a flat fee mixed into an exact-input portion fee array', () => {
        const fees = [PORTION_A, flat('1000', RECIPIENT_B)]
        expect(() =>
          SwapRouter.encodeSwaps(exactInSpec(fees, UniversalRouterVersion.V2_1_1), [buildV3ExactInStep()])
        ).to.throw('INVALID_FLAT_FEE_TRADE_TYPE')
      })

      it('still requires router custody when any entry in the array is a portion fee', () => {
        const spec = buildSpec({
          fee: [PORTION_A, PORTION_B],
          urVersion: UniversalRouterVersion.V2_1_1,
          allowDirectTransfers: true,
          slippageTolerance: SLIPPAGE,
        })
        expect(() => validateEncodeSwaps(spec, [buildV3ExactInStep({ recipient: TEST_RECIPIENT })])).to.throw(
          'PORTION_FEE_REQUIRES_ROUTER_CUSTODY'
        )
      })
    })
  })

  describe('nativeErc20Input', () => {
    // scale from a 6-decimal native-ERC20 (e.g. Arc USDC) to 18-decimal native units
    const SCALE_6_TO_18 = BigNumber.from(10).pow(12)
    const TOKEN_20_DECIMALS = new Token(1, '0x1111111111111111111111111111111111111111', 20, 'T20', 'Twenty')

    describe('validateEncodeSwaps', () => {
      it('rejects native input', () => {
        const spec = buildSpec(
          { nativeErc20Input: true },
          {
            inputToken: ETH,
            outputToken: DAI,
            amount: CurrencyAmount.fromRawAmount(ETH, '1000000000000000000'),
            quote: CurrencyAmount.fromRawAmount(DAI, '1000000000000000000'),
          }
        )
        expect(() => validateEncodeSwaps(spec, [buildV3ExactInStep({}, [WETH, DAI])])).to.throw(
          'NATIVE_ERC20_INPUT_NATIVE_TOKEN'
        )
      })

      it('rejects a permit', () => {
        const spec = buildSpec({ nativeErc20Input: true, permit: TEST_PERMIT })
        expect(() => validateEncodeSwaps(spec, [buildV3ExactInStep()])).to.throw('NATIVE_ERC20_INPUT_PERMIT_CONFLICT')
      })

      it('rejects ApproveProxy token transfer mode', () => {
        const spec = buildSpec({
          nativeErc20Input: true,
          tokenTransferMode: TokenTransferMode.ApproveProxy,
          chainId: 1,
        })
        expect(() => validateEncodeSwaps(spec, [buildV3ExactInStep()])).to.throw('NATIVE_ERC20_INPUT_PROXY_CONFLICT')
      })

      it('rejects input tokens with more than 18 decimals', () => {
        const spec = buildSpec(
          { nativeErc20Input: true },
          {
            inputToken: TOKEN_20_DECIMALS,
            amount: CurrencyAmount.fromRawAmount(TOKEN_20_DECIMALS, '100000000000000000000'),
          }
        )
        expect(() => validateEncodeSwaps(spec, [buildV3ExactInStep({}, [TOKEN_20_DECIMALS, WETH])])).to.throw(
          'NATIVE_ERC20_INPUT_DECIMALS'
        )
      })
    })

    describe('SwapRouter.encodeSwaps', () => {
      it('skips the PERMIT2_TRANSFER_FROM ingress and attaches msg.value scaled from 6 to 18 decimals', () => {
        const spec = buildSpec({ nativeErc20Input: true })
        const { calldata, value } = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep()])

        // no ingress pull: the router is funded by msg.value
        const { commandTypes } = parseCommands(calldata)
        expect(commandTypes).to.deep.equal([CommandType.V3_SWAP_EXACT_IN, CommandType.SWEEP])

        // exact-input: value is the exact input amount, scaled to native units
        expect(BigNumber.from(value).toString()).to.equal(BigNumber.from('1000000').mul(SCALE_6_TO_18).toString())
      })

      it('still refunds unused input and scales the slippage-padded max for exact-output', () => {
        const spec = buildSpec(
          { tradeType: TradeType.EXACT_OUTPUT, nativeErc20Input: true },
          {
            amount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
            quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
          }
        )
        const { calldata, value } = SwapRouter.encodeSwaps(spec, [buildV3ExactOutStep()])

        const { commandTypes, inputs } = parseCommands(calldata)
        expect(commandTypes).to.deep.equal([CommandType.V3_SWAP_EXACT_OUT, CommandType.SWEEP, CommandType.SWEEP])

        // the exact-output refund returns the surplus as native (18 decimals): an ERC20 sweep
        // would floor to the token's decimals and strand dust in the router
        const refund = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[2])
        expect((refund[0] as string).toLowerCase()).to.equal(ETH_ADDRESS.toLowerCase())
        expect((refund[1] as string).toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())

        // value covers the slippage-padded maximum input, scaled to native units
        const maxIn = exactOutputMaxIn(BigNumber.from('1000000'), spec.slippageTolerance)
        expect(BigNumber.from(value).toString()).to.equal(maxIn.mul(SCALE_6_TO_18).toString())
      })

      it('uses a scale factor of 1 for an 18-decimal native-ERC20 (Celo-style)', () => {
        const inputAmount = '1000000000000000000'
        const spec = buildSpec(
          { nativeErc20Input: true },
          {
            inputToken: DAI,
            amount: CurrencyAmount.fromRawAmount(DAI, inputAmount),
          }
        )
        const { value } = SwapRouter.encodeSwaps(spec, [buildV3ExactInStep({ amountIn: inputAmount }, [DAI, WETH])])

        expect(BigNumber.from(value).toString()).to.equal(inputAmount)
      })

      it('leaves behavior unchanged when the flag is not set', () => {
        const { calldata, value } = SwapRouter.encodeSwaps(buildSpec(), [buildV3ExactInStep()])

        expect(value).to.equal('0x00')
        const { commandTypes } = parseCommands(calldata)
        expect(commandTypes).to.deep.equal([
          CommandType.PERMIT2_TRANSFER_FROM,
          CommandType.V3_SWAP_EXACT_IN,
          CommandType.SWEEP,
        ])
      })
    })
  })

  describe('behavioral parity with swapCallParameters', () => {
    const pool = makeV3Pool(USDC, WETH)
    const slippageTolerance = new Percent(25, 1000)

    it('matches exact-input safety bounds for a simple V3 route', () => {
      const route = new V3RouteSDK([pool], USDC, WETH)
      const trade = new RouterTrade({
        v2Routes: [],
        v3Routes: [
          {
            routev3: route,
            inputAmount: CurrencyAmount.fromRawAmount(USDC, '1000000'),
            outputAmount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
          },
        ],
        v4Routes: [],
        mixedRoutes: [],
        tradeType: TradeType.EXACT_INPUT,
      })

      const legacy = decodeExecute(
        SwapRouter.swapCallParameters(trade, swapOptions({ slippageTolerance, recipient: TEST_RECIPIENT })).calldata
      )
      const next = decodeExecute(
        SwapRouter.encodeSwaps(
          buildSpec(
            { slippageTolerance },
            {
              amount: CurrencyAmount.fromRawAmount(USDC, '1000000'),
              quote: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
            }
          ),
          [buildV3ExactInStep({ amountIn: '1000000' })]
        ).calldata
      )

      const legacySwap = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], legacy.inputs[0])
      const nextIngress = defaultAbiCoder.decode(['address', 'address', 'uint160'], next.inputs[0])
      const nextSettlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], next.inputs[2])

      expect(nextIngress[2].toString()).to.equal(legacySwap[1].toString())
      expect(nextSettlement[2].toString()).to.equal(legacySwap[2].toString())
    })

    it('matches exact-output safety bounds for a simple V3 route', () => {
      const route = new V3RouteSDK([pool], USDC, WETH)
      const trade = new RouterTrade({
        v2Routes: [],
        v3Routes: [
          {
            routev3: route,
            inputAmount: CurrencyAmount.fromRawAmount(USDC, '1050000'),
            outputAmount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
          },
        ],
        v4Routes: [],
        mixedRoutes: [],
        tradeType: TradeType.EXACT_OUTPUT,
      })

      const legacy = decodeExecute(
        SwapRouter.swapCallParameters(trade, swapOptions({ slippageTolerance, recipient: TEST_RECIPIENT })).calldata
      )
      const next = decodeExecute(
        SwapRouter.encodeSwaps(
          buildSpec(
            { tradeType: TradeType.EXACT_OUTPUT, slippageTolerance },
            {
              amount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
              quote: CurrencyAmount.fromRawAmount(USDC, '1050000'),
            }
          ),
          [
            buildV3ExactOutStep({
              amountOut: '500000000000000000',
              amountInMax: exactOutputMaxIn(BigNumber.from('1050000'), slippageTolerance).toString(),
            }),
          ]
        ).calldata
      )

      const legacySwap = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], legacy.inputs[0])
      const nextIngress = defaultAbiCoder.decode(['address', 'address', 'uint160'], next.inputs[0])
      const nextSettlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], next.inputs[2])

      expect(nextIngress[2].toString()).to.equal(legacySwap[2].toString())
      expect(nextSettlement[2].toString()).to.equal(legacySwap[1].toString())
    })

    it('matches exact-input fee settlement bounds for a simple V3 route', () => {
      const feePercent = new Percent(20, 10_000)
      const fee = { fee: feePercent, recipient: FEE_RECIPIENT }
      const grossQuote = BigNumber.from('500000000000000000')
      const slippageNumerator = BigNumber.from(slippageTolerance.numerator.toString())
      const slippageDenominator = BigNumber.from(slippageTolerance.denominator.toString())
      const expectedSettlement = exactInputGrossMin(grossQuote, slippageTolerance).sub(
        portionAmount(exactInputGrossMin(grossQuote, slippageTolerance), feePercent)
      )
      const legacyNetQuote = expectedSettlement
        .mul(slippageDenominator)
        .add(slippageDenominator.sub(slippageNumerator))
        .sub(1)
        .div(slippageDenominator.sub(slippageNumerator))
      const route = new V3RouteSDK([pool], USDC, WETH)
      const trade = new RouterTrade({
        v2Routes: [],
        v3Routes: [
          {
            routev3: route,
            inputAmount: CurrencyAmount.fromRawAmount(USDC, '1000000'),
            outputAmount: CurrencyAmount.fromRawAmount(WETH, legacyNetQuote.toString()),
          },
        ],
        v4Routes: [],
        mixedRoutes: [],
        tradeType: TradeType.EXACT_INPUT,
      })

      const legacy = decodeExecute(
        SwapRouter.swapCallParameters(trade, swapOptions({ slippageTolerance, recipient: TEST_RECIPIENT, fee }))
          .calldata
      )
      const next = decodeExecute(
        SwapRouter.encodeSwaps(
          buildSpec(
            {
              slippageTolerance,
              fee: { kind: 'portion', recipient: FEE_RECIPIENT, fee: feePercent },
            },
            {
              amount: CurrencyAmount.fromRawAmount(USDC, '1000000'),
              quote: CurrencyAmount.fromRawAmount(WETH, grossQuote.toString()),
            }
          ),
          [buildV3ExactInStep({ amountIn: '1000000' })]
        ).calldata
      )

      const legacySwap = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], legacy.inputs[0])
      const legacyFee = defaultAbiCoder.decode(['address', 'address', 'uint256'], legacy.inputs[1])
      const legacySettlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], legacy.inputs[2])

      const nextIngress = defaultAbiCoder.decode(['address', 'address', 'uint160'], next.inputs[0])
      const nextFee = defaultAbiCoder.decode(['address', 'address', 'uint256'], next.inputs[2])
      const nextSettlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], next.inputs[3])

      expect(nextIngress[2].toString()).to.equal(legacySwap[1].toString())
      expect(nextFee[2].toString()).to.equal(legacyFee[2].toString())
      expect(nextSettlement[2].toString()).to.equal(legacySettlement[2].toString())
    })

    it('matches exact-output flat-fee settlement bounds for a simple V3 route', () => {
      const flatFee = { amount: '100000000000000000', recipient: FEE_RECIPIENT }
      const route = new V3RouteSDK([pool], USDC, WETH)
      const trade = new RouterTrade({
        v2Routes: [],
        v3Routes: [
          {
            routev3: route,
            inputAmount: CurrencyAmount.fromRawAmount(USDC, '1050000'),
            outputAmount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
          },
        ],
        v4Routes: [],
        mixedRoutes: [],
        tradeType: TradeType.EXACT_OUTPUT,
      })

      const legacy = decodeExecute(
        SwapRouter.swapCallParameters(trade, swapOptions({ slippageTolerance, recipient: TEST_RECIPIENT, flatFee }))
          .calldata
      )
      const next = decodeExecute(
        SwapRouter.encodeSwaps(
          buildSpec(
            {
              tradeType: TradeType.EXACT_OUTPUT,
              slippageTolerance,
              fee: { kind: 'flat', recipient: FEE_RECIPIENT, amount: flatFee.amount },
            },
            {
              amount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
              quote: CurrencyAmount.fromRawAmount(USDC, '1050000'),
            }
          ),
          [
            buildV3ExactOutStep({
              amountOut: '500000000000000000',
              amountInMax: exactOutputMaxIn(BigNumber.from('1050000'), slippageTolerance).toString(),
            }),
          ]
        ).calldata
      )

      const legacySwap = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], legacy.inputs[0])
      const legacyFee = defaultAbiCoder.decode(['address', 'address', 'uint256'], legacy.inputs[1])
      const legacySettlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], legacy.inputs[2])

      const nextIngress = defaultAbiCoder.decode(['address', 'address', 'uint160'], next.inputs[0])
      const nextFee = defaultAbiCoder.decode(['address', 'address', 'uint256'], next.inputs[2])
      const nextSettlement = defaultAbiCoder.decode(['address', 'address', 'uint256'], next.inputs[3])

      expect(nextIngress[2].toString()).to.equal(legacySwap[2].toString())
      expect(nextFee[2].toString()).to.equal(legacyFee[2].toString())
      expect(nextSettlement[2].toString()).to.equal(legacySettlement[2].toString())
    })
  })

  describe('routerBalanceInput', () => {
    const balanceSpec = (overrides: Partial<SwapSpecification> = {}) =>
      buildSpec({ routerBalanceInput: {}, ...overrides })

    it('rejects the sender-as-recipient sentinel', () => {
      expect(() =>
        validateEncodeSwaps(balanceSpec({ recipient: SENDER_AS_RECIPIENT }), [buildV3ExactInStep()])
      ).to.throw('ROUTER_BALANCE_INPUT_EXPLICIT_RECIPIENT_REQUIRED')
    })

    it('rejects exact-output trades', () => {
      expect(() =>
        validateEncodeSwaps(
          buildSpec(
            { routerBalanceInput: {}, tradeType: TradeType.EXACT_OUTPUT },
            {
              amount: CurrencyAmount.fromRawAmount(WETH, '500000000000000000'),
              quote: CurrencyAmount.fromRawAmount(USDC, '1000000'),
            }
          ),
          [buildV3ExactOutStep()]
        )
      ).to.throw('ROUTER_BALANCE_INPUT_EXACT_INPUT_ONLY')
    })

    const nativeRouting = {
      inputToken: ETH,
      outputToken: USDC,
      amount: CurrencyAmount.fromRawAmount(ETH, '1000000000000000000'),
      quote: CurrencyAmount.fromRawAmount(USDC, '2000000000'),
    }
    const nativeSteps = (): SwapStep[] => [
      { type: 'WRAP_ETH', recipient: ROUTER_AS_RECIPIENT, amount: '1000000000000000000' },
      buildV3ExactInStep({ amountIn: '1000000000000000000' }, [WETH, USDC]),
    ]

    it('rejects a native input whose plan does not lead with WRAP_ETH', () => {
      expect(() =>
        validateEncodeSwaps(buildSpec({ routerBalanceInput: {} }, nativeRouting), [
          buildV3ExactInStep({ amountIn: '1000000000000000000' }, [WETH, USDC]),
        ])
      ).to.throw('ROUTER_BALANCE_INPUT_NATIVE_REQUIRES_WRAP')
    })

    it('accepts a mid-route WRAP_ETH in a native plan (a leg paid out ETH, the next wants WETH)', () => {
      expect(() =>
        validateEncodeSwaps(buildSpec({ routerBalanceInput: {} }, nativeRouting), [
          ...nativeSteps(),
          { type: 'WRAP_ETH', recipient: ROUTER_AS_RECIPIENT, amount: CONTRACT_BALANCE.toString() },
        ])
      ).to.not.throw()
    })

    it('rejects a native plan whose later leg still spends raw ETH after the wrap', () => {
      const rawEthV4: SwapStep = {
        type: 'V4_SWAP',
        v4Actions: [
          { action: 'SETTLE', currency: ETH_ADDRESS, amount: '500000000000000000', payerIsUser: false },
          {
            action: 'SWAP_EXACT_IN',
            currencyIn: ETH_ADDRESS,
            path: [
              { intermediateCurrency: USDC.address, fee: 500, tickSpacing: 10, hooks: ETH_ADDRESS, hookData: '0x' },
            ],
            amountIn: '500000000000000000',
            amountOutMinimum: '0',
          },
        ],
      }
      expect(() =>
        validateEncodeSwaps(buildSpec({ routerBalanceInput: {} }, nativeRouting), [...nativeSteps(), rawEthV4])
      ).to.throw('ROUTER_BALANCE_INPUT_NATIVE_LEG_UNSUPPORTED')
    })

    it('rejects a spender step carrying a user-paid settle in another currency', () => {
      // The step spends the input token, so the rewrite owns it — but the second
      // settle is in an unrelated currency the rewrite has no business funding.
      // Excusing the whole step would encode permit2.transferFrom(msg.sender) for
      // WETH, and on this arm msg.sender is the filler, not the swapper.
      const foreignPull: SwapStep = {
        type: 'V4_SWAP',
        v4Actions: [
          { action: 'SETTLE', currency: USDC.address, amount: '1000000', payerIsUser: true },
          { action: 'SETTLE', currency: WETH.address, amount: '1000000000000000000', payerIsUser: true },
          {
            action: 'SWAP_EXACT_IN',
            currencyIn: USDC.address,
            path: [
              { intermediateCurrency: WETH.address, fee: 500, tickSpacing: 10, hooks: ETH_ADDRESS, hookData: '0x' },
            ],
            amountIn: '1000000',
            amountOutMinimum: '0',
          },
        ],
      }
      expect(() => validateEncodeSwaps(balanceSpec(), [foreignPull])).to.throw(
        'PAYER_IS_USER_REQUIRES_DIRECT_TRANSFERS'
      )
    })

    it('still tolerates a user-paid settle in the input token, which the rewrite clears', () => {
      const inputPull: SwapStep = {
        type: 'V4_SWAP',
        v4Actions: [
          { action: 'SETTLE', currency: USDC.address, amount: '1000000', payerIsUser: true },
          {
            action: 'SWAP_EXACT_IN',
            currencyIn: USDC.address,
            path: [
              { intermediateCurrency: WETH.address, fee: 500, tickSpacing: 10, hooks: ETH_ADDRESS, hookData: '0x' },
            ],
            amountIn: '1000000',
            amountOutMinimum: '0',
          },
        ],
      }
      expect(() => validateEncodeSwaps(balanceSpec(), [inputPull])).to.not.throw()
      const [rewritten] = applyRouterBalanceInputToSteps([inputPull], USDC.address)
      expect(rewritten.type).to.equal('V4_SWAP')
      if (rewritten.type === 'V4_SWAP') {
        rewritten.v4Actions
          .filter((action) => action.action === 'SETTLE')
          .forEach((action) => {
            expect((action as any).payerIsUser).to.equal(false)
          })
      }
    })

    // Scott's shape: WETH delivered, split across v3 legs, then the whole remaining
    // balance unwrapped into a native v4 pool. The unwrap already claims everything,
    // so promoting a v3 leg used to drain the pot and starve it.
    const wethRouting = {
      inputToken: WETH,
      outputToken: DAI,
      amount: CurrencyAmount.fromRawAmount(WETH, '10000000000000000000'),
      quote: CurrencyAmount.fromRawAmount(DAI, '1000000000000000000'),
    }
    const nativeV4Leg = (): SwapStep => ({
      type: 'V4_SWAP',
      v4Actions: [
        { action: 'SETTLE', currency: ETH_ADDRESS, amount: '129000000000000000', payerIsUser: false },
        {
          action: 'SWAP_EXACT_IN',
          currencyIn: ETH_ADDRESS,
          path: [{ intermediateCurrency: DAI.address, fee: 500, tickSpacing: 10, hooks: ETH_ADDRESS, hookData: '0x' }],
          amountIn: '129000000000000000',
          amountOutMinimum: '0',
        },
      ],
    })
    const unwrapThenNativePlan = (): SwapStep[] => [
      buildV3ExactInStep({ amountIn: '1810000000000000000' }, [WETH, DAI]),
      buildV3ExactInStep({ amountIn: '7160000000000000000' }, [WETH, DAI]),
      buildV3ExactInStep({ amountIn: '900000000000000000' }, [WETH, DAI]),
      { type: 'UNWRAP_WETH', recipient: ROUTER_AS_RECIPIENT, amountMin: '129000000000000000' },
      nativeV4Leg(),
    ]

    it('leaves the WETH legs fixed and makes the post-unwrap leg spend the balance', () => {
      const steps = unwrapThenNativePlan()
      expect(() => validateEncodeSwaps(buildSpec({ routerBalanceInput: {} }, wethRouting), steps)).to.not.throw()

      const rewritten = applyRouterBalanceInputToSteps(steps, WETH.address, WETH.address)

      // order preserved, nothing promoted among the WETH legs
      expect(rewritten.map((step) => step.type)).to.deep.equal([
        'V3_SWAP_EXACT_IN',
        'V3_SWAP_EXACT_IN',
        'V3_SWAP_EXACT_IN',
        'UNWRAP_WETH',
        'V4_SWAP',
      ])
      expect(rewritten.slice(0, 3).map((step) => (step as V3SwapExactIn).amountIn)).to.deep.equal([
        '1810000000000000000',
        '7160000000000000000',
        '900000000000000000',
      ])
      expect(rewritten[3]).to.deep.equal(steps[3])

      const v4 = rewritten[4]
      expect(v4.type).to.equal('V4_SWAP')
      if (v4.type === 'V4_SWAP') {
        const settle = v4.v4Actions.find((action) => action.action === 'SETTLE')
        expect((settle as { amount: string }).amount).to.equal(CONTRACT_BALANCE.toString())
        const swap = v4.v4Actions.find((action) => action.action === 'SWAP_EXACT_IN')
        expect((swap as { amountIn: number }).amountIn).to.equal(0)
      }
    })

    // Trimmed from a real GuideStar plan (10 WETH -> USDT, prod, 2026-09-22). Its ETH
    // step already nominates a remainder with amountIn 0, which is how GuideStar writes
    // intermediate steps; promoting the fixed 0.09 leg as well gave two open-delta swaps.
    const guideStarEthStep = (): SwapStep => ({
      type: 'V4_SWAP',
      v4Actions: [
        { action: 'SETTLE', currency: ETH_ADDRESS, amount: CONTRACT_BALANCE.toString() },
        { action: 'SETTLE', currency: USDC.address, amount: CONTRACT_BALANCE.toString() },
        {
          action: 'SWAP_EXACT_IN_SINGLE',
          poolKey: {
            currency0: ETH_ADDRESS,
            currency1: USDC.address,
            fee: 100,
            tickSpacing: 1,
            hooks: ETH_ADDRESS,
          },
          zeroForOne: true,
          amountIn: '90000000000000000',
          amountOutMinimum: '247189110',
          hookData: '0x',
        },
        {
          action: 'SWAP_EXACT_IN_SINGLE',
          poolKey: {
            currency0: ETH_ADDRESS,
            currency1: DAI.address,
            fee: 100,
            tickSpacing: 1,
            hooks: ETH_ADDRESS,
          },
          zeroForOne: true,
          amountIn: '0',
          amountOutMinimum: '109856229',
          hookData: '0x',
        },
        { action: 'TAKE', currency: DAI.address, recipient: ROUTER_AS_RECIPIENT, amount: '0' },
      ],
    })

    const openDeltaEthSwaps = (step: SwapStep): number =>
      step.type === 'V4_SWAP'
        ? step.v4Actions.filter((action) => action.action === 'SWAP_EXACT_IN_SINGLE' && String(action.amountIn) === '0')
            .length
        : 0

    it('keeps the remainder the plan already nominated instead of adding a second', () => {
      const steps = [
        buildV3ExactInStep({ amountIn: '1810000000000000000' }, [WETH, DAI]),
        buildV3ExactInStep({ amountIn: '7160000000000000000' }, [WETH, DAI]),
        { type: 'UNWRAP_WETH', recipient: ROUTER_AS_RECIPIENT, amountMin: '129350000000000000' } as SwapStep,
        guideStarEthStep(),
      ]
      const rewritten = applyRouterBalanceInputToSteps(steps, WETH.address, WETH.address)

      expect(openDeltaEthSwaps(rewritten[3])).to.equal(1)
      expect(rewritten.slice(0, 2).map((step) => (step as V3SwapExactIn).amountIn)).to.deep.equal([
        '1810000000000000000',
        '7160000000000000000',
      ])
      // the fixed 0.09 slice keeps its amount; the pre-existing open delta stays open
      const v4 = rewritten[3]
      if (v4.type === 'V4_SWAP') {
        const amounts = v4.v4Actions
          .filter((action) => action.action === 'SWAP_EXACT_IN_SINGLE')
          .map((action) => String((action as { amountIn: unknown }).amountIn))
        expect(amounts).to.deep.equal(['90000000000000000', '0'])
      }
    })

    // The remainder logic is currency-parameterised, so the same bug reached any input
    // token whose v4 step nominated its own remainder, not just WETH.
    it('keeps a nominated remainder on an ERC20 input too', () => {
      const steps: SwapStep[] = [
        {
          type: 'V4_SWAP',
          v4Actions: [
            { action: 'SETTLE', currency: USDC.address, amount: MAX_UINT256.toString() },
            {
              action: 'SWAP_EXACT_IN',
              currencyIn: USDC.address,
              path: [
                { intermediateCurrency: DAI.address, fee: 100, tickSpacing: 1, hooks: ETH_ADDRESS, hookData: '0x' },
              ],
              amountIn: '5000000',
              amountOutMinimum: '0',
            },
            {
              action: 'SWAP_EXACT_IN',
              currencyIn: USDC.address,
              path: [
                { intermediateCurrency: WETH.address, fee: 500, tickSpacing: 10, hooks: ETH_ADDRESS, hookData: '0x' },
              ],
              amountIn: '0',
              amountOutMinimum: '0',
            },
            { action: 'TAKE', currency: DAI.address, recipient: ROUTER_AS_RECIPIENT, amount: '0' },
          ],
        },
      ]
      const [rewritten] = applyRouterBalanceInputToSteps(steps, USDC.address, WETH.address)
      expect(rewritten.type).to.equal('V4_SWAP')
      if (rewritten.type === 'V4_SWAP') {
        const amounts = rewritten.v4Actions
          .filter((action) => action.action === 'SWAP_EXACT_IN')
          .map((action) => String((action as { amountIn: unknown }).amountIn))
        expect(amounts).to.deep.equal(['5000000', '0'])
      }
    })

    it('refuses a step that already has two open-delta swaps on the input currency', () => {
      const step = guideStarEthStep()
      if (step.type === 'V4_SWAP') {
        step.v4Actions[2] = { ...step.v4Actions[2], amountIn: '0' } as (typeof step.v4Actions)[number]
      }
      const steps = [
        buildV3ExactInStep({ amountIn: '1810000000000000000' }, [WETH, DAI]),
        { type: 'UNWRAP_WETH', recipient: ROUTER_AS_RECIPIENT, amountMin: '1' } as SwapStep,
        step,
      ]
      expect(() => applyRouterBalanceInputToSteps(steps, WETH.address, WETH.address)).to.throw(
        'ROUTER_BALANCE_INPUT_MULTIPLE_OPEN_DELTA_SWAPS'
      )
    })

    it('refuses an unwrap with no native leg after it, at validate', () => {
      const steps = unwrapThenNativePlan().slice(0, 4)
      expect(() => validateEncodeSwaps(buildSpec({ routerBalanceInput: {} }, wethRouting), steps)).to.throw(
        'ROUTER_BALANCE_INPUT_UNWRAP_WITHOUT_NATIVE_LEG'
      )
    })

    it('refuses two native legs after the unwrap, at validate', () => {
      const steps = [...unwrapThenNativePlan(), nativeV4Leg()]
      expect(() => validateEncodeSwaps(buildSpec({ routerBalanceInput: {} }, wethRouting), steps)).to.throw(
        'ROUTER_BALANCE_INPUT_UNWRAP_MULTIPLE_NATIVE_LEGS'
      )
    })

    it('refuses a split leg with no comparable amount, at validate', () => {
      const steps = [
        buildV3ExactInStep({ amountIn: CONTRACT_BALANCE.toString() }),
        buildV3ExactInStep({ amountIn: '1000000' }),
      ]
      expect(() => validateEncodeSwaps(balanceSpec(), steps)).to.throw('ROUTER_BALANCE_INPUT_SPLIT_LEG_AMOUNT_UNKNOWN')
    })

    it('refuses a v4 step with two nominated remainders, at validate', () => {
      const steps: SwapStep[] = [
        {
          type: 'V4_SWAP',
          v4Actions: [
            { action: 'SETTLE', currency: USDC.address, amount: MAX_UINT256.toString() },
            {
              action: 'SWAP_EXACT_IN',
              currencyIn: USDC.address,
              path: [
                { intermediateCurrency: DAI.address, fee: 100, tickSpacing: 1, hooks: ETH_ADDRESS, hookData: '0x' },
              ],
              amountIn: '0',
              amountOutMinimum: '0',
            },
            {
              action: 'SWAP_EXACT_IN',
              currencyIn: USDC.address,
              path: [
                { intermediateCurrency: WETH.address, fee: 500, tickSpacing: 10, hooks: ETH_ADDRESS, hookData: '0x' },
              ],
              amountIn: '0',
              amountOutMinimum: '0',
            },
            { action: 'TAKE', currency: DAI.address, recipient: ROUTER_AS_RECIPIENT, amount: '0' },
          ],
        },
      ]
      expect(() => validateEncodeSwaps(balanceSpec(), steps)).to.throw('ROUTER_BALANCE_INPUT_MULTIPLE_OPEN_DELTA_SWAPS')
    })

    it('refuses a v4 exact-out action, which the open-delta ordering cannot see', () => {
      const steps: SwapStep[] = [
        {
          type: 'V4_SWAP',
          v4Actions: [
            { action: 'SETTLE', currency: USDC.address, amount: MAX_UINT256.toString() },
            {
              action: 'SWAP_EXACT_IN',
              currencyIn: USDC.address,
              path: [
                { intermediateCurrency: DAI.address, fee: 100, tickSpacing: 1, hooks: ETH_ADDRESS, hookData: '0x' },
              ],
              amountIn: '1000000',
              amountOutMinimum: '0',
            },
            {
              action: 'SWAP_EXACT_OUT_SINGLE',
              poolKey: {
                currency0: USDC.address,
                currency1: DAI.address,
                fee: 100,
                tickSpacing: 1,
                hooks: ETH_ADDRESS,
              },
              zeroForOne: true,
              amountOut: '1000',
              amountInMaximum: '5000000',
              hookData: '0x',
            },
            { action: 'TAKE', currency: DAI.address, recipient: ROUTER_AS_RECIPIENT, amount: '0' },
          ],
        },
      ]
      expect(() => validateEncodeSwaps(balanceSpec(), steps)).to.throw('ROUTER_BALANCE_INPUT_EXACT_INPUT_ONLY')
    })

    it('refuses a WETH leg after the unwrap', () => {
      const steps = [...unwrapThenNativePlan(), buildV3ExactInStep({ amountIn: '1' }, [WETH, DAI])]
      expect(() => validateEncodeSwaps(buildSpec({ routerBalanceInput: {} }, wethRouting), steps)).to.throw(
        'ROUTER_BALANCE_INPUT_WETH_LEG_AFTER_UNWRAP'
      )
    })

    it('refuses an unwrap with no native leg after it', () => {
      const steps = unwrapThenNativePlan().slice(0, 4)
      expect(() => applyRouterBalanceInputToSteps(steps, WETH.address, WETH.address)).to.throw(
        'ROUTER_BALANCE_INPUT_UNWRAP_WITHOUT_NATIVE_LEG'
      )
    })

    it('still promotes the input leg when the unwrap drains an intermediate token', () => {
      // USDC delivered: the unwrap eats WETH the USDC legs produced, not the input pot.
      const steps = [
        buildV3ExactInStep({ amountIn: '1000000' }),
        { type: 'UNWRAP_WETH', recipient: ROUTER_AS_RECIPIENT, amountMin: '0' } as SwapStep,
        nativeV4Leg(),
      ]
      const rewritten = applyRouterBalanceInputToSteps(steps, USDC.address, WETH.address)
      expect((rewritten[0] as V3SwapExactIn).amountIn).to.equal(CONTRACT_BALANCE.toString())
      expect(rewritten[2]).to.deep.equal(steps[2])
    })

    it('rejects a WRAP_ETH at hop 0 of an ERC20 balance plan', () => {
      expect(() =>
        validateEncodeSwaps(balanceSpec(), [
          { type: 'WRAP_ETH', recipient: ROUTER_AS_RECIPIENT, amount: '1' },
          buildV3ExactInStep(),
        ])
      ).to.throw('ROUTER_BALANCE_INPUT_NATIVE_INPUT')
    })

    it('accepts a mid-route WRAP_ETH in an ERC20 balance plan', () => {
      expect(() =>
        validateEncodeSwaps(balanceSpec(), [
          buildV3ExactInStep(),
          { type: 'WRAP_ETH', recipient: ROUTER_AS_RECIPIENT, amount: CONTRACT_BALANCE.toString() },
        ])
      ).to.not.throw()
    })

    it('encodes a native balance swap: full wrap, post-wrap floor, dust sweep, zero value', () => {
      const result = SwapRouter.encodeSwaps(
        buildSpec({ routerBalanceInput: { minimumAmount: '990000000000000000' }, chainId: 1 }, nativeRouting),
        nativeSteps()
      )
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(result.value).to.equal('0x00')
      expect(commandTypes).to.deep.equal([
        CommandType.WRAP_ETH,
        CommandType.BALANCE_CHECK_ERC20,
        CommandType.V3_SWAP_EXACT_IN,
        CommandType.SWEEP,
        CommandType.SWEEP,
      ])

      const wrap = defaultAbiCoder.decode(['address', 'uint256'], inputs[0])
      expect(wrap[0]).to.equal(ROUTER_AS_RECIPIENT)
      expect(wrap[1].toString()).to.equal(CONTRACT_BALANCE.toString())

      const check = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[1])
      expect(check[1].toLowerCase()).to.equal(WETH.address.toLowerCase())
      expect(check[2].toString()).to.equal('990000000000000000')

      const swap = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], inputs[2])
      expect(swap[1].toString()).to.equal(CONTRACT_BALANCE.toString())
      expect(swap[4]).to.equal(false)

      const dust = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[4])
      expect(dust[0].toLowerCase()).to.equal(ETH_ADDRESS.toLowerCase())
      expect(dust[1].toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())
      expect(dust[2].toString()).to.equal('0')
    })

    it('rejects permits', () => {
      expect(() => validateEncodeSwaps(balanceSpec({ permit: TEST_PERMIT }), [buildV3ExactInStep()])).to.throw(
        'ROUTER_BALANCE_INPUT_PERMIT_CONFLICT'
      )
    })

    it('rejects ApproveProxy', () => {
      expect(() =>
        validateEncodeSwaps(balanceSpec({ tokenTransferMode: TokenTransferMode.ApproveProxy, chainId: 1 }), [
          buildV3ExactInStep(),
        ])
      ).to.throw('ROUTER_BALANCE_INPUT_PROXY_CONFLICT')
    })

    it('rejects allowDirectTransfers', () => {
      expect(() => validateEncodeSwaps(balanceSpec({ allowDirectTransfers: true }), [buildV3ExactInStep()])).to.throw(
        'ROUTER_BALANCE_INPUT_DIRECT_TRANSFERS_CONFLICT'
      )
    })

    it('rejects a minimumAmount without chainId', () => {
      expect(() =>
        validateEncodeSwaps(balanceSpec({ routerBalanceInput: { minimumAmount: '1000000' } }), [buildV3ExactInStep()])
      ).to.throw('ROUTER_BALANCE_INPUT_MINIMUM_REQUIRES_CHAIN_ID')
    })

    // Split routes: the fixed legs keep their quoted amounts and the largest
    // leg is rewritten to CONTRACT_BALANCE and moved last, absorbing all
    // delivery variance.
    it('encodes a split: fixed leg first, CONTRACT_BALANCE remainder last', () => {
      const result = SwapRouter.encodeSwaps(balanceSpec(), [
        // largest leg deliberately FIRST so the reorder is exercised
        buildV3ExactInStep({ amountIn: '900000' }, [USDC, DAI, WETH], [500, 3000]),
        buildV3ExactInStep({ amountIn: '100000' }),
      ])
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(commandTypes).to.deep.equal([
        CommandType.V3_SWAP_EXACT_IN,
        CommandType.V3_SWAP_EXACT_IN,
        CommandType.SWEEP,
      ])
      const firstLeg = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], inputs[0])
      expect(firstLeg[1].toString()).to.equal('100000')
      const remainderLeg = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], inputs[1])
      expect(remainderLeg[1].toString()).to.equal(CONTRACT_BALANCE.toString())
      expect(remainderLeg[4]).to.equal(false)
    })

    // A remainder leg with its own continuation hops has no safe position: leg-ordered
    // and token-ordered plans want opposite insertion points, so this is refused.
    it('refuses a remainder leg that carries its own continuation hops', () => {
      expect(() =>
        SwapRouter.encodeSwaps(balanceSpec(), [
          buildV3ExactInStep({ amountIn: '900000' }, [USDC, WETH], [500]),
          buildV3ExactInStep({ amountIn: '1' }, [WETH, DAI], [3000]),
          buildV3ExactInStep({ amountIn: '100000' }),
        ])
      ).to.throw('ROUTER_BALANCE_INPUT_REMAINDER_LEG_NOT_REORDERABLE')
    })

    it('refuses two multi-hop legs that both chain through the same intermediate', () => {
      expect(() =>
        SwapRouter.encodeSwaps(balanceSpec(), [
          buildV3ExactInStep({ amountIn: '900000' }, [USDC, WETH], [500]),
          buildV3ExactInStep({ amountIn: '1' }, [WETH, DAI], [3000]),
          buildV3ExactInStep({ amountIn: '100000' }, [USDC, WETH], [500]),
          buildV3ExactInStep({ amountIn: '1' }, [WETH, DAI], [3000]),
        ])
      ).to.throw('ROUTER_BALANCE_INPUT_REMAINDER_LEG_NOT_REORDERABLE')
    })

    it('accepts a plan whose single spending step is not first', () => {
      const result = SwapRouter.encodeSwaps(balanceSpec(), [
        buildV3ExactInStep({ amountIn: '0' }, [DAI, WETH]),
        buildV3ExactInStep({}, [USDC, DAI]),
      ])
      const { inputs } = decodeExecute(result.calldata)
      const spender = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], inputs[1])
      expect(spender[1].toString()).to.equal(CONTRACT_BALANCE.toString())
    })

    it('encodes a split whose largest leg is V4: v3 slice fixed first, V4 settles CONTRACT_BALANCE last', () => {
      const v4Leg = (amountIn: string): SwapStep => ({
        type: 'V4_SWAP',
        v4Actions: [
          { action: 'SETTLE', currency: USDC.address, amount: amountIn, payerIsUser: false },
          {
            action: 'SWAP_EXACT_IN',
            currencyIn: USDC.address,
            path: [
              { intermediateCurrency: WETH.address, fee: 500, tickSpacing: 10, hooks: ETH_ADDRESS, hookData: '0x' },
            ],
            amountIn,
            amountOutMinimum: '0',
          },
        ],
      })
      const result = SwapRouter.encodeSwaps(balanceSpec(), [
        v4Leg('900000'),
        buildV3ExactInStep({ amountIn: '100000' }),
      ])
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)
      expect(commandTypes).to.deep.equal([CommandType.V3_SWAP_EXACT_IN, CommandType.V4_SWAP, CommandType.SWEEP])
      const fixedLeg = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], inputs[0])
      expect(fixedLeg[1].toString()).to.equal('100000')
      const parsed = V4BaseActionsParser.parseCalldata(inputs[1], URVersion.V2_0)
      expect(parsed.actions[0].actionName).to.equal('SETTLE')
      expect((parsed.actions[0].params[1].value as BigNumber).toString()).to.equal(CONTRACT_BALANCE.toString())
      expect(((parsed.actions[1].params[0].value as any).amountIn as BigNumber).toString()).to.equal('0')
    })

    it('encodes a split whose V4 leg is the fixed slice and the v3 leg the remainder', () => {
      const v4Leg = (amountIn: string): SwapStep => ({
        type: 'V4_SWAP',
        v4Actions: [
          { action: 'SETTLE', currency: USDC.address, amount: amountIn, payerIsUser: false },
          {
            action: 'SWAP_EXACT_IN',
            currencyIn: USDC.address,
            path: [
              { intermediateCurrency: WETH.address, fee: 500, tickSpacing: 10, hooks: ETH_ADDRESS, hookData: '0x' },
            ],
            amountIn,
            amountOutMinimum: '0',
          },
        ],
      })
      const result = SwapRouter.encodeSwaps(balanceSpec(), [
        v4Leg('100000'),
        buildV3ExactInStep({ amountIn: '900000' }),
      ])
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)
      expect(commandTypes).to.deep.equal([CommandType.V4_SWAP, CommandType.V3_SWAP_EXACT_IN, CommandType.SWEEP])
      const parsed = V4BaseActionsParser.parseCalldata(inputs[0], URVersion.V2_0)
      expect((parsed.actions[0].params[1].value as BigNumber).toString()).to.equal('100000')
      expect(((parsed.actions[1].params[0].value as any).amountIn as BigNumber).toString()).to.equal('100000')
      const remainderLeg = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], inputs[1])
      expect(remainderLeg[1].toString()).to.equal(CONTRACT_BALANCE.toString())
    })

    it('encodes a v4 first hop with two input swaps: fixed slice first, open-delta swap last', () => {
      const swap = (amountIn: string, intermediate: string): V4Action => ({
        action: 'SWAP_EXACT_IN',
        currencyIn: USDC.address,
        path: [{ intermediateCurrency: intermediate, fee: 500, tickSpacing: 10, hooks: ETH_ADDRESS, hookData: '0x' }],
        amountIn,
        amountOutMinimum: '0',
      })
      const step: V4Swap = {
        type: 'V4_SWAP',
        v4Actions: [
          { action: 'SETTLE', currency: USDC.address, amount: '1000000', payerIsUser: false },
          swap('600000', WETH.address),
          swap('400000', WETH.address),
        ],
      }
      const result = SwapRouter.encodeSwaps(balanceSpec(), [step])
      const { inputs } = decodeExecute(result.calldata)
      const parsed = V4BaseActionsParser.parseCalldata(inputs[0], URVersion.V2_0)
      expect(parsed.actions.map((a) => a.actionName)).to.deep.equal(['SETTLE', 'SWAP_EXACT_IN', 'SWAP_EXACT_IN'])
      expect((parsed.actions[0].params[1].value as BigNumber).toString()).to.equal(CONTRACT_BALANCE.toString())
      // the smaller slice keeps its quoted amount; the largest swap consumes the open delta and runs last
      expect(((parsed.actions[1].params[0].value as any).amountIn as BigNumber).toString()).to.equal('400000')
      expect(((parsed.actions[2].params[0].value as any).amountIn as BigNumber).toString()).to.equal('0')
    })

    it('forces payerIsUser to false on a spender leg that arrived flagged', () => {
      const result = SwapRouter.encodeSwaps(balanceSpec(), [buildV3ExactInStep({ payerIsUser: true })])
      const { inputs } = decodeExecute(result.calldata)
      const swap = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], inputs[0])
      expect(swap[1].toString()).to.equal(CONTRACT_BALANCE.toString())
      expect(swap[4]).to.equal(false)
    })

    it('forces payerIsUser to false on every leg of a split, not just the remainder', () => {
      const result = SwapRouter.encodeSwaps(balanceSpec(), [
        buildV3ExactInStep({ amountIn: '900000', payerIsUser: true }, [USDC, DAI, WETH], [500, 3000]),
        buildV3ExactInStep({ amountIn: '100000', payerIsUser: true }),
      ])
      const { inputs } = decodeExecute(result.calldata)
      const fixedLeg = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], inputs[0])
      expect(fixedLeg[1].toString()).to.equal('100000')
      expect(fixedLeg[4]).to.equal(false)
      const remainderLeg = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], inputs[1])
      expect(remainderLeg[1].toString()).to.equal(CONTRACT_BALANCE.toString())
      expect(remainderLeg[4]).to.equal(false)
    })

    it('forces payerIsUser to false on a fixed V4 leg SETTLE while keeping its amount', () => {
      const v4Leg: SwapStep = {
        type: 'V4_SWAP',
        v4Actions: [
          { action: 'SETTLE', currency: USDC.address, amount: '100000', payerIsUser: true },
          {
            action: 'SWAP_EXACT_IN',
            currencyIn: USDC.address,
            path: [
              { intermediateCurrency: WETH.address, fee: 500, tickSpacing: 10, hooks: ETH_ADDRESS, hookData: '0x' },
            ],
            amountIn: '100000',
            amountOutMinimum: '0',
          },
        ],
      }
      const result = SwapRouter.encodeSwaps(balanceSpec(), [v4Leg, buildV3ExactInStep({ amountIn: '900000' })])
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)
      expect(commandTypes).to.deep.equal([CommandType.V4_SWAP, CommandType.V3_SWAP_EXACT_IN, CommandType.SWEEP])
      const parsed = V4BaseActionsParser.parseCalldata(inputs[0], URVersion.V2_0)
      expect(parsed.actions[0].actionName).to.equal('SETTLE')
      expect((parsed.actions[0].params[1].value as BigNumber).toString()).to.equal('100000')
      expect(parsed.actions[0].params[2].value).to.equal(false)
    })

    it('encodes a v3 balance swap with no ingress and CONTRACT_BALANCE on hop 0', () => {
      const result = SwapRouter.encodeSwaps(balanceSpec(), [buildV3ExactInStep()])
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(result.value).to.equal('0x00')
      expect(commandTypes).to.deep.equal([CommandType.V3_SWAP_EXACT_IN, CommandType.SWEEP])

      const swap = defaultAbiCoder.decode(['address', 'uint256', 'uint256', 'bytes', 'bool'], inputs[0])
      expect(swap[0]).to.equal(ROUTER_AS_RECIPIENT)
      expect(swap[1].toString()).to.equal(CONTRACT_BALANCE.toString())
      expect(swap[4]).to.equal(false)

      const sweep = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[1])
      const expectedGrossMin = exactInputGrossMin(BigNumber.from('500000000000000000'), new Percent(5, 100))
      expect(sweep[0].toLowerCase()).to.equal(WETH.address.toLowerCase())
      expect(sweep[1].toLowerCase()).to.equal(TEST_RECIPIENT.toLowerCase())
      expect(sweep[2].toString()).to.equal(expectedGrossMin.toString())
    })

    it('leads with BALANCE_CHECK_ERC20 when minimumAmount is set', () => {
      const result = SwapRouter.encodeSwaps(
        balanceSpec({ routerBalanceInput: { minimumAmount: '999000' }, chainId: 1 }),
        [buildV3ExactInStep()]
      )
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(commandTypes).to.deep.equal([
        CommandType.BALANCE_CHECK_ERC20,
        CommandType.V3_SWAP_EXACT_IN,
        CommandType.SWEEP,
      ])

      const check = defaultAbiCoder.decode(['address', 'address', 'uint256'], inputs[0])
      expect(check[0].toLowerCase()).to.equal(UNIVERSAL_ROUTER_ADDRESS(UniversalRouterVersion.V2_0, 1).toLowerCase())
      expect(check[1].toLowerCase()).to.equal(USDC.address.toLowerCase())
      expect(check[2].toString()).to.equal('999000')
    })

    it('encodes a pure-v4 balance swap as SETTLE(CONTRACT_BALANCE) + open-delta swap', () => {
      const step: V4Swap = {
        type: 'V4_SWAP',
        v4Actions: [
          {
            action: 'SWAP_EXACT_IN',
            currencyIn: USDC.address,
            path: [
              {
                intermediateCurrency: WETH.address,
                fee: 500,
                tickSpacing: 10,
                hooks: ETH_ADDRESS,
                hookData: '0x',
              },
            ],
            amountIn: '1000000',
            amountOutMinimum: '0',
          },
          { action: 'TAKE_ALL', currency: WETH.address, minAmount: '0' },
        ],
      }
      // TAKE_ALL is refused outside direct transfers; keep the plan router-custody
      const routerCustodyStep: V4Swap = { ...step, v4Actions: [step.v4Actions[0]] }

      const result = SwapRouter.encodeSwaps(balanceSpec(), [routerCustodyStep])
      const { inputs } = decodeExecute(result.calldata)
      const { commandTypes } = parseCommands(result.calldata)

      expect(commandTypes).to.deep.equal([CommandType.V4_SWAP, CommandType.SWEEP])

      const parsed = V4BaseActionsParser.parseCalldata(inputs[0], URVersion.V2_0)
      expect(parsed.actions[0].actionName).to.equal('SETTLE')
      expect((parsed.actions[0].params[1].value as BigNumber).toString()).to.equal(CONTRACT_BALANCE.toString())
      expect(parsed.actions[0].params[2].value).to.equal(false)
      expect(parsed.actions[1].actionName).to.equal('SWAP_EXACT_IN')
      const swapParams = parsed.actions[1].params[0].value as any
      expect(swapParams.amountIn.toString()).to.equal('0')
    })

    it('refuses a v4 step whose input SETTLE comes after the swap', () => {
      const swap: V4Action = {
        action: 'SWAP_EXACT_IN',
        currencyIn: USDC.address,
        path: [{ intermediateCurrency: WETH.address, fee: 500, tickSpacing: 10, hooks: ETH_ADDRESS, hookData: '0x' }],
        amountIn: '0',
        amountOutMinimum: '0',
      }
      const settle: V4Action = { action: 'SETTLE', currency: USDC.address, amount: '1000000', payerIsUser: false }
      const take: V4Action = { action: 'TAKE', currency: WETH.address, recipient: ROUTER_AS_RECIPIENT, amount: '0' }

      const swapFirst: V4Swap = { type: 'V4_SWAP', v4Actions: [swap, settle, take] }
      expect(() => validateEncodeSwaps(balanceSpec(), [swapFirst])).to.throw(
        'ROUTER_BALANCE_INPUT_V4_SETTLE_BEFORE_SWAP'
      )

      const settleFirst: V4Swap = { type: 'V4_SWAP', v4Actions: [settle, swap, take] }
      const result = SwapRouter.encodeSwaps(balanceSpec(), [settleFirst])
      const { commandTypes } = parseCommands(result.calldata)
      expect(commandTypes).to.deep.equal([CommandType.V4_SWAP, CommandType.SWEEP])
    })

    it('rewrites an existing v4 SETTLE of the input token instead of adding a second', () => {
      const step: V4Swap = {
        type: 'V4_SWAP',
        v4Actions: [
          { action: 'SETTLE', currency: USDC.address, amount: '1000000', payerIsUser: false },
          {
            action: 'SWAP_EXACT_IN',
            currencyIn: USDC.address,
            path: [
              {
                intermediateCurrency: WETH.address,
                fee: 500,
                tickSpacing: 10,
                hooks: ETH_ADDRESS,
                hookData: '0x',
              },
            ],
            amountIn: '0',
            amountOutMinimum: '0',
          },
        ],
      }

      const result = SwapRouter.encodeSwaps(balanceSpec(), [step])
      const { inputs } = decodeExecute(result.calldata)

      const parsed = V4BaseActionsParser.parseCalldata(inputs[0], URVersion.V2_0)
      expect(parsed.actions.length).to.equal(2)
      expect(parsed.actions[0].actionName).to.equal('SETTLE')
      expect((parsed.actions[0].params[1].value as BigNumber).toString()).to.equal(CONTRACT_BALANCE.toString())
    })
  })
})
