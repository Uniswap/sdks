import { BigNumber } from 'ethers'

// Members must stay declared oldest-to-newest: the isAtLeast* helpers derive their version
// ordering from this declaration order.
export enum UniversalRouterVersion {
  V1_2 = '1.2',
  V2_0 = '2.0',
  V2_1_1 = '2.1.1',
  V2_1_2 = '2.1.2',
  V2_2_0 = '2.2.0',
  // First release with the 3-parameter UNWRAP_WETH (recipient, amount, minAmount). Not in CHAIN_CONFIGS;
  // V2_3_1 is the same bytecode, deployed with a PermissionsAdapterFactory on every chain.
  V2_3_0 = '2.3.0',
  V2_3_1 = '2.3.1',
}

/** Version assumed when a caller does not pass `urVersion`; kept at V2_0 for backward compatibility. */
export const DEFAULT_UR_VERSION = UniversalRouterVersion.V2_0

// Enum order, not string comparison: '2.1.1-rc.1' would sort >= '2.1.1', and unknown values must be index -1.
const VERSION_ORDER: readonly UniversalRouterVersion[] = Object.values(UniversalRouterVersion)

function isAtLeast(version: UniversalRouterVersion | undefined, minimum: UniversalRouterVersion): boolean {
  return !!version && VERSION_ORDER.indexOf(version) >= VERSION_ORDER.indexOf(minimum)
}

/**
 * Check if a UniversalRouterVersion is at least V2_1_1.
 * Duplicated from @uniswap/v4-sdk's isAtLeastV2_1_1 (which operates on URVersion)
 * to avoid coupling universal-router-sdk's version logic to v4-sdk.
 */
export function isAtLeastV2_1_1(version?: UniversalRouterVersion): boolean {
  return isAtLeast(version, UniversalRouterVersion.V2_1_1)
}

/** Check if a UniversalRouterVersion is at least V2_0, the first router with the position-manager commands. */
export function isAtLeastV2_0(version?: UniversalRouterVersion): boolean {
  return isAtLeast(version, UniversalRouterVersion.V2_0)
}

/**
 * Check if a UniversalRouterVersion is at least V2_3_0.
 * From V2_3_0 onwards UNWRAP_WETH takes (recipient, amount, minAmount): `amount` is the exact
 * amount of WETH to unwrap, with CONTRACT_BALANCE as the only unwrap-the-full-balance sentinel.
 */
export function isAtLeastV2_3_0(version?: UniversalRouterVersion): boolean {
  return isAtLeast(version, UniversalRouterVersion.V2_3_0)
}

export type RouterConfig = {
  address: string
  creationBlock: number
}

type ChainConfig = {
  weth: string
  nativeErc20BalanceAlias: boolean
  routerConfigs: { [key in UniversalRouterVersion]?: RouterConfig }
  swapProxy?: string
}

const WETH_NOT_SUPPORTED_ON_CHAIN = '0x0000000000000000000000000000000000000000'
const SWAP_PROXY_DEPLOY_ADDRESS = '0x02E5be68D46DAc0B524905bfF209cf47EE6dB2a9'

