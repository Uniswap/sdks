---
'@uniswap/uniswapx-sdk': patch
---

Follow-ups to `CosignedV3DutchOrder.resolve()` matching `V3DutchOrderReactor` settlement.

- **`filler` is the reactor's `msg.sender`.** `V3OrderResolutionOptions.filler` (and `ExclusivityParams.filler`) are now documented as the address that calls the reactor, which for most fillers is the executor contract rather than the EOA that signs the transaction. The reactor grants exclusive filling rights by comparing `exclusiveFiller` against `msg.sender`, so passing the EOA for an order exclusive to its executor resolves with the exclusivity override applied when the reactor would not apply it. Documentation only; behaviour is unchanged.
- **Base fee delta overflow throws whenever `blockBaseFee` is supplied.** The reactor computes `blockBaseFee - startingBaseFee` (cast with `SafeCast.toInt256`) for every order, including ones with no gas adjustment. `resolve()` now does the same whenever `options.blockBaseFee` is passed, so a delta past int256 max throws instead of returning amounts for an order whose fill can only revert. Orders without gas adjustment still resolve without a `blockBaseFee`.
