import { SignatureLike } from "@ethersproject/bytes";
import {
    PermitTransferFrom,
    PermitTransferFromData,
    SignatureTransfer,
    Witness,
} from "@uniswap/permit2-sdk";
import { BigNumber, ethers } from "ethers";

import { getPermit2, ResolvedUniswapXOrder } from "../utils";
import { decayInput, decayOutput } from "../utils/dutchBlockDecay";
import { applyExclusivityOverride } from "../utils/exclusivity";
import {
    boundedAdd,
    boundedSub,
    mulDivDown,
    mulDivUp,
    subToInt256,
    UINT256_MAX,
} from "../utils/mathExt";
import { originalIfZero } from "../utils/order";

import {
    BlockOverrides,
    CosignerData,
    CosignerDataJSON,
    EncodedV3DutchInput,
    EncodedV3DutchOutput,
    OffChainOrder,
    OrderInfo,
    V3DutchInput,
    V3DutchInputJSON,
    V3DutchOutput,
    V3DutchOutputJSON,
    V3OrderResolutionOptions,
} from "./types";

export type V3CosignerDataJSON = Omit<
    CosignerDataJSON,
    "decayStartTime" | "decayEndTime"
> & {
    decayStartBlock: number;
};

export type V3CosignerData = Omit<
    CosignerData,
    "decayStartTime" | "decayEndTime"
> & {
    decayStartBlock: number;
};

export type UnsignedV3DutchOrderInfoJSON = Omit<
    UnsignedV3DutchOrderInfo,
    "nonce" | "startingBaseFee" | "input" | "outputs" | "cosignerData"
> & {
    nonce: string;
    startingBaseFee: string;
    input: V3DutchInputJSON;
    outputs: V3DutchOutputJSON[];
};

export type UnsignedV3DutchOrderInfo = OrderInfo & {
    cosigner: string;
    startingBaseFee: BigNumber;
    input: V3DutchInput; //different from V2DutchOrder
    outputs: V3DutchOutput[];
};

export type CosignedV3DutchOrderInfoJSON = UnsignedV3DutchOrderInfoJSON & {
    cosignerData: V3CosignerDataJSON;
    cosignature: string;
};

export type CosignedV3DutchOrderInfo = UnsignedV3DutchOrderInfo & {
    cosignerData: V3CosignerData;
    cosignature: string;
};

type V3WitnessInfo = {
    info: OrderInfo;
    cosigner: string;
    startingBaseFee: BigNumber;
    baseInput: EncodedV3DutchInput;
    baseOutputs: EncodedV3DutchOutput[];
};

const COSIGNER_DATA_TUPLE_ABI =
    "tuple(uint256,address,uint256,uint256,uint256[])";

// adjustmentPerGweiBaseFee is denominated per gwei of base fee delta
const ONE_GWEI = BigNumber.from(10).pow(9);

