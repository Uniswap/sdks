/**
 * Runs every end-to-end flow sequentially against one anvil mainnet fork, impersonating a
 * synthetic sender (0xB65447031885247D4ae9E175a4125370003A4026). Each flow mirrors a
 * v4-periphery contract test and exercises the SDK end-to-end against the LIVE deployed stack.
 *
 *   bun test/e2e/run-all.ts            (or: bun run test:e2e)
 *   MARGIN_DEMO_RPC=<url> bun test/e2e/run-all.ts
 */
import { run as longLifecycle } from './01-long-lifecycle'
import { run as nativeEth } from './02-native-eth'
import { run as shortAave } from './03-short-aave'
import { run as hedge } from './04-hedge-subaccounts'
import { run as executePlans } from './05-execute-plans'
import { run as withdrawCollateral } from './06-withdraw-collateral'
import { run as sparkLend } from './07-long-sparklend'
import { withAnvil } from './lib/env'

await withAnvil(async (ctx) => {
  console.log(
    `forked mainnet · sender ${ctx.sender} · router ${ctx.addresses.marginRouter} · UR ${ctx.universalRouter}`
  )
  await longLifecycle(ctx)
  await nativeEth(ctx)
  await shortAave(ctx)
  await hedge(ctx)
  await executePlans(ctx)
  await withdrawCollateral(ctx)
  await sparkLend(ctx)
  console.log('\nall e2e flows passed ✓')
})