// Todo: Change `CHAIN_CONFIGS` to pull the UR address with v4
export const CHAIN_CONFIGS: { [key: number]: ChainConfig } = {
  // mainnet
  [1]: {
    weth: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
        creationBlock: 17143817,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x66a9893cc07d91d95644aedd05d03f95e1dba8af',
        creationBlock: 21689092,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x4C82D1fBFe28C977cBB58D8C7FF8FCF9F70a2cCA',
        creationBlock: 24680568,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0x23617e59A5925b2A4Bf75d73ff6711cD0b29De85',
        creationBlock: 25999984,
      },
      [UniversalRouterVersion.V2_2_0]: {
        address: '0xab863E752Bf67D8DCDD929EaAe9Be9dc83Fb3BbB',
        creationBlock: 26006366,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 26652884,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // goerli
  [5]: {
    weth: '0xb4fbf271143f4fbf7b91a5ded31805e42b2208d6',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
        creationBlock: 8940568,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
        creationBlock: 8940568,
      },
    },
  },
  // sepolia
  [11155111]: {
    weth: '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
        creationBlock: 3543575,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x3a9d48ab9751398bbfa63ad67599bb04e4bdf98b', // only update here and creation block below
        creationBlock: 7259601,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x7DfD4F31be6814D2906BDE155c3e1B146EAc1468',
        creationBlock: 11343084,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3',
        creationBlock: 11726370,
      },
      [UniversalRouterVersion.V2_2_0]: {
        address: '0x5093f1CDED83d99FfEd6602dA6260672ae16787c',
        creationBlock: 11732372,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 12358614,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // polygon
  [137]: {
    weth: '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270',
    nativeErc20BalanceAlias: true,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0xec7BE89e9d109e7e3Fec59c222CF297125FEFda2',
        creationBlock: 52210153,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x1095692a6237d83c6a72f3f5efedb9a670c49223',
        creationBlock: 66980401,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x8B844f885672f333Bc0042cB669255f93a4C1E6b',
        creationBlock: 84336468,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0xDc264714F68d84CF29BC605589405E78bDBE7C9f',
        creationBlock: 93985021,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 99225994,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  //polygon mumbai
  [80001]: {
    weth: '0x9c3C9283D3e44854697Cd22D3Faa240Cfb032889',
    nativeErc20BalanceAlias: true,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
        creationBlock: 35176052,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
        creationBlock: 35176052,
      },
    },
  },
  //optimism
  [10]: {
    weth: '0x4200000000000000000000000000000000000006',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0xCb1355ff08Ab38bBCE60111F1bb2B784bE25D7e8',
        creationBlock: 114702266,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x851116d9223fabed8e56c0e6b8ad0c31d98b3507',
        creationBlock: 130947687,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x8B844f885672f333Bc0042cB669255f93a4C1E6b',
        creationBlock: 149097062,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0xC09255D86DB563cBc11C2fCf4a0C512e160111B4',
        creationBlock: 157042185,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 160972868,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // optimism goerli
  [420]: {
    weth: '0x4200000000000000000000000000000000000006',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
        creationBlock: 8887728,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
        creationBlock: 8887728,
      },
    },
  },
  // arbitrum
  [42161]: {
    weth: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x5E325eDA8064b456f4781070C0738d849c824258',
        creationBlock: 169472836,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0xa51afafe0263b40edaef0df8781ea9aa03e381a3',
        creationBlock: 297842906,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x8B844f885672f333Bc0042cB669255f93a4C1E6b',
        creationBlock: 442902181,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0x2d01411773c8C24805306E89A41F7855C3c4Fe65',
        creationBlock: 506233838,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 534278591,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // arbitrum goerli
  [421613]: {
    weth: '0xe39Ab88f8A4777030A534146A9Ca3B52bd5D43A3',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
        creationBlock: 18815277,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
        creationBlock: 18815277,
      },
    },
  },
  // celo
  [42220]: {
    weth: WETH_NOT_SUPPORTED_ON_CHAIN,
    nativeErc20BalanceAlias: true,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x643770e279d5d0733f21d6dc03a8efbabf3255b4',
        creationBlock: 21407637,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0xcb695bc5D3Aa22cAD1E6DF07801b061a05A0233A',
        creationBlock: 47387857,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x8B844f885672f333Bc0042cB669255f93a4C1E6b',
        creationBlock: 61893766,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0xe2023F3FA515cF070e07fD9d51c1d236e07843f4',
        creationBlock: 77782041,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 85643755,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // celo alfajores
  [44787]: {
    weth: WETH_NOT_SUPPORTED_ON_CHAIN,
    nativeErc20BalanceAlias: true,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
        creationBlock: 17566658,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
        creationBlock: 17566658,
      },
    },
  },
  // binance smart chain
  [56]: {
    weth: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x4Dae2f939ACf50408e13d58534Ff8c2776d45265',
        creationBlock: 35160263,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x1906c1d672b88cd1b9ac7593301ca990f94eae07',
        creationBlock: 45970616,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x8B844f885672f333Bc0042cB669255f93a4C1E6b',
        creationBlock: 87208607,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0xDc264714F68d84CF29BC605589405E78bDBE7C9f',
        creationBlock: 122489907,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 139948795,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // avalanche
  [43114]: {
    weth: '0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x4Dae2f939ACf50408e13d58534Ff8c2776d45265',
        creationBlock: 40237257,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x94b75331ae8d42c1b61065089b7d48fe14aa73b7',
        creationBlock: 56195395,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x8B844f885672f333Bc0042cB669255f93a4C1E6b',
        creationBlock: 80616324,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0x661E93cca42AfacB172121EF892830cA3b70F08d',
        creationBlock: 95539189,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 103401349,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // base goerli
  [84531]: {
    weth: '0x4200000000000000000000000000000000000006',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0xd0872d928672ae2ff74bdb2f5130ac12229cafaf',
        creationBlock: 6915289,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0xd0872d928672ae2ff74bdb2f5130ac12229cafaf',
        creationBlock: 6915289,
      },
    },
  },
  // base mainnet
  [8453]: {
    weth: '0x4200000000000000000000000000000000000006',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
        creationBlock: 9107268,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x6ff5693b99212da76ad316178a184ab56d299b43',
        creationBlock: 25350999,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0xfdf682f51fe81aa4898f0ae2163d8a55c127fbc7',
        creationBlock: 43501203,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40',
        creationBlock: 51446913,
      },
      [UniversalRouterVersion.V2_2_0]: {
        address: '0xbe2257d1aafbe6b73f67a9ac971c2f0b344bb3c5',
        creationBlock: 51740773,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 71770613,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // blast
  [81457]: {
    weth: '0x4300000000000000000000000000000000000004',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x643770E279d5D0733F21d6DC03A8efbABf3255B4',
        creationBlock: 1116444,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0xeabbcb3e8e415306207ef514f660a3f820025be3',
        creationBlock: 14377319,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x8B844f885672f333Bc0042cB669255f93a4C1E6b',
        creationBlock: 32492192,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0x661E93cca42AfacB172121EF892830cA3b70F08d',
        creationBlock: 40435962,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // zora
  [7777777]: {
    weth: '0x4200000000000000000000000000000000000006',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x2986d9721A49838ab4297b695858aF7F17f38014',
        creationBlock: 11832155,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x3315ef7ca28db74abadc6c44570efdf06b04b020',
        creationBlock: 25434544,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0xFdf682F51FE81Aa4898F0AE2163d8A55c127fbC7',
        creationBlock: 43550401,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0xF025e0Fe9E331A0eF05c2ad3C4E9C64b625cda6f',
        creationBlock: 51493994,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 55425337,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // zksync
  [324]: {
    weth: '0x5aea5775959fbc2557cc8789bc1bf90a239d9a91',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x28731BCC616B5f51dD52CF2e4dF0E78dD1136C06',
        creationBlock: 12640979,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x28731BCC616B5f51dD52CF2e4dF0E78dD1136C06',
        creationBlock: 12640979,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // worldchain
  [480]: {
    weth: '0x4200000000000000000000000000000000000006',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D',
        creationBlock: 4063979,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x8ac7bee993bb44dab564ea4bc9ea67bf9eb5e743',
        creationBlock: 9111895,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x8B844f885672f333Bc0042cB669255f93a4C1E6b',
        creationBlock: 27228771,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0xF025e0Fe9E331A0eF05c2ad3C4E9C64b625cda6f',
        creationBlock: 35173079,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 39104430,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // unichain sepolia
  [1301]: {
    weth: '0x4200000000000000000000000000000000000006',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6',
        creationBlock: 1241811,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0xf70536b3bcc1bd1a972dc186a2cf84cc6da6be5d',
        creationBlock: 7100543,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x8B844f885672f333Bc0042cB669255f93a4C1E6b',
        creationBlock: 46987997,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0xDf38F24fE153761634Be942F9d859f3DBA857E95',
        creationBlock: 62830804,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 70690807,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // unichain mainnet
  [130]: {
    weth: '0x4200000000000000000000000000000000000006',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x4D73A4411CA1c660035e4AECC8270E5DdDEC8C17',
        creationBlock: 23678,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0xef740bf23acae26f6492b10de645d6b98dc8eaf3',
        creationBlock: 6819690,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0xFdf682F51FE81Aa4898F0AE2163d8A55c127fbC7',
        creationBlock: 43044663,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0xD1b797D92d87B688193A2B976eFc8D577D204343',
        creationBlock: 58934463,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 66796154,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // monad testnet
  [10143]: {
    weth: '0x760AfE86e5de5fa0Ee542fc7B7B713e1c5425701',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x3ae6d8a282d67893e17aa70ebffb33ee5aa65893',
        creationBlock: 23678,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x3ae6d8a282d67893e17aa70ebffb33ee5aa65893',
        creationBlock: 23678,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // base sepolia
  [84532]: {
    weth: '0x4200000000000000000000000000000000000006',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x492e6456d9528771018deb9e87ef7750ef184104',
        creationBlock: 20216585,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x492e6456d9528771018deb9e87ef7750ef184104',
        creationBlock: 20216585,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x8B844f885672f333Bc0042cB669255f93a4C1E6b',
        creationBlock: 39035624,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0x8702463e73f74d0b6765aBceb314Ef07aCb92650',
        creationBlock: 46958874,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 73106826,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // soneium
  [1868]: {
    weth: '0x4200000000000000000000000000000000000006',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x0e2850543f69f678257266e0907ff9a58b3f13de',
        creationBlock: 3254782,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x0e2850543f69f678257266e0907ff9a58b3f13de',
        creationBlock: 3254782,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x8B844f885672f333Bc0042cB669255f93a4C1E6b',
        creationBlock: 20352508,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0x661E93cca42AfacB172121EF892830cA3b70F08d',
        creationBlock: 28273507,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 32204875,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // monad
  [143]: {
    weth: '0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V1_2]: {
        address: '0x0d97dc33264bfc1c226207428a79b26757fb9dc3',
        creationBlock: 29255937,
      },
      [UniversalRouterVersion.V2_0]: {
        address: '0x0d97dc33264bfc1c226207428a79b26757fb9dc3',
        creationBlock: 29255937,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0xFdf682F51FE81Aa4898F0AE2163d8A55c127fbC7',
        creationBlock: 62239835,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0xa6CE4F10d83dBdDAc17E68e1837ca9cE6a1b596e',
        creationBlock: 105721635,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 131695422,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // linea
  [59144]: {
    weth: '0xe5D7C2a44FfDDf6b295A15c148167daaAf5Cf34f',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V2_0]: {
        address: '0x661e93cca42afacb172121ef892830ca3b70f08d',
        creationBlock: 28974980,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x8B844f885672f333Bc0042cB669255f93a4C1E6b',
        creationBlock: 29782392,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0xDc264714F68d84CF29BC605589405E78bDBE7C9f',
        creationBlock: 32065952,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 32921119,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // tempo
  [4217]: {
    weth: WETH_NOT_SUPPORTED_ON_CHAIN,
    nativeErc20BalanceAlias: true,
    routerConfigs: {
      [UniversalRouterVersion.V2_0]: {
        address: '0x1febb76be10aaf3a1402f04e8e835f2c382f7914',
        creationBlock: 6458546,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0xFdf682F51FE81Aa4898F0AE2163d8A55c127fbC7',
        creationBlock: 10065560,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0x182a927119D56008d921126764bF884221b10f59',
        creationBlock: 40003559,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 54351198,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // megaeth
  [4326]: {
    weth: '0x4200000000000000000000000000000000000006',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V2_0]: {
        address: '0x48fd03529d2a91be835f07f6b72f53b4aad6093d',
        creationBlock: 7009661,
      },
      // MegaETH skipped v2.1.1: it went 2.0 -> 2.1.2.
      [UniversalRouterVersion.V2_1_2]: {
        address: '0xAedd1CF4C14e833140A61E9C0d2b73a64795c823',
        creationBlock: 26887500,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 34747503,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // arc
  [5042]: {
    weth: WETH_NOT_SUPPORTED_ON_CHAIN,
    nativeErc20BalanceAlias: true,
    routerConfigs: {
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x4fca4a51ab4f23a7447b3284fbd7d73289a89fb1',
        creationBlock: 1950059,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0x8702463e73f74d0b6765aBceb314Ef07aCb92650',
        creationBlock: 21402239,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 36902688,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // robinhood
  [4663]: {
    weth: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V2_1_1]: {
        // Production Across SpokePool redeploy (Uniswap/contracts deployments/json/4663.json).
        // Prior 0x8876…0904 is labeled orphaned there (placeholder SpokePool).
        address: '0x06afBA43fd06227fA663b0dAeCF536F6eaA6BF99',
        creationBlock: 3347899,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0x204FAca1764B154221e35c0d20aBb3c525710498',
        creationBlock: 65727895,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 140637637,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
  // ink
  [57073]: {
    weth: '0x4200000000000000000000000000000000000006',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V2_0]: {
        address: '0x112908dac86e20e7241b0927479ea3bf935d1fa0',
        creationBlock: 4580586,
      },
      // No v2.1.1 router is deployed on Ink
      [UniversalRouterVersion.V2_1_2]: {
        address: '0x661E93cca42AfacB172121EF892830cA3b70F08d',
        creationBlock: 56186042,
      },
      [UniversalRouterVersion.V2_2_0]: {
        address: '0x315e413a11ab0df498ef83873012430ca36638ae',
        creationBlock: 56772481,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 64046103,
      },
    },
    // SwapProxy on Ink is not at the deterministic SWAP_PROXY_DEPLOY_ADDRESS
    swapProxy: '0x0000000085E102724e78eCd2F45DC9cA239Affad',
  },
  // elysium
  [99901]: {
    // WHYPE: Elysium's gas token is HYPE
    weth: '0xbA876237B0F021A6c6D852d6c26E107997cC5E81',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      // Only 2.1.2 and 2.2.0 are deployed on Elysium
      [UniversalRouterVersion.V2_1_2]: {
        address: '0xA13f7611115752DEB2B13813BDDE16A5073e4b45',
        creationBlock: 256483,
      },
      // Not the superseded 0x1BD4d69B…3B0D, which is wired to a stale PermissionsAdapterFactory
      [UniversalRouterVersion.V2_2_0]: {
        address: '0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a',
        creationBlock: 257585,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 26796014,
      },
    },
    // SwapProxy on Elysium is not at the deterministic SWAP_PROXY_DEPLOY_ADDRESS
    swapProxy: '0x0000000085E102724e78eCd2F45DC9cA239Affad',
  },
  // xlayer
  [196]: {
    weth: '0xe538905cf8410324e03A5A23C1c177a474D59b2b',
    nativeErc20BalanceAlias: false,
    routerConfigs: {
      [UniversalRouterVersion.V2_0]: {
        address: '0x5507749f2c558bb3e162c6e90c314c092e7372ff',
        creationBlock: 47680350,
      },
      [UniversalRouterVersion.V2_1_1]: {
        address: '0x8B844f885672f333Bc0042cB669255f93a4C1E6b',
        creationBlock: 55072165,
      },
      [UniversalRouterVersion.V2_1_2]: {
        address: '0x1cd182C94fcF42277B80DBB9060F88024809E61E',
        creationBlock: 70914540,
      },
      [UniversalRouterVersion.V2_3_1]: {
        address: '0x0000000000f3C8B616435Bd4CF6fd1486AFD02C8',
        creationBlock: 78775477,
      },
    },
    swapProxy: SWAP_PROXY_DEPLOY_ADDRESS,
  },
}

export const UNIVERSAL_ROUTER_ADDRESS = (version: UniversalRouterVersion, chainId: number): string => {
  if (!(chainId in CHAIN_CONFIGS)) throw new Error(`Universal Router not deployed on chain ${chainId}`)
  const config = CHAIN_CONFIGS[chainId].routerConfigs[version]
  if (!config) throw new Error(`Universal Router version ${version} not deployed on chain ${chainId}`)
  return config.address
}

export const SWAP_PROXY_ADDRESS = (chainId: number): string => {
  if (!(chainId in CHAIN_CONFIGS)) throw new Error(`SwapProxy not deployed on chain ${chainId}`)
  const proxy = CHAIN_CONFIGS[chainId].swapProxy
  if (!proxy) throw new Error(`SwapProxy not configured for chain ${chainId}`)
  return proxy
}

export const UNIVERSAL_ROUTER_CREATION_BLOCK = (version: UniversalRouterVersion, chainId: number): number => {
  if (!(chainId in CHAIN_CONFIGS)) throw new Error(`Universal Router not deployed on chain ${chainId}`)
  const config = CHAIN_CONFIGS[chainId].routerConfigs[version]
  if (!config) throw new Error(`Universal Router version ${version} not deployed on chain ${chainId}`)
  return config.creationBlock
}

export const WETH_ADDRESS = (chainId: number): string => {
  if (!(chainId in CHAIN_CONFIGS)) throw new Error(`Universal Router not deployed on chain ${chainId}`)

  if (CHAIN_CONFIGS[chainId].weth == WETH_NOT_SUPPORTED_ON_CHAIN) throw new Error(`Chain ${chainId} does not have WETH`)

  return CHAIN_CONFIGS[chainId].weth
}

export const CONTRACT_BALANCE = BigNumber.from(2).pow(255)
// V2 swap amountIn meaning the first pair already holds the input, so the router transfers nothing
export const ALREADY_PAID = 0
export const ETH_ADDRESS = '0x0000000000000000000000000000000000000000'
export const E_ETH_ADDRESS = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'
export const MAX_UINT256 = BigNumber.from(2).pow(256).sub(1)
export const MAX_UINT160 = BigNumber.from(2).pow(160).sub(1)

export const SENDER_AS_RECIPIENT = '0x0000000000000000000000000000000000000001'
export const ROUTER_AS_RECIPIENT = '0x0000000000000000000000000000000000000002'
