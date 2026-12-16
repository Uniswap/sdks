# @uniswap/uniswapx-sdk

## 4.0.2

### Patch Changes

- Updated dependencies [705f4a0]
  - @uniswap/sdk-core@7.22.1

## 4.0.1

### Patch Changes

- b9ba8a2: Follow-ups to `CosignedV3DutchOrder.resolve()` matching `V3DutchOrderReactor` settlement.

  - **`filler` is the reactor's `msg.sender`.** `V3OrderResolutionOptions.filler` (and `ExclusivityParams.filler`) are now documented as the address that calls the reactor, which for most fillers is the executor contract rather than the EOA that signs the transaction. The reactor grants exclusive filling rights by comparing `exclusiveFiller` against `msg.sender`, so passing the EOA for an order exclusive to its executor resolves with the exclusivity override applied when the reactor would not apply it. Documentation only; behaviour is unchanged.
  - **Base fee delta overflow throws whenever `blockBaseFee` is supplied.** The reactor computes `blockBaseFee - startingBaseFee` (cast with `SafeCast.toInt256`) for every order, including ones with no gas adjustment. `resolve()` now does the same whenever `options.blockBaseFee` is passed, so a delta past int256 max throws instead of returning amounts for an order whose fill can only revert. Orders without gas adjustment still resolve without a `blockBaseFee`.

## 4.0.0

### Major Changes

