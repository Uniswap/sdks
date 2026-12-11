/**
 * The README quickstart, compiled. Everything below the marker must match the README's quickstart
 * code block exactly (src/readme.test.ts enforces it), so the documented usage cannot stop
 * typechecking unnoticed.
 */
// the README block below keeps its own import layout, which this file must match verbatim
/* eslint-disable import/order */
import { type EIP1193Provider } from 'viem'

declare global {
  interface Window {
    ethereum: EIP1193Provider
  }
}

// --- README quickstart ---
import { createPublicClient, createWalletClient, custom, erc20Abi, http, parseUnits } from 'viem'
import { mainnet } from 'viem/chains'
import {
  buildIncreasePosition,
  discoverMorphoMarkets,
  getMarginAddresses,
  parseLeverageX18,
  permit2ApproveCall,
  sizeIncrease,
  toPoolKey,
} from '../../src/index.js'

const addresses = getMarginAddresses(mainnet.id)!
const publicClient = createPublicClient({ chain: mainnet, transport: http() })
const walletClient = createWalletClient({ chain: mainnet, transport: custom(window.ethereum) })
// The wallet signs every transaction and owns the MarginAccount.
const [owner] = await walletClient.requestAddresses()
// A per-call parameter: a Universal Router the margin router supports (see Deployments).
const universalRouter = '0x000000006783f81d94E13BbC0A0b530d97E02913'

const WETH = addresses.weth9
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'

// 1. Pick a market. Morpho names a market by (oracle, irm, lltv) in `market.data`, so take it from
//    discovery rather than hand-assembling it.
const adapter = addresses.lendingAdapters.morphoBlue![0]
const { markets } = await discoverMorphoMarkets(mainnet.id, adapter, { collateralToken: WETH, debtToken: USDC })
const { market } = markets[0] // long WETH, short USDC

// 2. Size the swap from equity + target leverage. The price MUST come from a real quote
//    (debt-wei per one whole collateral token), not spot. maxDebtIn is the binding slippage cap,
//    and maxLtvAfter is the onchain LTV ceiling for the worst in-budget fill.
const equity = parseUnits('1', 18) // 1 WETH
const { collateralToBuy, maxDebtIn, maxLtvAfter } = sizeIncrease({
  equity,
  leverageX18: parseLeverageX18(2),
  priceDebtPerCollateralToken: parseUnits('3000', 6), // 3000 USDC/WETH quote
  collateralDecimals: 18,
  slippageBps: 50,
})

// 3. One-time Permit2 setup for the equity token, signed by the owner:
//    ERC20.approve(permit2) then Permit2.approve(token, router).
await walletClient.writeContract({
  account: owner,
  address: WETH,
  abi: erc20Abi,
  functionName: 'approve',
  args: [addresses.permit2, 2n ** 256n - 1n],
})
await walletClient.writeContract({
  account: owner,
  ...permit2ApproveCall({ permit2: addresses.permit2, token: WETH, spender: addresses.marginRouter, amount: equity }),
})

// 4. Build the call. buildIncreasePosition derives the Universal Router route from the same
//    params (buy exactly collateralToBuy, spend at most maxDebtIn, deliver to the owner's
//    MarginAccount), so the route and the position cannot disagree. For multi-hop or
//    cross-version routes, build them with the universal-router-sdk and use increasePositionCall.
const call = buildIncreasePosition({
  chainId: mainnet.id,
  owner,
  poolKey: toPoolKey({ currencyA: WETH, currencyB: USDC, fee: 500, tickSpacing: 10 }),
  params: {
    adapter,
    market,
    equity,
    collateralToBuy,
    maxDebtIn,
    maxLtvAfter,
    universalRouter,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 900),
  },
})

// 5. Simulate (surfaces decoded reverts), then send.
const { request } = await publicClient.simulateContract({ ...call, account: owner })
await walletClient.writeContract(request)
