---
"@uniswap/universal-router-sdk": patch
---

Encode `ALREADY_PAID` as the v2 `amountIn` of a mixed-route section whose input the previous section paid to the pair directly. `CONTRACT_BALANCE` made the router transfer 0, which reverts on tokens that reject zero-amount transfers.