- b3e0510: Make `CosignedV3DutchOrder.resolve()` match `V3DutchOrderReactor` settlement.

  Marked `major`: three of the four behavioral changes below make `resolve()` throw where it previously returned, which is breaking under strict semver even though the public export surface is unchanged. It is safe to release today, though — the parameterization API never cosigns a strictly exclusive V3 order (the RFQ path sets `exclusivityOverrideBps` to a nonzero value and the open-order path sets `exclusiveFiller` to the zero address, which `hasFillingRights` short-circuits), so nothing published can reach the `NoExclusiveOverride` throw.

  The local V3 resolver decayed the raw curve and ignored the rest of the signed order, so it could report amounts that differ from — and in the worst case invert — the ones the reactor settles with. A filler pricing an order with `resolve()` and then calling `execute()` would pay the reactor's amounts, not the ones it was shown.

  Five divergences are fixed:

  - **Bounds.** `NonlinearDutchDecayLib` bounds the decayed input to `[0, maxAmount]` and each decayed output to `[minAmount, uint256.max]`; the SDK applied neither. A curve crossing those bounds resolved locally to the unclamped value. With `input {start: 1, max: 1, curve: -999_999}` and `output {start: 1_000_000, min: 1_000_000, curve: +999_999}` the SDK reported an input of 1,000,000 and an output of 1 where the reactor settles an input of 1 and an output of 1,000,000. Bounds now also apply on the no-decay path, matching `decay()`'s early return.
  - **Base fee adjustment.** `_updateWithGasAdjustment` shifts the base amounts by `blockBaseFee - startingBaseFee` scaled by `adjustmentPerGweiBaseFee` before decaying; the SDK dropped `startingBaseFee` and both `adjustmentPerGweiBaseFee` fields entirely. This moves amounts even for an empty curve. `V3OrderResolutionOptions` gains an optional `blockBaseFee`; it is required only for orders with a nonzero `adjustmentPerGweiBaseFee`, and `resolve()` now throws instead of silently returning an unadjusted amount when it is missing.
  - **Rounding.** The reactor interpolates the _relative_ curve amounts with separate input and output functions that round in opposite directions, both in favor of the swapper. The SDK interpolated absolute amounts with one shared round-down, which inverts the rounding branch and was off by one against the reactor for inputs on a decaying curve and outputs on an increasing curve — in both cases in the filler's favor as reported, against it on settlement.

  - **Exclusivity override.** `ExclusivityLib` scales every output up by `exclusivityOverrideBps` for a filler without exclusive rights, and rejects the fill entirely when the override is 0 (strict exclusivity). `resolve()` applied neither, so it under-reported what a non-exclusive filler pays. Rights now follow the reactor: no exclusive filler, or `currentBlock > decayStartBlock`, or `options.filler` matching the exclusive filler (compared case-insensitively). **This is the breaking part of the release** — a caller that omits `options.filler` is treated as an arbitrary filler, which is the conservative reading since no caller can claim another filler's rights. For a strictly exclusive order that means `resolve()` now throws where it previously returned amounts the reactor would never settle. Only outputs are scaled; the input is not.
  - **Cosigner amount validation.** The reactor reverts when a cosigner override worsens the order for the swapper — an `inputOverride` above the signed `startAmount`, an `outputOverride` below it, or an `outputOverrides` array that does not cover every output. `resolve()` accepted all three and reported amounts for an order that cannot be filled (the length mismatch surfaced as a `TypeError`). It now throws `InvalidCosignerInput` / `InvalidCosignerOutput`, matching the reactor.

  `decay()` also caps `blockDelta` at `uint16` max, as the reactor does.

  `MathExt.sol` is ported to `utils/mathExt.ts` (`bound`, `boundedSub`, `boundedAdd`, `mulDivDown`, `mulDivUp`) and `ExclusivityLib.sol` to `utils/exclusivity.ts` (`hasFillingRights`, `applyExclusivityOverride`). The exclusivity helper is deliberately generic over the output shape and over position (timestamp or block), so V1 and V2 — which have the same omission — can adopt it without an import cycle. The internal `getBlockDecayedAmount` is replaced by `decayInput`/`decayOutput`, which take the signed input/output so the bounds cannot be dropped at the call site; none of these are exported from the package root.

  `resolve()` still does not check the deadline or verify the cosignature, which `_validateOrder` does before resolving. Those are order-validity concerns rather than amount resolution: the deadline is a timestamp and `resolve()` takes a block, and cosignature recovery is already exposed as `recoverCosigner()`. The method's own documentation now says so explicitly, so it no longer implies it rejects everything the reactor would.

  Equivalence is now pinned by a differential integration test rather than by hand-written expectations. `integration/test/V3DutchOrderDifferential.spec.ts` asserts `resolve()` equals the on-chain `OrderQuoter` across curve shapes (empty, single-point, increasing, multi-point, a full 16 points), block positions, cosigner overrides, base fee adjustments, exclusivity, and clamp-crossing bounds, plus one case compared against the balance deltas of a real `execute()`. The quoter runs the real reactor and returns the resolved order through the callback revert, so it is an independent oracle. Each of the four divergences above was re-introduced individually to confirm the suite catches it.

  Two pre-existing bugs in the packed `relativeBlocks` representation are fixed alongside, since the differential test needs multi-point curves to round-trip. `encodeRelativeBlocks` or'd each value in at `i * 16` with no range check, so a value above `uint16` silently overwrote the neighbouring slot; it now rejects out-of-range values. `decodeRelativeBlocks` called `.toNumber()` on the whole packed value before masking, which threw `NUMERIC_FAULT` past roughly four curve points, making most multi-point curves unparseable; it now masks before converting. Neither could mislead a filler through the order feed — the decoder's mask matches `Uint16ArrayLibrary.getElement`, so bytes arriving as `encodedOrder` resolve identically on both sides.

  `mulDivDown`, `mulDivUp` and the base fee delta now reproduce the overflow behaviour of the Solidity they mirror — solmate reverts once `x * y` exceeds `uint256`, and `SafeCast.toInt256` reverts past `int256` max — rather than silently continuing at arbitrary precision. No wrong settlement was possible either way, since the reactor reverts atomically; the gain is that a filler sees an error instead of pricing an order whose fill can only revert.

## 3.2.0

### Minor Changes

- 50c76c0: UniswapX quoters: map Permit2's `InvalidContractSignature()` (`0xb0669cbc`, an ERC-1271 signer rejected the signature) and `InvalidSignatureLength()` (`0x4be6321b`) reverts to `OrderValidation.InvalidSignature` instead of `UnknownError`. `UniswapXOrderQuote` gains an optional `validationErrorData` field carrying the raw revert data whenever the quote call reverted, matching `V4OrderQuote`. `validate()` / `validateBatch()` are unchanged.

