# @uniswap/liquidity-launcher-sdk

## 2.3.2

### Patch Changes

- Updated dependencies
  - @uniswap/v4-sdk@2.5.0

## 2.3.1

### Patch Changes

- Updated dependencies [705f4a0]
  - @uniswap/sdk-core@7.22.1
  - @uniswap/v3-sdk@3.31.12
  - @uniswap/v4-sdk@2.4.8

## 2.3.0

### Minor Changes

- 906dc20: Point `lbpStrategy` at the Liquidity Launcher **v4.0.0** LBPStrategy (contracts `b2c69f1`) on 10 of 11 supported chains: Mainnet `0x00EEF584…`, Unichain `0x00Ee04E4…`, Base `0x00EE27A5…`, Arbitrum One `0x00ee1992…`, Avalanche `0x00EE6fdA…`, XLayer `0x00EeaAF6…`, Robinhood `0x00ee0d8e…`, Arc `0x00EEd267…`, Ink `0x00EEC4aF…`, Sepolia `0x00EE3d75…`. Base Sepolia stays on v3.3.0 `0x73ad5238…` until v4.0.0 is deployed there.

  v4.0.0 replaces inline recovery with a two-phase `requestRecovery` → `RECOVERY_DELAY` (1 day) → `recover` flow: `migrate` reverts on failure, `tryMigrate` and `MigrationFailed` are removed, and `FundsRecovered` gains `currencyAmount`. The SDK only reads `registeredPoolIds` and encodes `migrate`, both unchanged, so no ABI, type, or function-signature changes. `MigratorParameters.recipient` keeps its encoding but must now be able to call `requestRecovery` and `recover`: a recipient that only receives funds (splitter, vesting, or escrow contract) cannot recover a launch that fails to migrate. The `initializerFactory` (CCA factory `0x000000001F26…`) is unchanged.

## 2.2.0

### Minor Changes

- 3393e15: Add Ink (57073) to the supported launch chains: `SupportedChainId.INK`, its `LAUNCHER_ADDRESSES` entry (v3.3.0 LBPStrategy `0x0cB98d78be96D5119E49664a9F24fDA22f83E000`, the shared CCA factory, the uERC20 factory) and a 1s block time. Ink has no Instant Launch stack and no super-uERC20 factory.

## 2.1.3

### Patch Changes

- Updated dependencies [54d79dd]
  - @uniswap/sdk-core@7.22.0
  - @uniswap/v3-sdk@3.31.11
  - @uniswap/v4-sdk@2.4.7

## 2.1.2

### Patch Changes

- Updated dependencies [74c9d3d]
  - @uniswap/sdk-core@7.21.0
  - @uniswap/v3-sdk@3.31.10
  - @uniswap/v4-sdk@2.4.6

## 2.1.1

### Patch Changes

- Updated dependencies [baa5fad]
  - @uniswap/sdk-core@7.20.1
  - @uniswap/v3-sdk@3.31.9
  - @uniswap/v4-sdk@2.4.5

## 2.1.0

### Minor Changes

- c773d2a: Follow Base's Denim upgrade (2s → 200ms blocks) in time ↔ block conversions. Adds a per-chain block-time schedule (`BLOCK_TIME_SCHEDULE_BY_CHAIN`) with Base and Base Sepolia activation anchors, `timeToBlockOnChain`, `blocksBetweenTimestamps`, `blocksToSeconds`, and a `chainId` option on `deriveBlocks` that converts windows crossing the activation correctly. `deriveBlocks` throws if given both `chainId` and `blockTimeSeconds`, and the `chainId` conversions throw `INVALID_TIME` for a chain with no known block time instead of assuming 12s (`hasKnownBlockTime` checks this up front). `getBlockTimeSeconds` takes an optional timestamp (default: now) and returns the cadence in effect then. `isQuickLaunch`, `isPermanentTimelock` and `getQuickLaunchDurationBlocks` follow the schedule.

## 2.0.3

### Patch Changes

- Updated dependencies [0d47773]
  - @uniswap/sdk-core@7.20.0
  - @uniswap/v3-sdk@3.31.8
  - @uniswap/v4-sdk@2.4.4

## 2.0.2

### Patch Changes

- b5c4f36: Publish TypeScript sources and declaration maps so shipped sourcemaps resolve and go-to-definition opens the real source.
- Updated dependencies [b5c4f36]
  - @uniswap/sdk-core@7.19.6
  - @uniswap/v3-sdk@3.31.7
  - @uniswap/v4-sdk@2.4.3

## 2.0.1

### Patch Changes

- Updated dependencies
  - @uniswap/sdk-core@7.19.5
  - @uniswap/v3-sdk@3.31.6
  - @uniswap/v4-sdk@2.4.2

## 2.0.0

### Major Changes

