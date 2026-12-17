import fs from 'node:fs'
import path from 'node:path'

import { type Subprocess } from 'bun'
import {
  http,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type TestClient,
  type WalletClient,
  createPublicClient,
  createTestClient,
  createWalletClient,
  zeroAddress,
} from 'viem'
import { mainnet } from 'viem/chains'

import {
  type MarginAddresses,
  type Market,
  type PoolKey,
  EMPTY_MARKET_DATA,
  SupportedChainId,
  encodeMorphoMarketData,
  getMarginAddresses,
  toPoolKey,
} from '../../../src'

import { liftAaveV3DebtBorrowCap, restoreAaveV3Collateral, seedMorphoLiquidity } from './helpers'

// The live Morpho Blue WETH/USDC 86% LLTV market `longMarket` targets (verified onchain against
// `Morpho.market(id)`; mirrors v4-periphery `test/fork/MorphoLendingAdapter.fork.t.sol`).
const MORPHO_WETH_USDC_86_ORACLE = '0xdC6fd5831277c693b1054e19E94047cB37c77615'
const MORPHO_WETH_USDC_86_IRM = '0x870aC11D48B15DB9a138Cf899d20F13F79Ba00BC'
const MORPHO_WETH_USDC_86_LLTV = 860_000_000_000_000_000n

/**
 * Demo environment: an anvil fork of Ethereum mainnet with a synthetic sender impersonated by
 * anvil. Every flow runs against the LIVE deployed margin stack (router, adapters, Morpho
 * Blue, Aave v3, Aave v4) and the real, liquid USDC/WETH 0.05% v4 pool — the same surfaces the
 * v4-periphery fork tests exercise.
 */

/**
 * The impersonated sender for every flow: the last 20 bytes of
 * keccak256("uniswap.margin-sdk.e2e.sender"), an address no one holds a key for, so it never has
 * mainnet state of its own. The flows derive margin accounts from fixed subIds and assume they are
 * fresh; a real wallet as the sender breaks that the moment its owner opens a live position.
 */
export const SENDER: Address = '0xB65447031885247D4ae9E175a4125370003A4026'

export const USDC: Address = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'

/** Canonical mainnet v4 Quoter (sdk-core `v4QuoterAddress`); used to derive real swap quotes. */
export const V4_QUOTER: Address = '0x52F0E24D1c21C8A0cB1e5a5dD6198556BD9E1203'

const DEFAULT_FORK_RPC =
  process.env.MARGIN_DEMO_RPC ?? process.env.FORK_URL ?? process.env.RPC_URL ?? 'https://ethereum-rpc.publicnode.com'

export interface Ctx {
  rpcUrl: string
  publicClient: PublicClient
  testClient: TestClient
  wallet: WalletClient
  sender: Address
  addresses: MarginAddresses
  weth: Address
  usdc: Address
  /**
   * The real mainnet v4 ETH/USDC 0.05% hookless pool, the deepest USDC/ETH v4 pool (a 1 WETH trade
   * moves it well under 0.3%, where the WETH/USDC 0.05% pool moves 2% at the tip in 2026-11). The
   * pool's native ETH side stands for the markets' WETH: the SDK's native-pool routes wrap and
   * unwrap through the Universal Router.
   */
  poolKey: PoolKey
  /** Long ETH: collateral WETH, debt USDC. */
  longMarket: Market
  /** Short ETH: collateral USDC, debt WETH. */
  shortMarket: Market
  /**
   * The Universal Router the position swaps route through (a per-call parameter of the margin
   * flows). By default the live official Universal Router 2.3.0;
   * see `resolveUniversalRouter` for the fallbacks. Placeholder (zero) until `withAnvil` resolves it.
   */
  universalRouter: Address
}

export function buildCtx(rpcUrl: string): Ctx {
  const addresses = getMarginAddresses(SupportedChainId.MAINNET)!
  const weth = addresses.weth9
  const transport = http(rpcUrl)
  return {
    rpcUrl,
    publicClient: createPublicClient({ chain: mainnet, transport }),
    testClient: createTestClient({ chain: mainnet, mode: 'anvil', transport }),
    wallet: createWalletClient({ chain: mainnet, transport, account: SENDER }),
    sender: SENDER,
    addresses,
    weth,
    usdc: USDC,
    poolKey: toPoolKey({ currencyA: zeroAddress, currencyB: USDC, fee: 500, tickSpacing: 10 }),
    longMarket: {
      collateral: weth,
      debt: USDC,
      data: encodeMorphoMarketData({
        oracle: MORPHO_WETH_USDC_86_ORACLE,
        irm: MORPHO_WETH_USDC_86_IRM,
        lltv: MORPHO_WETH_USDC_86_LLTV,
      }),
    },
    // Aave v3 default (empty data); demo 03 overrides this per-venue for Aave v4.
    shortMarket: { collateral: USDC, debt: weth, data: EMPTY_MARKET_DATA },
    universalRouter: zeroAddress,
  }
}

/**
 * The official Universal Router 2.3.0 (universal-router tag `2.3.0`, commit `2fc038e`), deployed
 * through CreateX CREATE3 at this address on every chain the suite is on (mainnet block 26629712).
 * It has `executeNested`, which the margin router calls.
 */
export const UNIVERSAL_ROUTER_2_3_0: Address = '0x00000000658BB5363E5Fba7cA0b86AF6557B50cB'

