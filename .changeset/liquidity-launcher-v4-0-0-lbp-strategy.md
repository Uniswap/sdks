---
'@uniswap/liquidity-launcher-sdk': minor
---

Point `lbpStrategy` at the Liquidity Launcher **v4.0.0** LBPStrategy (contracts `b2c69f1`) on 10 of 11 supported chains: Mainnet `0x00EEF584…`, Unichain `0x00Ee04E4…`, Base `0x00EE27A5…`, Arbitrum One `0x00ee1992…`, Avalanche `0x00EE6fdA…`, XLayer `0x00EeaAF6…`, Robinhood `0x00ee0d8e…`, Arc `0x00EEd267…`, Ink `0x00EEC4aF…`, Sepolia `0x00EE3d75…`. Base Sepolia stays on v3.3.0 `0x73ad5238…` until v4.0.0 is deployed there.

v4.0.0 replaces inline recovery with a two-phase `requestRecovery` → `RECOVERY_DELAY` (1 day) → `recover` flow: `migrate` reverts on failure, `tryMigrate` and `MigrationFailed` are removed, and `FundsRecovered` gains `currencyAmount`. The SDK only reads `registeredPoolIds` and encodes `migrate`, both unchanged, so no ABI, type, or function-signature changes. `MigratorParameters.recipient` keeps its encoding but must now be able to call `requestRecovery` and `recover`: a recipient that only receives funds (splitter, vesting, or escrow contract) cannot recover a launch that fails to migrate. The `initializerFactory` (CCA factory `0x000000001F26…`) is unchanged.