export const V3_DUTCH_ORDER_TYPES = {
    V3DutchOrder: [
        { name: "info", type: "OrderInfo" },
        { name: "cosigner", type: "address" },
        { name: "startingBaseFee", type: "uint256" },
        { name: "baseInput", type: "V3DutchInput" },
        { name: "baseOutputs", type: "V3DutchOutput[]" },
    ],
    OrderInfo: [
        { name: "reactor", type: "address" },
        { name: "swapper", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
        { name: "additionalValidationContract", type: "address" },
        { name: "additionalValidationData", type: "bytes" },
    ],
    V3DutchInput: [
        { name: "token", type: "address" },
        { name: "startAmount", type: "uint256" },
        { name: "curve", type: "NonlinearDutchDecay" },
        { name: "maxAmount", type: "uint256" },
        { name: "adjustmentPerGweiBaseFee", type: "uint256" },
    ],
    V3DutchOutput: [
        { name: "token", type: "address" },
        { name: "startAmount", type: "uint256" },
        { name: "curve", type: "NonlinearDutchDecay" },
        { name: "recipient", type: "address" },
        { name: "minAmount", type: "uint256" },
        { name: "adjustmentPerGweiBaseFee", type: "uint256" },
    ],
    NonlinearDutchDecay: [
        { name: "relativeBlocks", type: "uint256" },
        { name: "relativeAmounts", type: "int256[]" },
    ],
};

const V3_DUTCH_ORDER_ABI = [
    "tuple(" +
    [
        "tuple(address,address,uint256,uint256,address,bytes)", // OrderInfo
        "address", // Cosigner
        "uint256", //startingBaseFee
        "tuple(address,uint256,tuple(uint256,int256[]),uint256,uint256)", // V3DutchInput
        "tuple(address,uint256,tuple(uint256,int256[]),address,uint256,uint256)[]", // V3DutchOutput
        COSIGNER_DATA_TUPLE_ABI,
        "bytes", // Cosignature
    ].join(",") +
    ")",
];

export class UnsignedV3DutchOrder implements OffChainOrder {
    public permit2Address: string;

    constructor(
        public readonly info: UnsignedV3DutchOrderInfo,
        public readonly chainId: number,
        _permit2Address?: string
    ) {
        this.permit2Address = getPermit2(chainId, _permit2Address);
    }

    static fromJSON(
        json: UnsignedV3DutchOrderInfoJSON,
        chainId: number,
        _permit2Address?: string
    ): UnsignedV3DutchOrder {
        return new UnsignedV3DutchOrder(
            {
                ...json,
                nonce: BigNumber.from(json.nonce),
                startingBaseFee: BigNumber.from(json.startingBaseFee),
                input: {
                    ...json.input,
                    startAmount: BigNumber.from(json.input.startAmount),
                    curve: {
                        relativeBlocks: json.input.curve.relativeBlocks,
                        relativeAmounts: json.input.curve.relativeAmounts.map((amount) =>
                            BigInt(amount)
                        ),
                    },
                    maxAmount: BigNumber.from(json.input.maxAmount),
                    adjustmentPerGweiBaseFee: BigNumber.from(
                        json.input.adjustmentPerGweiBaseFee
                    ),
                },
                outputs: json.outputs.map((output) => ({
                    ...output,
                    startAmount: BigNumber.from(output.startAmount),
                    curve: {
                        relativeBlocks: output.curve.relativeBlocks,
                        relativeAmounts: output.curve.relativeAmounts.map((amount) =>
                            BigInt(amount)
                        ),
                    },
                    minAmount: BigNumber.from(output.minAmount),
                    adjustmentPerGweiBaseFee: BigNumber.from(
                        output.adjustmentPerGweiBaseFee
                    ),
                })),
            },
            chainId,
            _permit2Address
        );
    }

    /**
     * @inheritdoc order
     */
    get blockOverrides(): BlockOverrides {
        return undefined;
    }

    /**
     * @inheritdoc order
     */
    serialize(): string {
        const encodedInputRelativeBlocks = encodeRelativeBlocks(
            this.info.input.curve.relativeBlocks
        );
        const abiCoder = new ethers.utils.AbiCoder();
        return abiCoder.encode(V3_DUTCH_ORDER_ABI, [
            [
                [
                    this.info.reactor,
                    this.info.swapper,
                    this.info.nonce,
                    this.info.deadline,
                    this.info.additionalValidationContract,
                    this.info.additionalValidationData,
                ],
                this.info.cosigner,
                this.info.startingBaseFee,
                [
                    this.info.input.token,
                    this.info.input.startAmount,
                    [encodedInputRelativeBlocks, this.info.input.curve.relativeAmounts],
                    this.info.input.maxAmount,
                    this.info.input.adjustmentPerGweiBaseFee,
                ],
                this.info.outputs.map((output) => [
                    output.token,
                    output.startAmount,
                    [
                        encodeRelativeBlocks(output.curve.relativeBlocks),
                        output.curve.relativeAmounts,
                    ],
                    output.recipient,
                    output.minAmount,
                    output.adjustmentPerGweiBaseFee,
                ]),
                [0, ethers.constants.AddressZero, 0, 0, [0]],
                "0x",
            ],
        ]);
    }

    /**
     * @inheritdoc order
     */
    toJSON(): UnsignedV3DutchOrderInfoJSON & {
        permit2Address: string;
        chainId: number;
    } {
        return {
            reactor: this.info.reactor,
            swapper: this.info.swapper,
            nonce: this.info.nonce.toString(),
            deadline: this.info.deadline,
            additionalValidationContract: this.info.additionalValidationContract,
            additionalValidationData: this.info.additionalValidationData,
            cosigner: this.info.cosigner,
            startingBaseFee: this.info.startingBaseFee.toString(),
            input: {
                token: this.info.input.token,
                startAmount: this.info.input.startAmount.toString(),
                curve: {
                    relativeBlocks: this.info.input.curve.relativeBlocks,
                    relativeAmounts: this.info.input.curve.relativeAmounts.map((amount) =>
                        amount.toString()
                    ),
                },
                maxAmount: this.info.input.maxAmount.toString(),
                adjustmentPerGweiBaseFee:
                    this.info.input.adjustmentPerGweiBaseFee.toString(),
            },
            outputs: this.info.outputs.map((output) => ({
                token: output.token,
                startAmount: output.startAmount.toString(),
                curve: {
                    relativeBlocks: output.curve.relativeBlocks,
                    relativeAmounts: output.curve.relativeAmounts.map((amount) =>
                        amount.toString()
                    ),
                },
                recipient: output.recipient,
                minAmount: output.minAmount.toString(),
                adjustmentPerGweiBaseFee: output.adjustmentPerGweiBaseFee.toString(),
            })),
            chainId: this.chainId,
            permit2Address: this.permit2Address,
        };
    }

    permitData(): PermitTransferFromData {
        return SignatureTransfer.getPermitData(
            this.toPermit(),
            this.permit2Address,
            this.chainId,
            this.witness()
        ) as PermitTransferFromData;
    }

    private toPermit(): PermitTransferFrom {
        return {
            permitted: {
                token: this.info.input.token,
                amount: this.info.input.maxAmount,
            },
            spender: this.info.reactor,
            nonce: this.info.nonce,
            deadline: this.info.deadline,
        };
    }

    private witnessInfo(): V3WitnessInfo {
        return {
            info: {
                reactor: this.info.reactor,
                swapper: this.info.swapper,
                nonce: this.info.nonce,
                deadline: this.info.deadline,
                additionalValidationContract: this.info.additionalValidationContract,
                additionalValidationData: this.info.additionalValidationData,
            },
            cosigner: this.info.cosigner,
            startingBaseFee: this.info.startingBaseFee,
            baseInput: {
                token: this.info.input.token,
                startAmount: this.info.input.startAmount,
                curve: {
                    relativeBlocks: encodeRelativeBlocks(this.info.input.curve.relativeBlocks),
                    relativeAmounts: this.info.input.curve.relativeAmounts.map((amount) =>
                        amount.toString()
                    ),
                },
                maxAmount: this.info.input.maxAmount,
                adjustmentPerGweiBaseFee: this.info.input.adjustmentPerGweiBaseFee,
            },
            baseOutputs: this.info.outputs.map((output) => ({
                token: output.token,
                startAmount: output.startAmount,
                curve: {
                    relativeBlocks: encodeRelativeBlocks(output.curve.relativeBlocks),
                    relativeAmounts: output.curve.relativeAmounts.map((amount) =>
                        amount.toString()
                    ),
                },
                recipient: output.recipient,
                minAmount: output.minAmount,
                adjustmentPerGweiBaseFee: output.adjustmentPerGweiBaseFee,
            })),
        };
    }

    private witness(): Witness {
        return {
            witness: this.witnessInfo(),
            witnessTypeName: "V3DutchOrder",
            witnessType: V3_DUTCH_ORDER_TYPES,
        };
    }

    getSigner(signature: SignatureLike): string {
        return ethers.utils.computeAddress(
            ethers.utils.recoverPublicKey(
                SignatureTransfer.hash(
                    this.toPermit(),
                    this.permit2Address,
                    this.chainId,
                    this.witness()
                ),
                signature
            )
        );
    }

    hash(): string {
        const witnessInfo = this.witnessInfo();
        return ethers.utils._TypedDataEncoder
            .from(V3_DUTCH_ORDER_TYPES)
            .hash(witnessInfo);
    }

    /**
     * Full order hash that should be signed over by the cosigner
     */
    cosignatureHash(cosignerData: V3CosignerData): string {
      const abiCoder = new ethers.utils.AbiCoder();
  
      return ethers.utils.solidityKeccak256(
        ["bytes32", "uint256", "bytes"],
        [
          this.hash(),
          this.chainId,
          abiCoder.encode(
            [COSIGNER_DATA_TUPLE_ABI],
            [
                [
                    cosignerData.decayStartBlock,
                    cosignerData.exclusiveFiller,
                    cosignerData.exclusivityOverrideBps,
                    cosignerData.inputOverride,
                    cosignerData.outputOverrides,
                ],
            ]
          ),
        ]
      );
    }

    static parse(
        encoded: string,
        chainId: number,
        permit2?: string
    ): UnsignedV3DutchOrder {
        return new UnsignedV3DutchOrder(
            parseSerializedOrder(encoded),
            chainId,
            permit2
        );
    }
}

export class CosignedV3DutchOrder extends UnsignedV3DutchOrder {
    static fromUnsignedOrder(
        order: UnsignedV3DutchOrder,
        cosignerData: V3CosignerData,
        cosignature: string
    ): CosignedV3DutchOrder {
        return new CosignedV3DutchOrder(
            {
                ...order.info,
                cosignerData,
                cosignature,
            },
            order.chainId,
            order.permit2Address
        );
    }

    static fromJSON(
        json: CosignedV3DutchOrderInfoJSON,
        chainId: number,
        _permit2Address?: string
    ): CosignedV3DutchOrder {
        return new CosignedV3DutchOrder(
            {
                ...json,
                nonce: BigNumber.from(json.nonce),
                startingBaseFee: BigNumber.from(json.startingBaseFee),
                input: {
                    token: json.input.token,
                    startAmount: BigNumber.from(json.input.startAmount),
                    curve: {
                        relativeBlocks: json.input.curve.relativeBlocks,
                        relativeAmounts: json.input.curve.relativeAmounts.map((amount) =>
                            BigInt(amount)
                        ),
                    },
                    maxAmount: BigNumber.from(json.input.maxAmount),
                    adjustmentPerGweiBaseFee: BigNumber.from(
                        json.input.adjustmentPerGweiBaseFee
                    ),
                },
                outputs: json.outputs.map((output) => ({
                    token: output.token,
                    startAmount: BigNumber.from(output.startAmount),
                    curve: {
                        relativeBlocks: output.curve.relativeBlocks,
                        relativeAmounts: output.curve.relativeAmounts.map((amount) =>
                            BigInt(amount)
                        ),
                    },
                    recipient: output.recipient,
                    minAmount: BigNumber.from(output.minAmount),
                    adjustmentPerGweiBaseFee: BigNumber.from(
                        output.adjustmentPerGweiBaseFee
                    ),
                })),
                cosignerData: {
                    decayStartBlock: json.cosignerData.decayStartBlock,
                    exclusiveFiller: json.cosignerData.exclusiveFiller,
                    exclusivityOverrideBps: BigNumber.from(
                        json.cosignerData.exclusivityOverrideBps
                    ),
                    inputOverride: BigNumber.from(json.cosignerData.inputOverride),
                    outputOverrides: json.cosignerData.outputOverrides.map(
                        BigNumber.from
                    ),
                },
                cosignature: json.cosignature,
            },
            chainId,
            _permit2Address
        );
    }

    constructor(
        public readonly info: CosignedV3DutchOrderInfo,
        public readonly chainId: number,
        _permit2Address?: string
    ) {
        super(info, chainId, _permit2Address);
    }

    /**
     * @inheritdoc order
     */
    toJSON(): CosignedV3DutchOrderInfoJSON & {
        permit2Address: string;
        chainId: number;
    } {
        return {
            ...super.toJSON(),
            cosignerData: {
                decayStartBlock: this.info.cosignerData.decayStartBlock,
                exclusiveFiller: this.info.cosignerData.exclusiveFiller,
                exclusivityOverrideBps:
                    this.info.cosignerData.exclusivityOverrideBps.toNumber(),
                inputOverride: this.info.cosignerData.inputOverride.toString(),
                outputOverrides: this.info.cosignerData.outputOverrides.map(
                    (override) => override.toString()
                ),
            },
            cosignature: this.info.cosignature,
        };
    }

    static parse(
        encoded: string,
        chainId: number,
        permit2?: string
    ): CosignedV3DutchOrder {
        return new CosignedV3DutchOrder(
            parseSerializedOrder(encoded),
            chainId,
            permit2
        );
    }

    serialize(): string {
        const encodedInputRelativeBlocks = encodeRelativeBlocks(
            this.info.input.curve.relativeBlocks
        );
        const abiCoder = new ethers.utils.AbiCoder();
        return abiCoder.encode(V3_DUTCH_ORDER_ABI, [
            [
                [
                    this.info.reactor,
                    this.info.swapper,
                    this.info.nonce,
                    this.info.deadline,
                    this.info.additionalValidationContract,
                    this.info.additionalValidationData,
                ],
                this.info.cosigner,
                this.info.startingBaseFee,
                [
                    this.info.input.token,
                    this.info.input.startAmount,
                    [encodedInputRelativeBlocks, this.info.input.curve.relativeAmounts],
                    this.info.input.maxAmount,
                    this.info.input.adjustmentPerGweiBaseFee,
                ],
                this.info.outputs.map((output) => [
                    output.token,
                    output.startAmount,
                    [
                        encodeRelativeBlocks(output.curve.relativeBlocks),
                        output.curve.relativeAmounts,
                    ],
                    output.recipient,
                    output.minAmount,
                    output.adjustmentPerGweiBaseFee,
                ]),
                [
                    this.info.cosignerData.decayStartBlock,
                    this.info.cosignerData.exclusiveFiller,
                    this.info.cosignerData.exclusivityOverrideBps,
                    this.info.cosignerData.inputOverride.toString(),
                    this.info.cosignerData.outputOverrides.map((override) =>
                        override.toString()
                    ),
                ],
                this.info.cosignature,
            ],
        ]);
    }

    recoverCosigner(): string {
        const messageHash = this.cosignatureHash(this.info.cosignerData);
        const signature = this.info.cosignature;
        return ethers.utils.recoverAddress(messageHash, signature);
    }

    /**
     * Resolves the amounts this order settles with, mirroring
     * V3DutchOrderReactor._resolve: cosigner overrides are applied to the base
     * amounts, then the base fee adjustment, then the bounded decay curve, then
     * the exclusivity override.
     *
     * This is a pricing function, not a validity check. It does not verify the
     * deadline or the cosignature, both of which the reactor checks before it
     * touches any amounts, so an expired or badly cosigned order still returns
     * amounts here while reverting on chain. Use `UniswapXOrderQuoter` or
     * `OrderValidator` for full validity.
     *
     * @param options resolution context. `blockBaseFee` is required when the
     * order carries a nonzero adjustmentPerGweiBaseFee. `filler` is required to
     * claim exclusive filling rights; without it the order resolves for an
     * arbitrary filler. `filler` must be the address that calls the reactor
     * (`msg.sender`), usually the filler's executor contract, not the EOA that
     * signs the transaction: the reactor compares `exclusiveFiller` against
     * `msg.sender`.
     * @return the input and outputs the reactor would transfer
     * @throws when the amount resolution itself cannot produce what the reactor
     * would settle: a cosigner override outside the signed bounds, a strictly
     * exclusive order this filler cannot fill, a missing `blockBaseFee` for a
     * gas-adjusted order, or a base fee delta past int256 max.
     */
    resolve(options: V3OrderResolutionOptions): ResolvedUniswapXOrder {
        const {
            decayStartBlock,
            exclusiveFiller,
            exclusivityOverrideBps,
            inputOverride,
            outputOverrides,
        } = this.info.cosignerData;

        this.validateCosignerAmounts();
        const gasDeltaWei = this.gasDeltaWei(options.blockBaseFee);

        const input: V3DutchInput = {
            ...this.info.input,
            startAmount: gasAdjustedInputStartAmount(
                this.info.input,
                originalIfZero(inputOverride, this.info.input.startAmount),
                gasDeltaWei
            ),
        };

        const outputs = this.info.outputs.map((baseOutput, idx) => {
            const output: V3DutchOutput = {
                ...baseOutput,
                startAmount: gasAdjustedOutputStartAmount(
                    baseOutput,
                    originalIfZero(outputOverrides[idx], baseOutput.startAmount),
                    gasDeltaWei
                ),
            };
            return {
                token: output.token,
                amount: decayOutput(
                    output,
                    decayStartBlock,
                    options.currentBlock
                ),
            };
        });

        return {
            input: {
                token: input.token,
                amount: decayInput(input, decayStartBlock, options.currentBlock),
            },
            // only outputs are scaled by the exclusivity override
            outputs: applyExclusivityOverride(outputs, {
                exclusiveFiller,
                exclusivityEnd: decayStartBlock,
                exclusivityOverrideBps,
                currentPosition: options.currentBlock,
                filler: options.filler,
            }),
        };
    }

    /**
     * Mirrors V3DutchOrderReactor._updateWithCosignerAmounts: a cosigner
     * override may only improve the order for the swapper, and the reactor
     * rejects the order outright when it does not.
     */
    private validateCosignerAmounts(): void {
        const { inputOverride, outputOverrides } = this.info.cosignerData;

        if (inputOverride.gt(this.info.input.startAmount)) {
            throw new Error(
                `InvalidCosignerInput: inputOverride ${inputOverride.toString()} exceeds startAmount ${this.info.input.startAmount.toString()}`
            );
        }

        if (outputOverrides.length !== this.info.outputs.length) {
            throw new Error(
                `InvalidCosignerOutput: ${outputOverrides.length} outputOverrides for ${this.info.outputs.length} outputs`
            );
        }

        this.info.outputs.forEach((output, idx) => {
            const override = outputOverrides[idx];
            if (!override.isZero() && override.lt(output.startAmount)) {
                throw new Error(
                    `InvalidCosignerOutput: outputOverride ${override.toString()} is below startAmount ${output.startAmount.toString()}`
                );
            }
        });
    }

    /**
     * The signed difference between the fill block's base fee and the order's
     * startingBaseFee, which the reactor uses to adjust the base amounts.
     *
     * The reactor computes this delta for every order, so whenever
     * `blockBaseFee` is supplied it is computed here too, and a delta past
     * int256 max throws as the reactor reverts. Without `blockBaseFee` it
     * returns zero for an order that opts out of gas adjustment entirely, so
     * that callers only need to supply a base fee for orders that use the
     * feature.
     */
    private gasDeltaWei(blockBaseFee?: BigNumber): BigNumber {
        if (blockBaseFee !== undefined) {
            // mirrors MathExt.sub(uint256, uint256): the reactor casts the
            // magnitude with SafeCast.toInt256, which reverts past int256 max
            return subToInt256(blockBaseFee, this.info.startingBaseFee);
        }
        const usesGasAdjustment =
            !this.info.input.adjustmentPerGweiBaseFee.isZero() ||
            this.info.outputs.some(
                (output) => !output.adjustmentPerGweiBaseFee.isZero()
            );
        if (!usesGasAdjustment) {
            return BigNumber.from(0);
        }
        throw new Error(
            "Cannot resolve a V3 order with a nonzero adjustmentPerGweiBaseFee without options.blockBaseFee"
        );
    }
}

/**
 * Mirrors V3DutchOrderReactor._computeDelta, rounding the adjustment in favor
 * of the swapper: down on a gas increase, up on a gas decrease.
 */
function computeGasDelta(
    adjustmentPerGweiBaseFee: BigNumber,
    gasDeltaWei: BigNumber
): BigNumber {
    if (!gasDeltaWei.isNegative()) {
        return mulDivDown(adjustmentPerGweiBaseFee, gasDeltaWei, ONE_GWEI);
    }
    return mulDivUp(
        adjustmentPerGweiBaseFee,
        gasDeltaWei.mul(-1),
        ONE_GWEI
    ).mul(-1);
}

/** A gas increase increases the input, bounded by maxAmount. */
function gasAdjustedInputStartAmount(
    input: V3DutchInput,
    startAmount: BigNumber,
    gasDeltaWei: BigNumber
): BigNumber {
    if (input.adjustmentPerGweiBaseFee.isZero()) {
        return startAmount;
    }
    return boundedAdd(
        startAmount,
        computeGasDelta(input.adjustmentPerGweiBaseFee, gasDeltaWei),
        BigNumber.from(0),
        input.maxAmount
    );
}

/** A gas increase decreases the output, bounded by minAmount. */
function gasAdjustedOutputStartAmount(
    output: V3DutchOutput,
    startAmount: BigNumber,
    gasDeltaWei: BigNumber
): BigNumber {
    if (output.adjustmentPerGweiBaseFee.isZero()) {
        return startAmount;
    }
    return boundedSub(
        startAmount,
        computeGasDelta(output.adjustmentPerGweiBaseFee, gasDeltaWei),
        output.minAmount,
        UINT256_MAX
    );
}

function parseSerializedOrder(serialized: string): CosignedV3DutchOrderInfo {
    const abiCoder = new ethers.utils.AbiCoder();
    const decoded = abiCoder.decode(V3_DUTCH_ORDER_ABI, serialized);
    const [
        [
            [
                reactor,
                swapper,
                nonce,
                deadline,
                additionalValidationContract,
                additionalValidationData,
            ],
            cosigner,
            startingBaseFee,
            [
                token,
                startAmount,
                [inputRelativeBlocks, relativeAmounts],
                maxAmount,
                adjustmentPerGweiBaseFee,
            ],
            outputs,
            [
                decayStartBlock,
                exclusiveFiller,
                exclusivityOverrideBps,
                inputOverride,
                outputOverrides,
            ],
            cosignature,
        ],
    ] = decoded;

    return {
        reactor,
        swapper,
        nonce,
        deadline: deadline.toNumber(),
        additionalValidationContract,
        additionalValidationData,
        cosigner,
        startingBaseFee,
        input: {
            token,
            startAmount,
            curve: {
                relativeBlocks: decodeRelativeBlocks(
                    inputRelativeBlocks,
                    relativeAmounts.length
                ),
                relativeAmounts: relativeAmounts.map((amount: BigNumber) =>
                    amount.toBigInt()
                ),
            },
            maxAmount,
            adjustmentPerGweiBaseFee,
        },
        outputs: outputs.map(
            ([
                token,
                startAmount,
                [outputRelativeBlocks, relativeAmounts],
                recipient,
                minAmount,
                adjustmentPerGweiBaseFee,
            ]: [
                    string,
                    number,
                    [BigNumber, BigNumber[]], //abiDecode automatically converts to BigNumber
                    string,
                    BigNumber,
                    BigNumber
                ]) => ({
                    token,
                    startAmount,
                    curve: {
                        relativeBlocks: decodeRelativeBlocks(
                            outputRelativeBlocks,
                            relativeAmounts.length
                        ),
                        relativeAmounts: relativeAmounts.map((amount: BigNumber) =>
                            amount.toBigInt()
                        ),
                    },
                    recipient,
                    minAmount,
                    adjustmentPerGweiBaseFee,
                })
        ),
        cosignerData: {
            decayStartBlock: decayStartBlock.toNumber(),
            exclusiveFiller,
            exclusivityOverrideBps: exclusivityOverrideBps,
            inputOverride: inputOverride,
            outputOverrides,
        },
        cosignature,
    };
}

// each relative block occupies one uint16 slot in the packed representation
const RELATIVE_BLOCK_MASK = 0xffff;

export function encodeRelativeBlocks(relativeBlocks: number[]): BigNumber {
    let packedData = BigNumber.from(0);
    for (let i = 0; i < relativeBlocks.length; i++) {
        const block = relativeBlocks[i];
        // each slot is a uint16; a larger value would silently overflow into
        // the next slot, so reject it rather than corrupt an adjacent block
        if (!Number.isInteger(block) || block < 0 || block > RELATIVE_BLOCK_MASK) {
            throw new Error(
                `relativeBlock out of uint16 range: ${block}`
            );
        }
        packedData = packedData.or(BigNumber.from(block).shl(i * 16));
    }
    return packedData;
}

function decodeRelativeBlocks(
    packedData: BigNumber,
    relativeAmountsLength: number
): number[] {
    const relativeBlocks: number[] = [];
    for (let i = 0; i < relativeAmountsLength; i++) {
        // mask to the uint16 slot before converting to a JS number: the full
        // packed value exceeds Number.MAX_SAFE_INTEGER once past ~4 points, so
        // calling toNumber() on it first would throw NUMERIC_FAULT
        const block = packedData.shr(i * 16).and(RELATIVE_BLOCK_MASK).toNumber();
        relativeBlocks.push(block);
    }
    return relativeBlocks;
}
