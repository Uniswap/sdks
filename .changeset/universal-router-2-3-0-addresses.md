---
'@uniswap/universal-router-sdk': minor
'@uniswap/v4-sdk': minor
---

Add Universal Router 2.3.0 as `UniversalRouterVersion.V2_3_0` (and `URVersion.V2_3_0` in v4-sdk), with its address and creation block on the 24 chains in `CHAIN_CONFIGS` it is deployed to. The router is at `0x00000000658BB5363E5Fba7cA0b86AF6557B50cB` on every chain.

Calldata for `V2_3_0` is encoded as for `V2_2_0`: the 2.3.0 release keeps the layout of every existing command. The commands 2.3.0 adds (`RESOLVE`, `UNWRAP_WETH_EXACT`, `V4_PROTOCOL_FEE_UPDATE`, `V3_PROTOCOL_FEE_UPDATE`) and the `executeNested` entry point are not encoded by this release.
