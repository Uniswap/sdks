/**
 * Compile-only check that every SDK descriptor drops into viem unchanged: spread into
 * `simulateContract`/`readContract`, forwarded to `writeContract`, with the result types inferred
 * from the ABI. Nothing here runs; `bun run typecheck` (tsconfig.test.json) fails if a descriptor's
 * `functionName` or `args` widen to a type viem cannot accept.
 */
import {
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from 'viem'

import {
  type AccountBorrowParams,
  type AccountMarketAmountParams,
  type AccountSweepParams,
  type AccountWithdrawCollateralParams,
  type AddCollateralParams,
  type DecreaseParams,
  type IncreaseParams,
  type Market,
  type PoolKey,
  accountBorrowCall,
  accountManagerCall,
  accountOfCall,
  accountOwnerCall,
  accountRepayCall,
  accountSupplyCollateralCall,
  accountSweepCall,
  accountWithdrawCollateralCall,
  addCollateralCall,
  buildDecreasePosition,
  buildIncreasePosition,
  closePositionCall,
  currentLtvCall,
  decreasePositionCall,
  describePositionCall,
  executeCall,
  increasePositionCall,
  isSupportedMarketCall,
  maxLtvCall,
  permit2ApproveCall,
  positionOfCall,
} from '../../src/index.js'

declare const publicClient: PublicClient
declare const walletClient: WalletClient<Transport, Chain, Account>
declare const account: Account
declare const router: Address
declare const marginAccount: Address
declare const adapter: Address
declare const owner: Address
declare const market: Market
declare const unlockData: Hex
declare const increase: IncreaseParams
declare const decrease: DecreaseParams
declare const addCollateral: AddCollateralParams
declare const withdraw: AccountWithdrawCollateralParams
declare const marketAmount: AccountMarketAmountParams
declare const borrow: AccountBorrowParams
declare const sweep: AccountSweepParams
declare const poolKey: PoolKey
declare const universalRouter: Address

/** Simulates, then writes the simulated request, as an app would. */
async function simulateThenWrite(): Promise<void> {
  const increaseSim = await publicClient.simulateContract({
    ...increasePositionCall({ marginRouter: router, params: increase, nativeEquity: 1n }),
    account,
  })
  await walletClient.writeContract(increaseSim.request)
  const decreaseSim = await publicClient.simulateContract({
    ...decreasePositionCall({ marginRouter: router, params: decrease }),
    account,
  })
  await walletClient.writeContract(decreaseSim.request)
  const closeSim = await publicClient.simulateContract({
    ...closePositionCall({ marginRouter: router, params: decrease }),
    account,
  })
  await walletClient.writeContract(closeSim.request)
  const addSim = await publicClient.simulateContract({
    ...addCollateralCall({ marginRouter: router, params: addCollateral, nativeAmount: 1n }),
    account,
  })
  await walletClient.writeContract(addSim.request)
  const executeSim = await publicClient.simulateContract({
    ...executeCall({ marginRouter: router, unlockData, deadline: 1n, value: 1n }),
    account,
  })
  await walletClient.writeContract(executeSim.request)

  const withdrawSim = await publicClient.simulateContract({
    ...accountWithdrawCollateralCall({ account: marginAccount, params: withdraw }),
    account,
  })
  await walletClient.writeContract(withdrawSim.request)
  const supplySim = await publicClient.simulateContract({
    ...accountSupplyCollateralCall({ account: marginAccount, params: marketAmount }),
    account,
  })
  await walletClient.writeContract(supplySim.request)
  const repaySim = await publicClient.simulateContract({
    ...accountRepayCall({ account: marginAccount, params: marketAmount }),
    account,
  })
  await walletClient.writeContract(repaySim.request)
  const borrowSim = await publicClient.simulateContract({
    ...accountBorrowCall({ account: marginAccount, params: borrow }),
    account,
  })
  await walletClient.writeContract(borrowSim.request)
  const sweepSim = await publicClient.simulateContract({
    ...accountSweepCall({ account: marginAccount, params: sweep }),
    account,
  })
  await walletClient.writeContract(sweepSim.request)
}

/** The one-call builders return the same typed descriptors. */
async function builders(): Promise<void> {
  const increaseSim = await publicClient.simulateContract({
    ...buildIncreasePosition({ chainId: 1, owner, poolKey, params: increase }),
    account,
  })
  await walletClient.writeContract(increaseSim.request)
  const decreaseSim = await publicClient.simulateContract({
    ...buildDecreasePosition({ chainId: 1, owner, poolKey, params: { ...decrease, universalRouter } }),
    account,
  })
  await walletClient.writeContract(decreaseSim.request)
}

/** Writes a descriptor directly, without simulating first. */
async function writeDirectly(): Promise<void> {
  await walletClient.writeContract(increasePositionCall({ marginRouter: router, params: increase }))
  await walletClient.writeContract(decreasePositionCall({ marginRouter: router, params: decrease }))
  await walletClient.writeContract(addCollateralCall({ marginRouter: router, params: addCollateral }))
  await walletClient.writeContract(executeCall({ marginRouter: router, unlockData, deadline: 1n, value: 0n }))
  await walletClient.writeContract(accountBorrowCall({ account: marginAccount, params: borrow }))
  await walletClient.writeContract(permit2ApproveCall({ permit2: router, token: router, spender: router, amount: 1n }))
}

async function reads(): Promise<void> {
  const accountAddress: Address = await publicClient.readContract(accountOfCall({ marginRouter: router, owner }))
  const supported: boolean = await publicClient.readContract(isSupportedMarketCall({ adapter, market }))
  const [collateral, debt] = await publicClient.readContract(
    positionOfCall({ adapter, account: accountAddress, market })
  )
  const maxLtv: bigint = await publicClient.readContract(maxLtvCall({ adapter, market }))
  const currentLtv: bigint = await publicClient.readContract(
    currentLtvCall({ adapter, account: accountAddress, market })
  )
  const described = await publicClient.readContract(describePositionCall({ adapter, account: accountAddress, market }))
  const accountOwner: Address = await publicClient.readContract(accountOwnerCall(accountAddress))
  const manager: Address = await publicClient.readContract(accountManagerCall(accountAddress))
  const bigints: bigint[] = [collateral, debt, maxLtv, currentLtv]
  void [supported, described, accountOwner, manager, bigints]
}

/** The descriptors stay precise: a nonpayable call cannot carry value, and args are checked. */
function negatives(): void {
  const borrowCall = accountBorrowCall({ account: marginAccount, params: borrow })
  // @ts-expect-error borrow is nonpayable, so value must stay undefined
  const withValue: typeof borrowCall = { ...borrowCall, value: 1n }
  // @ts-expect-error the account ABI has no increasePosition
  const wrongName: typeof borrowCall = { ...borrowCall, functionName: 'increasePosition' }
  // @ts-expect-error a plan's native value is part of the finalized plan, so it cannot be left out
  executeCall({ marginRouter: router, unlockData, deadline: 1n })
  const wrongArgs: ReturnType<typeof executeCall> = {
    ...executeCall({ marginRouter: router, unlockData, deadline: 1n, value: 0n }),
    // @ts-expect-error execute takes (bytes, uint256)
    args: [unlockData],
  }
  void [withValue, wrongName, wrongArgs]
}

export const checks = [simulateThenWrite, builders, writeDirectly, reads, negatives]