## 3.1.9

### Patch Changes

- Updated dependencies [54d79dd]
  - @uniswap/sdk-core@7.22.0

## 3.1.8

### Patch Changes

- Updated dependencies [74c9d3d]
  - @uniswap/sdk-core@7.21.0

## 3.1.7

### Patch Changes

- Updated dependencies [baa5fad]
  - @uniswap/sdk-core@7.20.1

## 3.1.6

### Patch Changes

- Updated dependencies [0d47773]
  - @uniswap/sdk-core@7.20.0

## 3.1.5

### Patch Changes

- b5c4f36: Publish TypeScript sources and declaration maps so shipped sourcemaps resolve and go-to-definition opens the real source.
- Updated dependencies [b5c4f36]
  - @uniswap/sdk-core@7.19.6
  - @uniswap/permit2-sdk@1.4.1

## 3.1.4

### Patch Changes

- Updated dependencies
  - @uniswap/sdk-core@7.19.5

## 3.1.3

### Patch Changes

- Updated dependencies [afd80aa]
  - @uniswap/sdk-core@7.19.4

## 3.1.2

### Patch Changes

- Updated dependencies [358d9de]
  - @uniswap/sdk-core@7.19.3

## 3.1.1

### Patch Changes

- Updated dependencies [9a52777]
  - @uniswap/sdk-core@7.19.2

## 3.1.0

### Minor Changes

- dd518c4: Rename `multicallSameContractManyFunctions` to `multicallSameContractManyCalls`. The old name is still exported as a deprecated alias, so no existing import breaks.

  The helper resolves `functionName` to a single fragment once, then encodes one call per entry in `functionParams` — it varies the arguments of one function, not the function itself. `functionName` living in the shared `MulticallParams` base type already makes "many functions" impossible: its sibling `multicallSameFunctionManyContracts` extends the same base and varies the address instead, and that one is named accurately.

  No capability was missing. `multicall` is exported and takes arbitrary `{target, callData}` pairs, so heterogeneous functions and contracts were always reachable through it; these two helpers are narrow conveniences over it, one of them mislabeled.

### Patch Changes

- 241fb9a: Add Ink (chainId 57073) DutchV3 support. The reactor and OrderQuoter are deployed and source-verified on Ink; these are the mapping entries that let the SDK resolve them.

  - `REACTOR_ADDRESS_MAPPING[57073][Dutch_V3]` → `0x000000007A1C8e570011EeDF86A2A35593013cBA`. This is the same address as Robinhood (4663), as chains 130/196/1868 already share `0x000000005aF6…`; `REVERSE_REACTOR_MAPPING` collapses shared addresses to one key, which is correct since both are `Dutch_V3`.
  - `UNISWAPX_ORDER_QUOTER_MAPPING[57073]` → canonical `0x00000000a3db63Df9078cBF3dF88B4CAdD5a7F58`. Required: `constructSameAddressMap` only seeds the five `NETWORKS_WITH_SAME_ADDRESS` chains, so without an explicit entry the lookup is `undefined` and `UniswapXOrderQuoter`'s constructor throws `MissingConfiguration("quoter", "57073")`.
  - `PERMIT2_MAPPING[57073]` → canonical Permit2, verified on-chain (9,152 bytes, non-zero `DOMAIN_SEPARATOR()`).
  - `EXCLUSIVE_FILLER_VALIDATION_MAPPING[57073]` → zero address, matching every other V3-only chain. Required, and the quieter of the two: without an entry the lookup is `undefined`, and `encodeExclusiveFillerData` assigns it into `ValidationInfo.additionalValidationContract` unguarded, so `undefined` propagates into order construction instead of throwing. Exclusivity itself is reactor-enforced via `ExclusivityLib`; the zero address makes the hook correctly inert.

  No entry is added for `Priority`, `Dutch_V2`, `Hybrid`, or the `UNISWAPX_V4_*` mappings — no such reactors are deployed on Ink, and the absence is what makes x-service's `OffChainUniswapXOrderValidator.validateReactorAddress` reject those order types for the chain.

  Ink needs no chain-specific order-construction handling: it is a standard OP-stack L2 with 1s blocks, a real dynamic EIP-1559 basefee, and native ETH, so `adjustmentPerGweiBaseFee` keeps its normal non-zero treatment and the native sentinel is usable. `@uniswap/sdk-core` already has full Ink coverage (`ChainId.INK`, `INK_ADDRESSES`, `WETH9[57073]`, 1s block time).

