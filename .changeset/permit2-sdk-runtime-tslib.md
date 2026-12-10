---
"@uniswap/permit2-sdk": minor
---

Align the build with the other SDKs. `tslib` is now a runtime dependency (required by `importHelpers`), so consumers no longer fail with `Cannot find module 'tslib'`. The compile target is now ES2018 and the minimum Node.js version is 18.