- d9032a6: `isPermanentTimelock` now always judges permanence from the real time horizon past the auction end. The chain-agnostic raw-block form is removed, along with the `PERMANENT_UNLOCK_BLOCK_THRESHOLD` export it used.

  **Breaking:**

  - `PERMANENT_UNLOCK_BLOCK_THRESHOLD` is deleted.
  - `PermanentTimelockParams` no longer accepts `{unlockBlock}` alone — the block form requires `chainId` and `endBlock`. The timestamp form and the structural (`'burn'` / `'creatorFees'`) short-circuit are unchanged.

  **Why:** the threshold could not express "1000 years" on every chain — it was ~76,000 years at 12 s/block and only ~634 at 0.1 s — so which locks it caught depended on the chain it happened to be applied to. It also could not see a genuinely permanent lock on a slow chain at all: a 1000-year horizon is ~2.6e9 blocks at 12 s, three orders of magnitude under the 2e11 bound. The horizon is derivable wherever the auction is in hand, so the approximation had no remaining reason to exist: the only production caller (data-api's quick-launch classifier) already passed `chainId`/`endBlock`, and the serving path that motivated the raw form has both available at its call site.

  **One behavior change in the field.** A lock whose stored unlock block was converted at a block time the chain no longer runs at now re-derives to its true horizon. Chain 4663 has exactly one such row — auction `4663_0xC5EdF1…` (2026-07-08), horizon `PERMANENT_TIMELOCK_REQUEST_SECONDS / 12` = 262,800,000,000 blocks, i.e. the 100,000-year Permanent preset converted at 12 s/block a day before that chain's 0.1 s cadence was registered. At the real cadence it is 833 years, so it is now finite. That matches what the classifier already stored for it (`is_quick_launch = false`); previously the raw-block form made the serving path disagree with the classifier on the same lock. Verified against all 2,642 production `auction_liquidity_locks` rows: this is the only row where the two rules differ.

## 1.16.4

### Patch Changes

- Updated dependencies [afd80aa]
  - @uniswap/sdk-core@7.19.4
  - @uniswap/v3-sdk@3.31.5
  - @uniswap/v4-sdk@2.4.1

## 1.16.3

### Patch Changes

- Updated dependencies [358d9de]
- Updated dependencies [4a67d47]
  - @uniswap/sdk-core@7.19.3
  - @uniswap/v4-sdk@2.4.0
  - @uniswap/v3-sdk@3.31.4

## 1.16.2

### Patch Changes

- 73e80d6: Replace the Arc (5042) v3.3.0 Instant Launch pair with the **buyback-and-burn** deploy: fees-on `0x58E5099f…` + FeeSplitter `0xdaA7C2e8…` (40% native to the vault, 60% native + 100% token to the BuybackAndBurnRecipient `0x5cEe9852…`), fees-off `0x36F8c870…` + FeeSplitter `0xE8113a9a…` (100% to the BuybackAndBurnRecipient). `getInstantLaunchStrategy(5042, …)` now returns these; `getCreatorFeesPositionRecipient(5042)` / `getAutocompoundPositionRecipient(5042)` move to the new splitters, so a new Arc auction / crowd launch must set the new address as its `MigratorParameters.positionRecipient`. Pool shape (`25 / 122,050 / -160,100`) and the creator-fee split are unchanged.

  The 2026-09-14 compounding pair (`0x78429369…` / `0xA5FFB8B0…`) is **removed** from `INSTANT_LAUNCH_DEPLOYMENTS`, so `getInstantLaunchDeployment` no longer resolves those strategies. The 2026-09-01 generation stays, so `isCreatorFeesPositionRecipient` / `isAutocompoundPositionRecipient` still recognize the v3.2.0 splitters (`0xC2F1D915…` / `0xCDDC6103…`).

  **Intentionally unchanged**: the Arc LBPStrategy `0x542BCDA1…`, UniversalRouterStrategy `0x0A122717…`, LiquidityLauncher `0x0000FffF…`, TokenSplitter `0x8B7DCeb5…`, UERC20BeneficiaryVault `0x3892aB3D…`, and `INSTANT_LAUNCH_CONTRACTS[5042].compoundingClaimRecipient` `0xBE5A26C5…` (still the claim surface of the v3.2.0 splitters). New optional `buybackAndBurnRecipient` on `InstantLaunchChainContracts` / `InstantLaunchAddresses`, set to `0x5cEe9852…` on Arc only (additive; `undefined` elsewhere). The VestingClaimRecipient `0xf914C6b4…` and InitializerHook `0x0A2Bf52D…` are not tracked by this SDK. No ABI or function-signature changes.

## 1.16.1

### Patch Changes

- c5c8c3a: Redeploy the Arc (5042) **v3.3.0** Instant Launch strategy pair with the protocolFeeController fix (LP-1727): fees-on `0x78429369…` (was `0x0C7adf7A…`), fees-off `0xA5FFB8B0…` (was `0x3d4C91ca…`). The 2026-09-08 v3.3.0 pair never launched anything, so the `INSTANT_LAUNCH_DEPLOYMENTS` entries are **replaced in place** rather than a new generation appended — there are no indexed launches that reference the dropped strategies. Both 2026-09-08 strategies have zero on-chain logs from deployment to tip, so no launch, position or creator share references them. `getInstantLaunchStrategy(5042, …)` now returns the redeployed addresses; pool shape (`25 / 122,050 / -160,100`) and the creator-fee split are unchanged.

  **Intentionally unchanged**: Arc's FeeSplitters (`0xC2F1D915…` / `0xCDDC6103…`), UERC20BeneficiaryVault `0x3892aB3D…` and CompoundingClaimRecipient `0xBE5A26C5…` (the redeployed strategies pin the same periphery, so neither Arc position recipient moves); the 2026-09-01 Arc generation (`0xfe7Be4Eb…` / `0xff301aCB…`), which has live launches; `INSTANT_LAUNCH_CONTRACTS[5042]`; the Arc LBPStrategy `0x542BCDA1…`. No ABI, type, or function-signature changes.

## 1.16.0

### Minor Changes

- a6ea473: Quick launches move from a 4h to a 1h auction window.

  - `QUICK_LAUNCH_DURATION_SECONDS` is now `3_600` (was `14_400`). `QUICK_LAUNCH_PRESET.durationSeconds` and `getQuickLaunchDurationBlocks` follow, so create flows built on the preset produce 1h auctions (36,000 blocks on Robinhood at 0.1s/block, 300 blocks on a 12s chain).
  - New `QUICK_LAUNCH_LEGACY_DURATION_SECONDS = 14_400`: the window quick launches were created with before the 1h window.
  - `isQuickLaunch` `allowedDurationsSeconds` now defaults to `[QUICK_LAUNCH_DURATION_SECONDS, QUICK_LAUNCH_LEGACY_DURATION_SECONDS]` (1h and 4h, each ±10%), so a consumer that upgrades without passing options keeps recognising the 4h quick launches already on-chain while also recognising new 1h ones. Callers that need a stricter window (e.g. a backend applying a cutover date) pass their own list, such as `[QUICK_LAUNCH_DURATION_SECONDS]`.

  No other classifier checks change.

## 1.15.0

### Minor Changes

- 12d2839: Register the Liquidity Launcher **v3.3.0** deployment set. Addresses come from the v3.3.0 deployment README supplied by the contracts side (Eric Zhong, 2026-09-10), taken as verified. Every "current" pointer for a redeployed contract moves; every prior generation stays registered (the registry is append-only — indexed launches permanently reference the strategy and splitter that created them), so historical classification is unchanged.

  - **LBPStrategy rotates on all 10 supported chains** (contracts `1c59049`): Mainnet `0x2EEF0e2a…`, Unichain `0x48F55E7E…`, Base `0xf10124B0…`, Arbitrum One `0xc80f3f44…`, Avalanche `0x7575c948…`, XLayer `0xde758D7B…`, Robinhood `0xbf1aB81f…`, Arc `0x542BCDA1…`, Sepolia `0x95434E89…`, Base Sepolia `0x73ad5238…`. Existing auctions are unaffected — the strategy is resolved per auction downstream.
  - **A sixth `INSTANT_LAUNCH_DEPLOYMENTS` generation is appended for Robinhood (4663)**: fees-on `0x7c48DDe3…` + FeeSplitter `0x9411fa7F…`, fees-off `0xC9566675…` + FeeSplitter `0x882Ae5e2…`. Both splitters move again, so `getCreatorFeesPositionRecipient` / `getAutocompoundPositionRecipient` (and their derived maps) return the new splitters — a new auction / crowd launch must set the new address as its `MigratorParameters.positionRecipient`. `isCreatorFeesPositionRecipient` / `isAutocompoundPositionRecipient` still recognize every superseded splitter.
  - **A second `INSTANT_LAUNCH_DEPLOYMENTS` generation is appended for Arc (5042)**: fees-on `0x0C7adf7A…`, fees-off `0x3d4C91ca…`. Arc's periphery did **not** redeploy — both v3.3.0 strategies pin the same v3.2.0 FeeSplitters, UERC20BeneficiaryVault and CompoundingClaimRecipient as the 2026-09-01 generation — so neither Arc position recipient moves.
  - **`INSTANT_LAUNCH_CONTRACTS[4663]`**: `beneficiaryVault` → `0x26d2F7Ac…` (was `0xd35E9CA7…`), `compoundingClaimRecipient` → `0xf585b5D7…` (was `0xf9526Dd3…`) (periphery `7ea523c`).
  - Pool shape (`tickSpacing` / `initialTick` / `minLaunchTick`) is carried forward per chain from each chain's predecessor generation — Robinhood `25 / 198,050 / -160,100`, Arc `25 / 122,050 / -160,100`. The v3.3.0 README records no tick change.

  **Intentionally unchanged**: the `UniversalRouterStrategy` on both Robinhood (4663 `0x1242c943…`) and Arc (5042 `0x0A122717…`) — it was not redeployed for v3.3.0 and the existing deploy stays compatible (Eric Zhong, 2026-09-10); the core LiquidityLauncher (still v3.2.0 `0x0000FffF…`), the shared TokenSplitter and Robinhood's v3.2.0 TokenSplitter, the CCA factory, token factories, position managers, Arc's periphery, and the BuybackAndBurn / VestingClaim recipients. `initializerHook` is still **not** tracked by this SDK — the v3.3.0 README lists per-chain InitializerHooks, but adding the field is a `LauncherAddresses` interface change needing `@Uniswap/apps-lp` sign-off. Ink (57073) is **not** added: the README lists an Ink LBPStrategy, but Ink is not in this SDK's `SupportedChainId`. No ABI, type, or function-signature changes.

## 1.14.0

### Minor Changes

- cbc8229: `buildPositionDefinitions`: allow `CUSTOM_RANGE` liquidity percentages to sum to less than 100%.

  Under-allocation was rejected with `INVALID_PRICE_RANGE` ("Custom price range liquidity percentages must sum to 100%"), on the assumption that unallocated LP budget had no destination position. It does: `PositionPlanner.resolve` always appends an implicit full-range position carrying whatever the definitions leave unspent, and the planner only reverts when the weights _exceed_ `MPS`. A caller allocating 45% across concentrated ranges now gets two definitions summing to 45% of `MPS_TOTAL`, and the remaining 55% of the budget goes to that full-range position on migration.

  Over-allocation (`> 100%`) still throws, unchanged. No API surface change.

## 1.13.0

### Minor Changes

- 9a52777: Arc (5042): Instant Launch strategy redeploy, uERC20 factory and block time.

  - `INSTANT_LAUNCH_DEPLOYMENTS`: the Arc fees-on / fees-off `InstantLaunchStrategy` pair is now `0xfe7Be4EbBE6CcDfA57EE8c36fe9a767B033eB056` / `0xff301aCB22816D210d75D71F31Ac13C771093EF3` with `initialTick` `122050` (Arc's native currency is USDC, so the tick is USDC-denominated: ≈ $5k FDV on 1e9 supply). The previous pair (`0x26e78031…` / `0xe510927f…`, `initialTick` `198050`) is removed. `tickSpacing` 25, `minLaunchTick` -160100, FeeSplitters, vault and claim recipient are unchanged.
  - `LAUNCHER_ADDRESSES[5042].uerc20Factory` = `0xFf99D8f6C994607576eB652EDCf12E04a7EbfBf6`: `selectTokenFactory(5042)` now resolves `{ kind: 'uerc20' }`, and `getInstantLaunchAddresses(5042, …)` / `isInstantLaunchSupportedChain(5042)` resolve.
  - `BLOCK_TIME_SECONDS_BY_CHAIN[5042]` = `0.5` (measured on-chain; was the 12s default).
  - `getQuickLaunchFloorPricePerToken` / `getQuickLaunchGraduationPricePerToken`: the price parameter is now `nativeUsdPrice`, the USD price of the chain's native currency (ETH on Robinhood, USDC ≈ 1 on Arc); `ethUsdPrice` is deprecated in favour of `nativeUsdPrice` (positional, so existing callers are unaffected). Docs now say "native currency"; no math changes.

### Patch Changes

- Updated dependencies [9a52777]
  - @uniswap/sdk-core@7.19.2
  - @uniswap/v3-sdk@3.31.3
  - @uniswap/v4-sdk@2.3.3

## 1.12.0

### Minor Changes

- e71b445: Add Arc (5042) to the deployment registries: launcher stack (redeployed LiquidityLauncher, LBPStrategy, shared TokenSplitter, UniversalRouterStrategy, v4 PositionManager) and the Instant Launch generation (fees-on/fees-off strategy + FeeSplitter pairs, UERC20BeneficiaryVault, CompoundingClaimRecipient). Arc deploys no token factory, so new-token launches stay unsupported there (`selectTokenFactory`/`getInstantLaunchAddresses` return undefined); everything else resolves.

## 1.11.0

### Minor Changes

- 79c161c: Launcher pool tick spacing: give the derivation a single source of truth — `max(round(fee / 100), 1)`, one tick of spacing per bip of fee — scoped to the **new v4 pools this launcher opens**.

  - `resolveNewPoolTickSpacing(fee)` (new) — the named entry point. Previously the derivation consulted the v3 `TICK_SPACINGS` table for well-known tiers and fell back to `max(round(2 * fee / 100), 1)`; it now computes `max(round(fee / 100), 1)` directly and no longer consults the v3 table at all (v3's fee→spacing pairs are factory-enforced on-chain and describe v3 pools, not the pools this launcher opens). The `MAX_TICK_SPACING` guard and `INVALID_FEE` rejection are unchanged.
  - Resolved spacings that change: `500: 10 → 5`, `2500: 50 → 25`, `3000: 60 → 30`, `10000: 200 → 100`; every fee that previously fell through to the doubled fallback halves (e.g. `1234: 25 → 12`). `100 → 1` is unchanged (floor at 1).
  - Contract: the function decides the spacing a **new** pool is opened with. It must not be used to reconstruct, hash, or look up the key of a pool that already exists — those resolve from the pool's own stored, served, or on-chain key, or by racing the relevant `*_ALLOWED_POOL_TICK_SPACINGS` grandfather set.
  - `feeToTickSpacing` is now a deprecated alias of `resolveNewPoolTickSpacing`, so existing imports keep working.
  - `QUICK_LAUNCH_POOL_TICK_SPACING` is now derived from `resolveNewPoolTickSpacing(QUICK_LAUNCH_LP_FEE)` instead of being a hand-maintained literal. Its value is unchanged (25), and it remains exported.
  - Grandfather sets are unchanged: `QUICK_LAUNCH_ALLOWED_POOL_TICK_SPACINGS` stays `[25, 50]` (pools are permanent; pre-redeploy graduation pools on chain 4663 are reachable only through the `50` entry when no served pool key is available) and `INSTANT_LAUNCH_ALLOWED_POOL_TICK_SPACINGS` stays `[25, 60]`. Tests assert each set contains the spacing its mechanism's fee tier resolves to.

  The v3 `TICK_SPACINGS` table is not modified.

## 1.10.0

### Minor Changes

- 4cfb073: Instant Launch: state the post-redeploy pool shape. The 2026-08-05 chain-4663 full redeploy did not re-pin the 3e05da8 InstantLaunchStrategy unchanged — it recompiled it with a new pool shape, which the SDK still described as "unchanged across deploys". All values below were read back from the deployed strategies' getters (`TICK_SPACING()` / `initialTick()` / `MIN_LAUNCH_TICK()`) on both current strategies and all eight pre-redeploy strategies.

  - `INSTANT_LAUNCH_POOL_TICK_SPACING` → `25` (was 60). The current generation's compile-time `TICK_SPACING`; every pre-redeploy generation is 60. Confirmed against live `TokenLaunched` events: post-redeploy launches carry pool keys `(2500, 25, hookless)`.
  - `INSTANT_LAUNCH_ALLOWED_POOL_TICK_SPACINGS` (new) → `[25, 60]`. The append-only grandfather set (same shape as `QUICK_LAUNCH_ALLOWED_POOL_TICK_SPACINGS`): pools are permanent, so routing/discovery consumers deriving a token's candidate launch pools must race a `(INSTANT_LAUNCH_POOL_LP_FEE, spacing)` key for every entry — the token address alone cannot say which generation minted its pool.
  - `INSTANT_LAUNCH_INITIAL_TICK` → `198_050` (was 198,060) and `INSTANT_LAUNCH_MIN_LAUNCH_TICK` → `-160_100` (was -208,980): the current generation's launch-position bounds.
  - `InstantLaunchDeployment.tickSpacing` / `.minLaunchTick` (new registry fields, beside the existing `initialTick`): the authoritative per-generation pool shape — 25 / 198,050 / -160,100 on the 2026-08-05 pair, 60 / 198,060 / -208,980 on every earlier generation. Consumers that know a launch's minting strategy resolve the exact pool key from here.
  - `getInstantLaunchPoolKey` / `getInstantLaunchPoolId` now take an optional `tickSpacing` (default: the current generation) — pass the minting generation's spacing for pre-redeploy tokens. `getInstantLaunchPoolKeys` (new) returns one candidate key per grandfathered spacing, newest first, for consumers that must probe. `QuoteInstantLaunchBuyParams.tickSpacing` (new, optional) threads the same override through quoting.

  `INSTANT_LAUNCH_POOL_LP_FEE` is genuinely unchanged (2500 on all ten deployed strategies). The quick-launch graduation-pool counterpart of this change (50 → 25) shipped in 1.9.0.

### Patch Changes

- Updated dependencies [4600c8d]
  - @uniswap/sdk-core@7.19.1
  - @uniswap/v3-sdk@3.31.2
  - @uniswap/v4-sdk@2.3.2

## 1.9.0

### Minor Changes

- bc01784: Quick-launch preset: state the graduation pool's tick spacing, which the 2026-08-05 chain-4663 full redeploy changed on-chain from 50 to 25 without any SDK constant describing it.

  - `QUICK_LAUNCH_POOL_TICK_SPACING` (new) → `25`. The value the launch flow passes in `MigratorParameters.poolParameters` since the redeploy — deliberately NOT the generic `feeToTickSpacing` derivation, which yields 50 for the 2500 fee tier. Evidence: the post-redeploy `Initialize` census on chain 4663 shows every quick-launch graduation pool minted at spacing 25 (295 pools in the redeploy's first day, zero new pools at 50).
  - `QUICK_LAUNCH_ALLOWED_POOL_TICK_SPACINGS` (new) → `[25, 50]`. The append-only grandfather set (same shape as `QUICK_LAUNCH_ALLOWED_GRADUATION_FDV_USD`): pools are permanent, so routing/discovery consumers deriving a token's candidate launch pools must race a `(QUICK_LAUNCH_LP_FEE, spacing)` key for every entry — the token address alone cannot say which generation minted its pool. This is the constant rh-cca's `LAUNCH_POOL_TIERS`-style routing should consume instead of hand-maintained literals (Uniswap/universe#38608 shipped the interim literal).
  - `QUICK_LAUNCH_PRESET.lp.tickSpacing` (new field) → `QUICK_LAUNCH_POOL_TICK_SPACING`, beside the existing `lp.fee`.

  `feeToTickSpacing` itself is unchanged — it remains the generic v3-canonical/interface derivation used for validation; the preset now states the observed on-chain value where the launch flow no longer follows that formula. `isQuickLaunch` classification is unaffected (it never matched on the pool key).

## 1.8.0

### Minor Changes

- dd0ea30: Register the 2026-08-05 chain-4663 (Robinhood) **full stack redeploy** as the current Instant Launch generation. Every "current" pointer moves to the new deploy; every prior generation stays registered (the registry is append-only — indexed launches permanently reference the strategy and splitter that created them), so historical classification is unchanged.

  - `LIQUIDITY_LAUNCHER_ROBINHOOD` → `0x0000FffFBE8efE702c8703aE3477FF5dE3d319C0` (was the interim v3.1.1 `0x7A6C474b…`), used by both `LAUNCHER_ADDRESSES[4663].liquidityLauncher` and `INSTANT_LAUNCH_CONTRACTS[4663].liquidityLauncher`.
  - `LAUNCHER_ADDRESSES[4663].universalRouterStrategy` → `0x1242c9439d589cAE85E121B1f79f2aF51e91DCEE` (was `0x4962907c…`).
  - `LAUNCHER_ADDRESSES[4663].tokenSplitter` → `0x4F5E3FBb9745358A92Da5674305FAb8D2B8a73cE` — a new Robinhood-only constant; the other eight chains keep the shared `0x8B7DCeb5…` TokenSplitter.
  - A fifth `INSTANT_LAUNCH_DEPLOYMENTS` pair is **appended**: `0x23f8209572b4a1C2AD88A42749E830791Fb027f1` (fees-on) and `0xAD44D55E7f8337C3cE113fBb591486E85be104b2` (fees-off). `getInstantLaunchStrategy` now selects it; the four older generations (`c3f9506`, `8e40a35`, `3e05da8`, v3.1.1) still resolve through `getInstantLaunchDeployment`.
  - **Both FeeSplitters move** — the first generation where the fees-off side changes: fees-on → `0xeFF166AAf189323c58dc27eD1206EB2C37FaACDf`, fees-off → `0x222D6d4f1ce59b0d48D5505114eC8Addc90A4359`. `getCreatorFeesPositionRecipient` / `getAutocompoundPositionRecipient` (and their derived maps) return the new splitters, so a new auction / crowd launch must set the new address as its `MigratorParameters.positionRecipient`. `isCreatorFeesPositionRecipient` / `isAutocompoundPositionRecipient` still recognize every superseded splitter, so launches already parked there keep classifying.
  - `INSTANT_LAUNCH_CONTRACTS[4663].beneficiaryVault` → `0xd35E9CA72F64C7F93BE30fad67524323396B36D7` (was `0xa5889CaF…`); `compoundingClaimRecipient` → `0xf9526Dd3361fe0ba6b7a99533ed471D3E808E99a` (was `0x666DA634…`). `DISABLED_CREATOR_FEE_BENEFICIARY` (the placeholder the fees-off builder encodes) follows the CompoundingClaimRecipient to the new address.

  **Intentionally unchanged**: `LAUNCHER_ADDRESSES[4663].lbpStrategy` (`0x05d55239…`) and the CCA factory were not part of the redeploy (nor was the InitializerHook, which this SDK does not track). The shared all-chain `LIQUIDITY_LAUNCHER` stays `0x00004c4c…`; the eight non-Robinhood chains are byte-for-byte unchanged. No ABI, type, or function-signature changes.

## 1.7.0

### Minor Changes

- e728c75: Point the chain-4663 (Robinhood) Instant Launch stack at the verified liquidity-launcher **v3.1.1** deploy, replacing the v3.1.0 dev addresses that shipped in 1.6.0.

  The v3.1.0 set was never usable: those strategies were deployed with `Parameters.sol` still holding the previous launcher, so their `launcher` immutable pointed at the old address and any call from the v3.1.0 launcher reverted `OnlyLauncher()`. liquidity-launcher `5ef0262b` redeployed the strategies against the correct launcher; all of the addresses below were verified on-chain on 4663 (`launcher()` returns the new launcher on every strategy). Because the v3.1.0 set has no indexed launches, it is **removed** rather than appended to — the append-only rule protects deployments that real launches reference, and these have none.

  - `LIQUIDITY_LAUNCHER_ROBINHOOD` → `0x7A6C474b4DcD35b72203D2B569EAfE4C9b5C768e` (was `0xe050309b…`), used by both `LAUNCHER_ADDRESSES[4663].liquidityLauncher` and `INSTANT_LAUNCH_CONTRACTS[4663].liquidityLauncher`.
  - `LAUNCHER_ADDRESSES[4663].universalRouterStrategy` → `0x4962907c62eBC529E84de899d081A53Ca9Ed05dD` (was `0xB7fF4d94…`).
  - The current `INSTANT_LAUNCH_DEPLOYMENTS` pair → `0x3f556B542105D5EFBBefe7C766a4919C76B960Fb` (fees-on) and `0x36bdB859518C89F764337cd5C24762d2Aa650f3C` (fees-off), replacing the v3.1.0 pair. The three older generations (`c3f9506`, `8e40a35`, `3e05da8`) are untouched and still resolve through `getInstantLaunchDeployment`.
  - **The fees-on FeeSplitter moves** to `0x6CC1b74Fc1BE1ff373Fa07f3381856f38103e653` — v3.1.1 deploys a new one, unlike the three previous generations which all reused the `c3f9506` splitter. `getCreatorFeesPositionRecipient` / `CREATOR_FEES_POSITION_RECIPIENTS` therefore return the new splitter, so a new auction / crowd launch that opts into creator fees must set the new address as its `MigratorParameters.positionRecipient`. `isCreatorFeesPositionRecipient` still recognizes the `c3f9506` splitter, so launches already parked there keep classifying. The fees-off splitter (`0xDF50f4ea…`) is unchanged, so `getAutocompoundPositionRecipient` does not move.
  - **`INSTANT_LAUNCH_CONTRACTS[4663].beneficiaryVault` moves** to `0xa5889CaFCB1757218eA71730bee381Cc2a3F2CCC` (was `0x587D2fDD…`) — the vault the new fees-on splitter forwards the creator share to, and the one a new fees-on launch registers its beneficiary with. Creator-fee claims for beneficiaries registered by the three older generations still live on the old vault, which this registry no longer exposes.

  The shared all-chain `LIQUIDITY_LAUNCHER` stays `0x00004c4ccc709Ef590F7C81102C0689F0263D4e9`; the eight non-Robinhood chains are byte-for-byte unchanged. No ABI, type or function-signature changes — `LIQUIDITY_LAUNCHER_ABI` (including the `payable` entries and `distributeWithNative`) is exactly as published in 1.6.0.

## 1.6.0

### Minor Changes

- 604cf2f: Track the LiquidityLauncher redeploy and native launch path from liquidity-launcher #223 (`UniversalRouterStrategy`) and #227 (`remove sweepNative and the batch native invariant`).

  - **The launcher address is updated for Robinhood (4663) only — every other chain is unchanged.** #223/#227 change the launcher's bytecode, so the mined CREATE2 vanity salt no longer resolves to `0x00004c4ccc709Ef590F7C81102C0689F0263D4e9`; the new bytecode is deployed on 4663 as `0xe050309b2F42cD5f788aB6eE1a07467770C03BF7` (a dev deploy) and 4663 is the only chain it exists on today. `LIQUIDITY_LAUNCHER` therefore stays at `0x00004c4c…` (the address live on all nine chains) and the Robinhood entries in both `LAUNCHER_ADDRESSES` and `INSTANT_LAUNCH_CONTRACTS` move to the Robinhood-scoped `0xe050309b…`. The constructor is untouched, so the init code stays chain-independent: a final all-chain re-mined address follows, at which point the Robinhood-scoped constant collapses back into the shared one.
  - **Every `LIQUIDITY_LAUNCHER_ABI` function is now `payable`** (`createToken`, `distributeToken`, `depositToken`, `multicall`). `multicall` self-`delegatecall`s, so `msg.value` is inherited by every frame and a non-payable callee reverts on solc's `callvalue` check inside a value-carrying batch. Selectors are unchanged, but viem and ethers refuse to attach `value` to a `nonpayable` entry, so this is what makes a native-carrying launch expressible at all.
  - **Adds `distributeWithNative(address,bytes,bytes32,uint256)`** (`0x0ef847b6`) to the ABI — hands an explicit `nativeAmount` of the batch's `msg.value` to a strategy implementing `INativeStrategy`. The amount is a parameter rather than `msg.value` because `msg.value` is identical in every delegatecall frame, so reading it would let one payment fund two hand-offs. There is deliberately **no `sweepNative`**: #223 added it and #227 removed it, along with the `NativeNotSwept` multicall guard.
  - **⚠️ Exact-sum caller rule (#227) — read before building a value-carrying batch.** The `nativeAmount`s forwarded across a batch must add up **exactly** to `msg.value`. There is no refund path and no `sweepNative` on the deployed launcher, so any excess native is stranded in the launcher and claimable by anyone: overpaying by a single wei is a donation, not a refundable mistake. Consumers bumping to this version must implement exact-sum accounting when encoding a batch, and must never append a sweep leg — the function it would call does not exist.
  - **Appends the re-pinned chain-4663 InstantLaunchStrategy pair** (`0xF0C0a0f3a0c09023c8E4747DEED996FE8648e85e` fees-on, `0x3fe607E7236DDa841bC805dDe8821339f012dcE3` fees-off) to `INSTANT_LAUNCH_DEPLOYMENTS`, per the registry's append-only rule. The strategy logic is unchanged — neither PR modifies `InstantLaunchStrategy.sol`, and each runtime is byte-identical to its `3e05da8` counterpart except at the three sites embedding the `launcher` immutable. FeeSplitters, the beneficiary vault, the compounding claim recipient, the creator-fee splits and `initialTick` (198060) are all unchanged, so `CREATOR_FEES_POSITION_RECIPIENTS` and `AUTOCOMPOUND_POSITION_RECIPIENTS` do not move. `getInstantLaunchStrategy` now selects the new pair; `getInstantLaunchDeployment` still resolves every historical generation.
  - **Adds the optional `LauncherAddresses.universalRouterStrategy`**, set to `0xB7fF4d94C3fB06ec4D715cFa4DDdf3f18d16e945` on chain 4663 — the launcher-gated strategy that runs a caller-supplied Universal Router route so a launch and a creator buy fit in one `multicall`. Optional because it is only deployed on 4663 so far. No transaction builder consumes it yet.

- 36c5e58: Add a graduation-FDV gate to the quick-launch classifier. `isQuickLaunch` now accepts an optional `graduationFdvUsd` on `QuickLaunchMatchParams`: when the caller supplies a resolved, finite USD number it must match one of `QUICK_LAUNCH_ALLOWED_GRADUATION_FDV_USD` ([5_000, 10_000]) within `QUICK_LAUNCH_GRADUATION_FDV_TOLERANCE_RATIO` (0.1, mirroring the duration ratio; accepted bands [4500, 5500] and [9000, 11000]), or the auction is not a quick launch; `undefined`/`null`/non-finite (`NaN`/`Infinity`) leave the assertion off so nothing regresses before the backend populates it and a price-resolution miss never demotes a legit launch. Both the allowed set and the tolerance are overridable via `QuickLaunchMatchOptions` (`allowedGraduationFdvUsd`, `graduationFdvToleranceRatio`), mirroring `allowedDurationsSeconds`. The gate is USD-denominated (chain-agnostic) and layered on top of the existing structural checks — no structural check is weakened.

  This SDK-side gate is dormant until the backend supplies the value: it becomes live once `Uniswap/backend` populates and passes `graduationFdvUsd` (follow-up branch `claude/backend-graduation-fdv-gate`), which converts each auction's native `required_currency_raised` to USD at ingest.

## 1.5.0

### Minor Changes

- e5df258: Add the autocompound position recipient accessors for auction / crowd launches with creator fees off: `getAutocompoundPositionRecipient` / `AUTOCOMPOUND_POSITION_RECIPIENTS` resolve the fees-off FeeSplitter to use as a launch's position recipient, and `isAutocompoundPositionRecipient` recognizes it classifier-side (any generation) — symmetric with the creator-fees pair. Also corrects the docs for the 2026-08-03 product reversal: fees-off CCA/crowd launches now autocompound through the fees-off FeeSplitter (the earlier "auto-compounding was rejected for quick launch" decision is reversed; buyback-&-burn remains for launches created before the change), and the `isCreatorFeesPositionRecipient` DECISION note now explains the fees-off exclusion exists purely to avoid misclassifying such launches as carrying creator fees. No behavior changes to existing exports.

## 1.4.0

### Minor Changes

- 85f8b43: Append the two newer chain-4663 Instant Launch strategy generations (liquidity-launcher deploy commits 8e40a35 and 3e05da8) to the deployment registry, keeping the original c3f9506 pair as a historical entry per the registry's append-only rule. `getInstantLaunchStrategy` (and the transaction builder) now selects the 3e05da8 pair for new launches, while `getInstantLaunchDeployment` still resolves every generation for indexers. FeeSplitters, singletons, creator-fee splits, and `initialTick` are unchanged across generations.

## 1.3.0

### Minor Changes

- 275572c: Add creator-fees position recipient helper and fee-splitter custody mode for auction launches: `getCreatorFeesPositionRecipient` / `CREATOR_FEES_POSITION_RECIPIENTS` resolve the fees-enabled FeeSplitter to use as a launch's position recipient, `isCreatorFeesPositionRecipient` recognizes it classifier-side, and the quick-launch model gains a structurally permanent `creatorFees` lock mode that `isQuickLaunch` and `isPermanentTimelock` accept.

## 1.2.0

### Minor Changes

- c5ae2e8: Decouple the quick-launch graduation threshold from the floor price: `QUICK_LAUNCH_GRADUATION_FDV_USD` is now 10_000 (was 50_000) and `QUICK_LAUNCH_FLOOR_FDV_USD` is now 1_000 (was 5_000). Adds `QUICK_LAUNCH_SOLD_SUPPLY_SHARE` (0.5) and `QUICK_LAUNCH_GRADUATION_RAISE_USD` (graduation FDV x sold share = $5k — the USD raised at a given FDV is always FDV x sold share, never the FDV itself), plus derivation helpers for the liquidity service's CreateAuction request fields: `fdvUsdToPricePerToken(fdvUsd, totalSupplyWholeTokens, raiseCurrencyUsdPrice)` and the preset-bound `getQuickLaunchFloorPricePerToken(ethUsdPrice)` / `getQuickLaunchGraduationPricePerToken(ethUsdPrice)`, the latter feeding the CreateAuction `graduation_price_raise_per_token` param.

  Adoption note: pick up the lowered floor only together with (or after) sending `graduation_price_raise_per_token`. Against a liquidity service that derives the graduation threshold from the floor, the lower floor alone also lowers the graduation target (~$500 raised at a $1k floor, instead of the intended ~$5k).

## 1.1.0

### Minor Changes

- 24ac471: Make the SDK the single home for interacting with the Instant Launch contracts — ABI fragments, address registry, transaction building, and fee math — consumed by both backend and frontend. Adds the variant-keyed, append-only Instant Launch deployment registry (`INSTANT_LAUNCH_DEPLOYMENTS` / `INSTANT_LAUNCH_CONTRACTS`, with `getInstantLaunchStrategy(chainId, { creatorFeesEnabled })`, the `getInstantLaunchDeployment(strategyAddress)` reverse lookup for indexers, and `getInstantLaunchDeployments(chainId)`), carrying the canonical chain-4663 deployment: creator-fee on/off is a per-instance constructor immutable, so each variant is its own strategy + FeeSplitter pair sharing the UERC20BeneficiaryVault and CompoundingClaimRecipient singletons. `buildInstantLaunchTransaction` selects the strategy by `creatorFeesEnabled` and, on the fees-off path, internally encodes the mandatory-but-unused `DISABLED_CREATOR_FEE_BENEFICIARY` placeholder. Ships minimal event/function ABI fragments for InstantLaunchStrategy, FeeSplitter, the beneficiary vault, and the compounding claim recipient, plus dependency-light BigInt fee math over indexed events (`creatorFeesAccumulated`, `creatorFeesClaimable`, `feesCompounded`) driven by the per-splitter bps recorded in the registry. Also adds the launch-pool derivation and quoting helpers (`getInstantLaunchPoolKey` / `getInstantLaunchPoolId` / `quoteInstantLaunchBuy*`), `predictInstantLaunchTokenAddressCall`, and the preset constants (1e27 supply, LP fee 2500, tick spacing 60, initial tick 198060, min launch tick -208980). Everything is named InstantLaunch (contracts renamed in liquidity-launcher#214); the unreleased DirectLaunch API surface is superseded.

  Also refines the quick-launch classifier so the SDK owns the full predicate: `isQuickLaunch` now accepts `null` for its two `MigratorParameters` refinements with resolved-vs-unknown semantics — a `null` lock means _resolved: no lock_ and fails the match, while `null`/`undefined` for `reservedTokenAmountForLP` mean _unknown_ and leave the 50/50 split unasserted. Consolidates every definition of a "permanent" lock into the SDK: `PERMANENT_TIMELOCK_MIN_HORIZON_SECONDS` (1000 years — the canonical classification threshold), `PERMANENT_TIMELOCK_REQUEST_SECONDS` (~100k years — the horizon the create flow requests, formerly a local constant in the create flow), and `PERMANENT_UNLOCK_BLOCK_THRESHOLD` (2e11 — the chain-agnostic raw-block approximation formerly private to data-api's `lockedForever` serving path), with `isPermanentTimelock` as the one predicate accepting all three call-site forms: the chain-aware block form (`{chainId, endBlock, unlockBlock}`), the create-flow timestamp form (`{endTimeSeconds, unlockTimeSeconds}`), and the raw-block sentinel form (`{unlockBlock}`), legacy max-uint sentinel unlock blocks included. `QuickLaunchLockMode` gains `'burn'` as a first-class member — a burned LP position is _structurally_ permanent (such rows carry `unlock_block = 0`) and qualifies as a quick launch (strictly stronger than the preset), so `isPermanentTimelock({lockMode: 'burn', ...})` short-circuits to true, `isQuickLaunch` accepts a burn lock, and the backend can drop its local `'burn'` → `'buybackBurn'` fold and structural special-case.

## 1.0.1

### Patch Changes

- Updated dependencies [8dc2570]
- Updated dependencies [0b2b31c]
  - @uniswap/sdk-core@7.19.0
  - @uniswap/v3-sdk@3.31.1
  - @uniswap/v4-sdk@2.3.1

## 1.0.0

### Major Changes

- 564bcdc: `buildPositionDefinitions` now requires the raised `currency` and launched `token` addresses so it can apply v4 currency ordering. When `currency` sorts as `currency0` (`currency < token`, always the case for native-ETH launches), the pool price is the reciprocal of the CCA currency-per-token price, so custom asymmetric ranges are now mirrored onto the reciprocal price band (offsets negated and swapped) instead of landing on the mirror image of the intended band. Full-range positions use the `(MIN_TICK, MAX_TICK)` sentinel and are unaffected. This is a breaking signature change: callers must pass `currency` and `token`.

## 0.5.1

### Patch Changes

- 1c06f58: Update lock recipient creation bytecodes to the latest liquidity-launcher artifacts (commit e4660af). Picks up the new BlockNumberish that detects the ArbSys precompile at construction time instead of hardcoding the Arbitrum One chain id.

## 0.5.0

### Minor Changes

- 305a40d: Add the canonical quick-launch definition as the single source of truth for CCA "quick launches", replacing the two drifting client copies that existed before (a discovery-side heuristic and the create flow's preset).

  - `QUICK_LAUNCH_PRESET` — the frozen, defining CCA parameter set: CCA auction type, instant start, 4h duration (14400s, superseding the old 30m/1h/4h set), 1B fixed supply (1e27 @ 18dp), native (ETH) raise, ~$5k floor FDV, 50/50 supply split, V4 LP (0.25% fee tier, full-range + concentrated, permanent buyback-&-burn timelock), and the fixed convex emission curve.
  - `isQuickLaunch(params, options?)` — a pure, deterministic, address-free matcher that classifies a CCA auction's on-chain parameters against the preset. Usable client-side and server-side. Matches on native raise, 1B supply, and the 4h window (with the 50/50 reserve and permanent buyback-&-burn lock as optional refinements); duration is 4h-only by default, with an opt-in override for historical 30m/1h windows.
  - Field constants (`QUICK_LAUNCH_DURATION_SECONDS`, `QUICK_LAUNCH_TOTAL_SUPPLY_RAW`, `QUICK_LAUNCH_RESERVED_FOR_LP_RAW`, etc.) and `getQuickLaunchDurationBlocks(chainId)`.

  The LP fee tier (0.25% vs 0.3%) and the $50k graduation FDV are marked pending final sign-off in code comments. This classifier is a cosmetic / discovery descriptor only and, being reproducible by construction, must not gate suppression of security warnings.

## 0.4.0

### Minor Changes

- 018477b: Add CCA auction-instance interaction helpers: `buildSweepUnsoldTokensTx` / `buildMigrateTx` transaction builders (with `encodeSweepUnsoldTokens` / `encodeMigrate` and a minimal `CCA_ABI`, plus `migrate` on `LBP_STRATEGY_ABI`), auction state read descriptors (`isGraduatedCall`, `sweepUnsoldTokensBlockCall`, `sweepCurrencyBlockCall`, `currencyRaisedCall`, `remainingSupplyCall`, `tokensRecipientCall`, `auctionEndBlockCall`, `auctionClaimBlockCall`), and a pure `deriveAuctionOutcome` helper. Creators of a failed (non-graduated) auction can now construct the `sweepUnsoldTokens()` withdrawal transaction, and anyone can construct the success-path `LBPStrategy.migrate()` transaction.

## 0.3.2

### Patch Changes

- dc4161f: Point `ccaFactory` at the blocknumberish-v1.1.0 CCA factory (`0x000000001F26a0044BaA66024e7b6599c61963F8`) on every chain, not just Robinhood. The v3.1.0 LBPStrategy deployments shipped in #632 all create their auctions through this factory (verified on-chain via `LBPStrategy.initializerFactory()` on mainnet, base, unichain, arbitrum, avalanche, xlayer, sepolia, and base-sepolia), but `ccaFactory` was still reporting the legacy factory (`0x00cCa200BF124dBfA848937c553864f4B4CE0632`) for all non-Robinhood chains. Consumers resolving a chain's auction factory from the SDK (e.g. to pick the TickDataLens) now get the address auctions are actually created from. The legacy factory is retained in `AUCTION_FACTORY_DEPLOYMENTS` so historical auctions still resolve.

## 0.3.1

### Patch Changes

- 9f407e4: Update LBPStrategy addresses to the v3.1.0 deployments on all chains

## 0.3.0

### Minor Changes

- 6081b3e: Add a chain-independent auction-factory deployment registry: `AUCTION_FACTORY_DEPLOYMENTS` lists every factory ever deployed (v1 TWA, the early CCA test deploy, the CCA v2.0.0 deploy, and the 2026-07-09 blocknumberish-aware redeploy), each paired with the TickDataLens that reads its auctions. Also exports `getTickDataLensForFactory(factoryAddress)` (case-insensitive lookup, `undefined` for unknown factories), the derived `TICK_DATA_LENS_BY_FACTORY` map, and the `TICK_DATA_LENS_V1` / `TICK_DATA_LENS_V2` lens addresses. Downstream indexers can resolve a stored factory address through the registry instead of hardcoding their own factory-to-lens map, so a factory redeploy only requires bumping this package.

### Patch Changes

- e664d2d: Update Robinhood (chain 4663) contract addresses to the 2026-07-09 blocknumberish-aware redeploy: ccaFactory 0x000000001F26a0044BaA66024e7b6599c61963F8, lbpStrategy 0x843747f4c08E3393E55508F577296bA48E8Ca000. The previous contracts did not recognize chain 4663 in blocknumberish, so auction block ranges were derived against the wrong clock (silently compressing a ~14h auction window to ~7min).

## 0.2.1

### Patch Changes

- 208556d: Fix auction duration on Arbitrum-family chains. `BLOCK_TIME_SECONDS_BY_CHAIN` now sets the correct sub-second L2 (`arbBlockNumber`) cadence for Arbitrum One (0.25s) and Robinhood (0.1s); previously both fell back to the 12s default, which compressed an auction's real-time window by ~48x (Arbitrum) and ~120x (Robinhood) because the CCA advances on the L2 block clock, not `block.number`. Robinhood additionally requires the on-chain `blocknumberish` library to recognize its chain id (and a CCA/LBPStrategy redeploy) before the fix takes effect on-chain.

## 0.2.0

### Minor Changes

- 437605c: Add Avalanche (43114), XLayer (196), and Robinhood Chain (4663) to the supported launch chains, all carrying the canonical uERC20 factory. Robinhood is intentionally omitted from `BLOCK_TIME_SECONDS_BY_CHAIN` — like Arbitrum, its contract-visible `block.number` tracks Ethereum L1 (~12s).

## 0.1.0

### Minor Changes

- a021251: Add `@uniswap/liquidity-launcher-sdk`: a framework-agnostic toolkit for the Uniswap Liquidity Launcher (CCA + LBP) stack — per-chain addresses, ABIs, struct types, calldata encoders, deterministic-address prediction, auction-configuration math, on-chain read descriptors, fee-tier availability (`getFeeTierAvailability`), a pure transaction assembler (`buildLaunchTransactions`), and liquidity-lock recipients (`buildLockRecipient`: timelock / fees-forwarder / buyback-burn).