- 1797f3b: UniswapX quoters: return batch results in the caller's order. `quoteBatch` / `validateBatch` (and the Relay and V4 equivalents) misattributed results for batches that mixed orders with and without block overrides — the caller got another order's quote and validation.

  `getMulticallResults` dispatches each order carrying `blockOverrides` on its own `eth_call`, because a block override applies to a whole call and those orders cannot share one. It then concatenated the responses override-orders-first and returned them, discarding the caller's ordering. Since results carry no order identity, `results[i]` is the only binding to `orders[i]`, so the mismatch was silent.

  Results are now scattered back into their input positions. This also corrects two places that cross-referenced the permuted results against the un-permuted input array — the exclusive-filler branch of `getValidations` and `checkTerminalStates` — which could blend one order's revert data with another order's deadline, nonce, or block override into a single verdict.

  The reordering triggered whenever an order without block overrides preceded one with them: `[dutch, priority]` came back swapped, `[dutch, dutch, priority]` rotated all three. Homogeneous batches, single-order calls, and batches listing every override order first were already correct, so `quote()` and `validate()` were never affected. In practice this needed a batch mixing Dutch with Priority or Hybrid orders.

  Also skips a wasted `eth_call` that `UniswapXOrderQuoter` and `RelayOrderQuoter` fired when every order in a batch carried an override, and consolidates three copies of the batching logic into one `multicallOrdersPreservingOrder` helper.

- Updated dependencies [4600c8d]
  - @uniswap/sdk-core@7.19.1

## 3.0.11

### Patch Changes

- Updated dependencies [8dc2570]
- Updated dependencies [0b2b31c]
  - @uniswap/sdk-core@7.19.0

## 3.0.10

### Patch Changes

- 8ccefd4: Add Robinhood (4663) and Arc (5042) Dutch_V3 reactors to REACTOR_ADDRESS_MAPPING, their canonical OrderQuoter entries in UNISWAPX_ORDER_QUOTER_MAPPING, and zero-address EXCLUSIVE_FILLER_VALIDATION_MAPPING entries (exclusivity is reactor-enforced).

## 3.0.9

### Patch Changes

- Updated dependencies [4263dcf]
  - @uniswap/sdk-core@7.18.0

## 3.0.8

### Patch Changes

- a9877ce: Add all remaining supported chains to PERMIT2_MAPPING: Rootstock (30), Gnosis (100), Moonbeam (1284), MegaETH (4326), Robinhood (4663), Arc (5042), Monad Testnet (10143), Linea (59144), Base Sepolia (84532), Arbitrum Sepolia (421614), Optimism Sepolia (11155420), and Zora Sepolia (999999999) at the canonical Permit2 address, plus zkSync Era (324) at its non-canonical address (different create2 derivation).

## 3.0.7

### Patch Changes

- Updated dependencies [ca82bac]
  - @uniswap/sdk-core@7.17.0

## 3.0.6

### Patch Changes

- Updated dependencies
  - @uniswap/sdk-core@7.16.1

## 3.0.5

### Patch Changes

- Updated dependencies
  - @uniswap/sdk-core@7.16.0

## 3.0.4

### Patch Changes

- Updated dependencies [0e30be1]
  - @uniswap/sdk-core@7.15.0

## 3.0.2

### Patch Changes

- Updated dependencies [58a58d0]
  - @uniswap/sdk-core@7.13.0

## 3.0.1

### Patch Changes

- Updated dependencies [1779ed4]
  - @uniswap/sdk-core@7.12.2
