import { expect } from 'chai'
import { BigNumber } from 'ethers'
import { defaultAbiCoder } from 'ethers/lib/utils'
import { Actions, V4BaseActionsParser } from '@uniswap/v4-sdk'
import { Trade as RouterTrade, MixedRouteSDK } from '@uniswap/router-sdk'
import { Pair } from '@uniswap/v2-sdk'
import { Currency, CurrencyAmount, TradeType } from '@uniswap/sdk-core'
import { SwapRouter } from '../../src/swapRouter'
import { CommandType } from '../../src/utils/routerCommands'
import { ALREADY_PAID, CONTRACT_BALANCE, ROUTER_AS_RECIPIENT, UniversalRouterVersion } from '../../src/utils/constants'
import { toV4URVersion } from '../../src/utils/toV4URVersion'
import { ETHER, WETH, USDC, DAI, makeV3Pool, makeV4Pool, parseCommands, swapOptions } from '../utils/uniswapData'

const WETH_USDC_V3 = makeV3Pool(WETH, USDC)
const WETH_USDC_V4 = makeV4Pool(WETH, USDC)
const ETH_USDC_V4 = makeV4Pool(ETHER, USDC)
const USDC_DAI_V2 = new Pair(
  CurrencyAmount.fromRawAmount(USDC, '1000000000000'),
  CurrencyAmount.fromRawAmount(DAI, '1000000000000000000000000')
)
const WETH_DAI_V2 = new Pair(
  CurrencyAmount.fromRawAmount(WETH, '1000000000000000000000'),
  CurrencyAmount.fromRawAmount(DAI, '1000000000000000000000000')
)

const V2_INPUT_TYPES: Record<string, string[]> = {
  [UniversalRouterVersion.V2_0]: ['address', 'uint256', 'uint256', 'address[]', 'bool'],
  [UniversalRouterVersion.V2_1_1]: ['address', 'uint256', 'uint256', 'address[]', 'bool', 'uint256[]'],
}

function encodeMixed(
  mixedRoute: MixedRouteSDK<Currency, Currency>,
  inputAmount: string,
  urVersion: UniversalRouterVersion
) {
  const trade = new RouterTrade({
    mixedRoutes: [
      {
        mixedRoute,
        inputAmount: CurrencyAmount.fromRawAmount(mixedRoute.input, inputAmount),
        outputAmount: CurrencyAmount.fromRawAmount(mixedRoute.output, '1000000000000000000'),
      },
    ],
    tradeType: TradeType.EXACT_INPUT,
  })
  return parseCommands(SwapRouter.swapCallParameters(trade, swapOptions({ urVersion })).calldata)
}

function v2AmountIn(commandTypes: number[], inputs: string[], urVersion: UniversalRouterVersion): BigNumber {
  const v2Idx = commandTypes.indexOf(CommandType.V2_SWAP_EXACT_IN)
  expect(v2Idx).to.not.equal(-1, 'expected a V2_SWAP_EXACT_IN command')
  return defaultAbiCoder.decode(V2_INPUT_TYPES[urVersion], inputs[v2Idx])[1]
}

function v4TakeRecipient(commandTypes: number[], inputs: string[], urVersion: UniversalRouterVersion): string {
  const v4Idx = commandTypes.indexOf(CommandType.V4_SWAP)
  expect(v4Idx).to.not.equal(-1, 'expected a V4_SWAP command')
  const take = V4BaseActionsParser.parseCalldata(inputs[v4Idx], toV4URVersion(urVersion)).actions.find(
    (action) => action.actionType === Actions.TAKE
  )
  if (take === undefined) throw new Error('expected a TAKE action')
  return take.params[1].value
}

describe('Mixed route v2 section funded by the previous section', () => {
  for (const urVersion of [UniversalRouterVersion.V2_0, UniversalRouterVersion.V2_1_1]) {
    describe(`UR ${urVersion}`, () => {
      it('v3 -> v2: v3 pays the pair directly and the v2 swap spends ALREADY_PAID', () => {
        const { commandTypes, inputs } = encodeMixed(
          new MixedRouteSDK([WETH_USDC_V3, USDC_DAI_V2], WETH, DAI),
          '1000000000000000000',
          urVersion
        )

        const v3Idx = commandTypes.indexOf(CommandType.V3_SWAP_EXACT_IN)
        const v3Recipient = defaultAbiCoder.decode(['address'], inputs[v3Idx])[0]
        expect(v3Recipient.toLowerCase()).to.equal(USDC_DAI_V2.liquidityToken.address.toLowerCase())
        expect(v2AmountIn(commandTypes, inputs, urVersion).toString()).to.equal(ALREADY_PAID.toString())
      })

      it('v4 -> v2: TAKE pays the pair directly and the v2 swap spends ALREADY_PAID', () => {
        const { commandTypes, inputs } = encodeMixed(
          new MixedRouteSDK([WETH_USDC_V4, USDC_DAI_V2], WETH, DAI),
          '1000000000000000000',
          urVersion
        )

        expect(v4TakeRecipient(commandTypes, inputs, urVersion).toLowerCase()).to.equal(
          USDC_DAI_V2.liquidityToken.address.toLowerCase()
        )
        expect(v2AmountIn(commandTypes, inputs, urVersion).toString()).to.equal(ALREADY_PAID.toString())
      })

      it('v4 ETH -> wrap -> v2 WETH: the router holds the input, so the v2 swap spends CONTRACT_BALANCE', () => {
        const { commandTypes, inputs } = encodeMixed(
          new MixedRouteSDK([ETH_USDC_V4, WETH_DAI_V2], USDC, DAI),
          '1000000000',
          urVersion
        )

        expect(v4TakeRecipient(commandTypes, inputs, urVersion)).to.equal(ROUTER_AS_RECIPIENT)
        expect(commandTypes).to.include(CommandType.WRAP_ETH)
        expect(v2AmountIn(commandTypes, inputs, urVersion).toString()).to.equal(CONTRACT_BALANCE.toString())
      })
    })
  }
})