/**
 * Resolves the Universal Router the demo flows route through, in order:
 * `MARGIN_DEMO_UNIVERSAL_ROUTER` (an existing deployment on the fork, or `deploy` to force the
 * fallback below); the live official 2.3.0 deployment when the fork has its code; otherwise a
 * fresh UR deployed from the pinned v4-periphery build's artifact (the same artifact the
 * periphery's `MarginRouteHelpers` deploys via `vm.getCode`), bound to the canonical
 * PoolManager/Permit2/WETH9 with the v2/v3 parameters zero — the demos route only over v4 pools.
 */
async function resolveUniversalRouter(ctx: Ctx): Promise<Address> {
  const override = process.env.MARGIN_DEMO_UNIVERSAL_ROUTER
  if (override && override !== 'deploy') return override as Address
  if (!override) {
    const code = await ctx.publicClient.getCode({ address: UNIVERSAL_ROUTER_2_3_0 })
    if (code && code !== '0x') return UNIVERSAL_ROUTER_2_3_0
  }

  const peripheryPath = process.env.V4_PERIPHERY_PATH ?? `${process.env.HOME}/dev/v4-periphery`
  const artifactPath = path.join(peripheryPath, 'foundry-out/UniversalRouter.sol/UniversalRouter.json')
  if (!fs.existsSync(artifactPath)) {
    throw new Error(
      `Universal Router artifact not found at ${artifactPath} — run \`forge build\` in the v4-periphery checkout ` +
        '(V4_PERIPHERY_PATH), or set MARGIN_DEMO_UNIVERSAL_ROUTER to an existing deployment the margin router supports'
    )
  }
  const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8')) as { abi: Abi; bytecode: { object: Hex } }
  const hash = await ctx.wallet.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode.object,
    account: SENDER,
    chain: mainnet,
    args: [
      {
        permit2: ctx.addresses.permit2,
        weth9: ctx.weth,
        v2Factory: zeroAddress,
        v3Factory: zeroAddress,
        pairInitCodeHash: `0x${'0'.repeat(64)}`,
        poolInitCodeHash: `0x${'0'.repeat(64)}`,
        v4PoolManager: ctx.addresses.poolManager,
        permissionsAdapterFactory: zeroAddress,
        v3NFTPositionManager: zeroAddress,
        v4PositionManager: zeroAddress,
        spokePool: zeroAddress,
      },
    ],
  })
  const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success' || !receipt.contractAddress) {
    throw new Error('Universal Router deployment onto the fork failed')
  }
  return receipt.contractAddress
}

async function waitForRpc(rpcUrl: string, timeoutMs = 60_000): Promise<void> {
  const start = Date.now()
  for (;;) {
    try {
      const response = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
      })
      const body = (await response.json()) as { result?: string }
      if (body.result) return
    } catch {
      // anvil not up yet
    }
    if (Date.now() - start > timeoutMs) throw new Error(`anvil did not become ready on ${rpcUrl}`)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

async function latestBlockNumber(rpcUrl: string): Promise<bigint> {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
  })
  const body = (await response.json()) as { result: string }
  return BigInt(body.result)
}

export async function startAnvil(): Promise<{ rpcUrl: string; proc: Subprocess }> {
  const port = 8545 + Math.floor(Math.random() * 500)
  const rpcUrl = `http://127.0.0.1:${port}`
  // Pin the fork a safe depth below head: public load-balanced RPCs serve inconsistent state
  // near the tip, which makes anvil's lazily-fetched fork state flaky.
  const forkBlock = (await latestBlockNumber(DEFAULT_FORK_RPC)) - 32n
  const proc = Bun.spawn(
    [
      'anvil',
      '--fork-url',
      DEFAULT_FORK_RPC,
      '--fork-block-number',
      forkBlock.toString(),
      '--port',
      String(port),
      '--auto-impersonate',
      // The pinned v4-periphery Universal Router build (default 44444444-runs profile) has a
      // runtime above the EIP-170 limit; the periphery's own fork tests deploy the same artifact
      // under forge's relaxed test EVM, so relax anvil the same way for the demo deploy.
      '--disable-code-size-limit',
      '--silent',
    ],
    { stdout: 'ignore', stderr: 'inherit' }
  )
  process.on('exit', () => proc.kill())
  await waitForRpc(rpcUrl)
  return { rpcUrl, proc }
}

/** Idle USDC supplied into the long market on the fork, so every flow's leverage borrow fits. */
const MORPHO_SEED_USDC = 1_000_000n * 10n ** 6n

/**
 * Boots a fork, funds the sender with gas ETH, resolves the Universal Router (the live official
 * 2.3.0 deployment by default), applies the fork fixtures the flows need regardless of the live
 * venue state (idle liquidity in the long market, a nonzero LTV on the Aave v3 short collateral,
 * headroom under the Aave v3 short debt's borrow cap), runs `fn`, and tears the fork down.
 */
export async function withAnvil(fn: (ctx: Ctx) => Promise<void>): Promise<void> {
  const { rpcUrl, proc } = await startAnvil()
  try {
    const ctx = buildCtx(rpcUrl)
    await ctx.testClient.setBalance({ address: SENDER, value: 1_000n * 10n ** 18n })
    const universalRouter = await resolveUniversalRouter(ctx)
    await seedMorphoLiquidity(ctx, MORPHO_SEED_USDC)
    await restoreAaveV3Collateral(ctx)
    await liftAaveV3DebtBorrowCap(ctx)
    await fn({ ...ctx, universalRouter })
  } finally {
    proc.kill()
  }
}
