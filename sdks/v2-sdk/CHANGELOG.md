# @uniswap/v2-sdk

## 4.21.12

### Patch Changes

- Updated dependencies [705f4a0]
  - @uniswap/sdk-core@7.22.1

## 4.21.11

### Patch Changes

- Updated dependencies [54d79dd]
  - @uniswap/sdk-core@7.22.0

## 4.21.10

### Patch Changes

- Updated dependencies [74c9d3d]
  - @uniswap/sdk-core@7.21.0

## 4.21.9

### Patch Changes

- Updated dependencies [baa5fad]
  - @uniswap/sdk-core@7.20.1

## 4.21.8

### Patch Changes

- Updated dependencies [0d47773]
  - @uniswap/sdk-core@7.20.0

## 4.21.7

### Patch Changes

- b5c4f36: Publish TypeScript sources and declaration maps so shipped sourcemaps resolve and go-to-definition opens the real source.
- Updated dependencies [b5c4f36]
  - @uniswap/sdk-core@7.19.6

## 4.21.6

### Patch Changes

- Updated dependencies
  - @uniswap/sdk-core@7.19.5

## 4.21.5

### Patch Changes

- Updated dependencies [afd80aa]
  - @uniswap/sdk-core@7.19.4

## 4.21.4

### Patch Changes

- Updated dependencies [358d9de]
  - @uniswap/sdk-core@7.19.3

## 4.21.3

### Patch Changes

- Updated dependencies [9a52777]
  - @uniswap/sdk-core@7.19.2

## 4.21.2

### Patch Changes

- Updated dependencies [4600c8d]
  - @uniswap/sdk-core@7.19.1

## 4.21.1

### Patch Changes

- Updated dependencies [8dc2570]
- Updated dependencies [0b2b31c]
  - @uniswap/sdk-core@7.19.0

## 4.21.0

### Minor Changes

- d0718a9: Aligning our slippage tolerance equation around the same definition: slippage represents loss in output, not price worsening.

## 4.20.5

### Patch Changes

- Updated dependencies [4263dcf]
  - @uniswap/sdk-core@7.18.0

## 4.20.4

### Patch Changes

- Updated dependencies [ca82bac]
  - @uniswap/sdk-core@7.17.0

## 4.20.3

### Patch Changes

- Updated dependencies
  - @uniswap/sdk-core@7.16.1

## 4.20.2

### Patch Changes

- Updated dependencies
  - @uniswap/sdk-core@7.16.0

## 4.20.1

### Patch Changes

- Updated dependencies [0e30be1]
  - @uniswap/sdk-core@7.15.0

## 4.20.0

### Minor Changes

- 58a58d0: Migrate build system from TSDX to tsc with separate CJS/ESM/types outputs. The new `exports` field ensures correct module resolution for all standard consumers (`import`/`require` of the package root). Deep subpath imports (e.g., `@uniswap/sdk-core/dist/...`) are no longer supported — all public APIs are re-exported from the package entry point. `tslib` is now a runtime dependency (required by `importHelpers`). Minimum Node.js version is now 18.

### Patch Changes

- Updated dependencies [58a58d0]
  - @uniswap/sdk-core@7.13.0

## 4.19.2

### Patch Changes

- Updated dependencies [1779ed4]
  - @uniswap/sdk-core@7.12.2
