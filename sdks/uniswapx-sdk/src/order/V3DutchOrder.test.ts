import { expect } from "chai";
import { BigNumber, ethers } from "ethers";

import { getEndAmount } from "../utils/dutchBlockDecay";

import { CosignedV3DutchOrder, CosignedV3DutchOrderInfo, encodeRelativeBlocks, UnsignedV3DutchOrder, UnsignedV3DutchOrderInfoJSON } from "./V3DutchOrder";

const TIME= 1725379823;
const BLOCK_NUMBER = 20671221;
const RAW_AMOUNT = BigNumber.from("2121000");
const INPUT_TOKEN = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const OUTPUT_TOKEN = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const CHAIN_ID = 1;

const COSIGNER_DATA_WITH_OVERRIDES = {
    decayStartBlock: BLOCK_NUMBER,
    exclusiveFiller: ethers.constants.AddressZero,
    exclusivityOverrideBps: BigNumber.from(0),
    inputOverride: RAW_AMOUNT,
    outputOverrides: [RAW_AMOUNT.mul(102).div(100)],
};

const COSIGNER_DATA_WITHOUT_OVERRIDES = {
    decayStartBlock: BLOCK_NUMBER,
    exclusiveFiller: ethers.constants.AddressZero,
    exclusivityOverrideBps: BigNumber.from(0),
    inputOverride: BigNumber.from(0),
    outputOverrides: [BigNumber.from(0)],
};

describe("V3DutchOrder", () => {
    const getFullOrderInfo = ( data: Partial<CosignedV3DutchOrderInfo>): CosignedV3DutchOrderInfo => {
        return Object.assign(
            {
                reactor: ethers.constants.AddressZero,
                swapper: ethers.constants.AddressZero,
                nonce: BigNumber.from(21),
                deadline: TIME + 1000,
                additionalValidationContract: ethers.constants.AddressZero,
                additionalValidationData: "0x",
                cosigner: ethers.constants.AddressZero,
                startingBaseFee: BigNumber.from(0),
                cosignerData: COSIGNER_DATA_WITH_OVERRIDES,
                input: {
                    token: INPUT_TOKEN,
                    startAmount: RAW_AMOUNT,
                    curve: {
                        relativeBlocks: [],
                        relativeAmounts: [],
                    },
                    maxAmount: RAW_AMOUNT, //we don't want input to change, we're testing for decaying output
                    adjustmentPerGweiBaseFee: BigNumber.from(0),
                },
                outputs: [
                    {
                        token: OUTPUT_TOKEN,
                        startAmount: RAW_AMOUNT,
                        curve: {
                            relativeBlocks: [1,2,3,4],
                            relativeAmounts: [BigInt(1), BigInt(2), BigInt(3), BigInt(4)], // 1e-18, 2e-18, 3e-18, 4e-18
                        },
                        recipient: ethers.constants.AddressZero,
                        minAmount: RAW_AMOUNT.sub(4),
                        adjustmentPerGweiBaseFee: BigNumber.from(0),
                    },
                ],
                cosignature: "0x",
                },
                data
            );
    };

    const getFullOrderInfoWithoutOverrides: CosignedV3DutchOrderInfo = {
        ...getFullOrderInfo({}),
        cosignerData: COSIGNER_DATA_WITHOUT_OVERRIDES,
    }

    it("Parses a serialized v3 order", () => {
        const orderInfo = getFullOrderInfo({});
        const order = new CosignedV3DutchOrder(orderInfo, CHAIN_ID);
        const seralized = order.serialize();
        const parsed = CosignedV3DutchOrder.parse(seralized, CHAIN_ID);
        expect(parsed.info).to.deep.eq(orderInfo);
    });

    it("UnsignedV3DutchOrder.serialize() encodes each output's own relativeBlocks, not the input's", () => {
        const orderInfo = getFullOrderInfo({
            input: {
                token: INPUT_TOKEN,
                startAmount: RAW_AMOUNT,
                curve: {
                    relativeBlocks: [1, 2, 3, 4],
                    relativeAmounts: [BigInt(1), BigInt(2), BigInt(3), BigInt(4)],
                },
                maxAmount: RAW_AMOUNT,
                adjustmentPerGweiBaseFee: BigNumber.from(0),
            },
            outputs: [
                {
                    token: OUTPUT_TOKEN,
                    startAmount: RAW_AMOUNT,
                    curve: {
                        // deliberately different from the input curve above, so the
                        // bug (input's blocks bleeding into every output) is visible
                        relativeBlocks: [5, 10, 15, 20],
                        relativeAmounts: [BigInt(1), BigInt(2), BigInt(3), BigInt(4)],
                    },
                    recipient: ethers.constants.AddressZero,
                    minAmount: RAW_AMOUNT.sub(4),
                    adjustmentPerGweiBaseFee: BigNumber.from(0),
                },
            ],
        });
        // UnsignedV3DutchOrder specifically: both existing round-trip tests above
        // construct a CosignedV3DutchOrder, whose serialize() already encodes each
        // output's own relativeBlocks correctly, so they never exercised this bug.
        const order = new UnsignedV3DutchOrder(orderInfo, CHAIN_ID);
        const serialized = order.serialize();
        const parsed = UnsignedV3DutchOrder.parse(serialized, CHAIN_ID);
        expect(parsed.info.input.curve.relativeBlocks).to.deep.eq([1, 2, 3, 4]);
        expect(parsed.info.outputs[0].curve.relativeBlocks).to.deep.eq([5, 10, 15, 20]);
    });

    it("Parses a serialized v3 order with negative relativeAmounts", () => {
        const orderInfo = getFullOrderInfo({
            outputs: [
                {
                    token: OUTPUT_TOKEN,
                    startAmount: RAW_AMOUNT,
                    curve: {
                        relativeBlocks: [1,2,3,4],
                        relativeAmounts: [BigInt(-1), BigInt(-2), BigInt(-3), BigInt(-4)],
                    },
                    recipient: ethers.constants.AddressZero,
                    minAmount: BigNumber.from(0),
                    adjustmentPerGweiBaseFee: BigNumber.from(0),
                },
            ],
        });
        const order = new CosignedV3DutchOrder(orderInfo, CHAIN_ID);
        const seralized = order.serialize();
        const parsed = CosignedV3DutchOrder.parse(seralized, CHAIN_ID);
        expect(parsed.info).to.deep.eq(orderInfo);
    });

    it("parses inner v3 order with no cosigner overrides, both input and output curves", () => {
        const orderInfoJSON : UnsignedV3DutchOrderInfoJSON = {
            ...getFullOrderInfo({}),
            nonce: "21",
            startingBaseFee: "0",
            input: {
                token: INPUT_TOKEN,
                startAmount: "1000000",
                curve: {
                    relativeBlocks: [1,2,3,4],
                    relativeAmounts: ["1", "2", "3", "4"],
                },
                maxAmount: "1000001",
                adjustmentPerGweiBaseFee: "0",
            },
            outputs: [
                {
                    token: OUTPUT_TOKEN,
                    startAmount: "1000000",
                    curve: {
                        relativeBlocks: [1,2,3,4],
                        relativeAmounts: ["1", "2", "3", "4"],
                    },
                    recipient: ethers.constants.AddressZero,
                    minAmount: "1000000",
                    adjustmentPerGweiBaseFee: "0",
                },
            ],
        };
        const order = UnsignedV3DutchOrder.fromJSON(orderInfoJSON, CHAIN_ID);
        expect(order.info.input.startAmount.toString()).to.equal("1000000");
        expect(order.info.outputs[0].startAmount.toString()).to.eq("1000000");
    });

    it("valid signature over inner order", async () => {
        const fullOrderInfo = getFullOrderInfo({});
        const order = new UnsignedV3DutchOrder(fullOrderInfo, 1);
        const wallet = ethers.Wallet.createRandom();
    
        const { domain, types, values } = order.permitData();
        const signature = await wallet._signTypedData(domain, types, values);
        expect(order.getSigner(signature)).equal(await wallet.getAddress());
        const fullOrder = CosignedV3DutchOrder.fromUnsignedOrder(
          order,
          fullOrderInfo.cosignerData,
          fullOrderInfo.cosignature
        );
        expect(fullOrder.getSigner(signature)).equal(await wallet.getAddress());
      });

      it("validates cosignature over (hash || cosignerData)", async () => {
        const wallet = ethers.Wallet.createRandom();
        const orderInfo = getFullOrderInfo({
          cosigner: await wallet.getAddress(),
        });
        const order = new UnsignedV3DutchOrder(orderInfo, 1);
        const fullOrderHash = order.cosignatureHash(orderInfo.cosignerData);
        const cosignature = ethers.utils.joinSignature(
            wallet._signingKey().signDigest(fullOrderHash)
        );
        const signedOrder = CosignedV3DutchOrder.fromUnsignedOrder(
          order,
          COSIGNER_DATA_WITH_OVERRIDES,
          cosignature
        );
    
        expect(signedOrder.recoverCosigner()).equal(await wallet.getAddress());
      });

    describe("resolve DutchV3 orders", () => {
        it("resolves before decayStartBlock", () => {
            const order = new CosignedV3DutchOrder(getFullOrderInfo({}), CHAIN_ID);
            const resolved = order.resolve({
                currentBlock: BLOCK_NUMBER - 1, //no decay yet
            });
            expect(resolved.input.token).eq(order.info.input.token);
            expect(resolved.input.amount).eq(order.info.cosignerData.inputOverride);
            expect(resolved.outputs[0].token).eq(order.info.outputs[0].token);
            expect(resolved.outputs[0].amount).eq(
              order.info.cosignerData.outputOverrides[0]
            );
        });

        it("resolves with original value when overrides==0", () => {
            const order = new CosignedV3DutchOrder(
                getFullOrderInfo({
                    cosignerData: COSIGNER_DATA_WITHOUT_OVERRIDES,
                }),
                CHAIN_ID
            );
            const resolved = order.resolve({
                currentBlock: BLOCK_NUMBER - 1, //no decay yet
            });
            expect(resolved.input.token).eq(order.info.input.token);
            expect(resolved.input.amount).eq(order.info.input.startAmount);
            expect(resolved.outputs[0].token).eq(order.info.outputs[0].token);
            expect(resolved.outputs[0].amount).eq(order.info.outputs[0].startAmount);
        });

        it("resolves at decayStartBlock", () => {
            const order = new CosignedV3DutchOrder(getFullOrderInfo({}), CHAIN_ID);
            const resolved = order.resolve({
                currentBlock: BLOCK_NUMBER,
            });
            expect(resolved.input.token).eq(order.info.input.token);
            expect(resolved.input.amount).eq(order.info.cosignerData.inputOverride);
            expect(resolved.outputs.length).eq(1);
            expect(resolved.outputs[0].token).eq(order.info.outputs[0].token);
            expect(resolved.outputs[0].amount).eq(order.info.cosignerData.outputOverrides[0]);
        });

        it("resolves at last decay block without overrides", () => {
            const order = new CosignedV3DutchOrder(getFullOrderInfoWithoutOverrides, CHAIN_ID);
            const relativeBlocks = order.info.outputs[0].curve.relativeBlocks;
            const resolved = order.resolve({
                currentBlock: BLOCK_NUMBER + relativeBlocks[relativeBlocks.length - 1],
            });
            expect(resolved.input.token).eq(order.info.input.token);
            expect(resolved.outputs[0].token).eq(order.info.outputs[0].token);
            const endAmount = getEndAmount({
                decayStartBlock: BLOCK_NUMBER,
                startAmount: order.info.outputs[0].startAmount,
                relativeBlocks: order.info.outputs[0].curve.relativeBlocks,
                relativeAmounts: order.info.outputs[0].curve.relativeAmounts,
            });
            expect(resolved.outputs[0].amount.toNumber()).eq(endAmount.toNumber());
        });

        it("resolves after last decay without overrides", () => {
            const order = new CosignedV3DutchOrder(getFullOrderInfoWithoutOverrides, CHAIN_ID);
            const resolved = order.resolve({
                currentBlock: BLOCK_NUMBER + 42,
            });
            expect(resolved.input.token).eq(order.info.input.token);
            expect(resolved.outputs[0].token).eq(order.info.outputs[0].token);
            const endAmount = getEndAmount({
                decayStartBlock: BLOCK_NUMBER,
                startAmount: order.info.outputs[0].startAmount,
                relativeBlocks: order.info.outputs[0].curve.relativeBlocks,
                relativeAmounts: order.info.outputs[0].curve.relativeAmounts,
            });
            expect(resolved.outputs[0].amount.toNumber()).eq(endAmount.toNumber()); //deep eq on bignumber failed
        });
        //TODO: resolves for overrides
        it("resolves when filler has exclusivity: Before Decay Start", () => {
            const exclusiveFiller = ethers.Wallet.createRandom().address;
            const order = new CosignedV3DutchOrder(
                getFullOrderInfo({
                    cosignerData: {
                        ...COSIGNER_DATA_WITH_OVERRIDES,
                        exclusiveFiller,
                    },
                }),
                CHAIN_ID
            );
            const resolved = order.resolve({
                currentBlock: BLOCK_NUMBER - 1,
                filler: exclusiveFiller,
            });
            expect(resolved.input.token).eq(order.info.input.token);
            expect(resolved.input.amount).eq(order.info.cosignerData.inputOverride);
            expect(resolved.outputs.length).eq(1);
            expect(resolved.outputs[0].token).eq(order.info.outputs[0].token);
            expect(resolved.outputs[0].amount).eq(order.info.cosignerData.outputOverrides[0]);
        });

        // The reactor bounds the decayed input to the signed maxAmount and the
        // decayed output to the signed minAmount. Resolving without those
        // bounds reports economics inverted from the ones the reactor settles
        // with, which would drain a filler that priced the order locally.
        it("bounds a curve that resolves across maxAmount and minAmount", () => {
            const DRAIN_AMOUNT = BigNumber.from(1_000_000);
            const order = new CosignedV3DutchOrder(
                getFullOrderInfo({
                    cosignerData: COSIGNER_DATA_WITHOUT_OVERRIDES,
                    input: {
                        token: INPUT_TOKEN,
                        startAmount: BigNumber.from(1),
                        curve: {
                            relativeBlocks: [1],
                            relativeAmounts: [BigInt(-999_999)],
                        },
                        maxAmount: BigNumber.from(1),
                        adjustmentPerGweiBaseFee: BigNumber.from(0),
                    },
                    outputs: [
                        {
                            token: OUTPUT_TOKEN,
                            startAmount: DRAIN_AMOUNT,
                            curve: {
                                relativeBlocks: [1],
                                relativeAmounts: [BigInt(999_999)],
                            },
                            recipient: ethers.constants.AddressZero,
                            minAmount: DRAIN_AMOUNT,
                            adjustmentPerGweiBaseFee: BigNumber.from(0),
                        },
                    ],
                }),
                CHAIN_ID
            );
            const resolved = order.resolve({ currentBlock: BLOCK_NUMBER + 1 });
            expect(resolved.input.amount.toString()).eq("1");
            expect(resolved.outputs[0].amount.toString()).eq(
                DRAIN_AMOUNT.toString()
            );
        });

        // The reactor adjusts the base amounts by the base fee delta before
        // decaying, so an order can move its amounts with an empty curve.
        it("applies the base fee adjustment to an empty curve", () => {
            const DRAIN_AMOUNT = BigNumber.from(1_000_000);
            const ONE_GWEI = BigNumber.from(10).pow(9);
            const order = new CosignedV3DutchOrder(
                getFullOrderInfo({
                    startingBaseFee: ONE_GWEI.mul(2),
                    cosignerData: COSIGNER_DATA_WITHOUT_OVERRIDES,
                    input: {
                        token: INPUT_TOKEN,
                        startAmount: BigNumber.from(1),
                        curve: { relativeBlocks: [], relativeAmounts: [] },
                        maxAmount: BigNumber.from(1),
                        adjustmentPerGweiBaseFee: BigNumber.from(0),
                    },
                    outputs: [
                        {
                            token: OUTPUT_TOKEN,
                            startAmount: BigNumber.from(1),
                            curve: { relativeBlocks: [], relativeAmounts: [] },
                            recipient: ethers.constants.AddressZero,
                            minAmount: BigNumber.from(1),
                            adjustmentPerGweiBaseFee: DRAIN_AMOUNT.sub(1),
                        },
                    ],
                }),
                CHAIN_ID
            );
            const resolved = order.resolve({
                currentBlock: BLOCK_NUMBER + 1,
                blockBaseFee: ONE_GWEI,
            });
            expect(resolved.input.amount.toString()).eq("1");
            expect(resolved.outputs[0].amount.toString()).eq(
                DRAIN_AMOUNT.toString()
            );
        });

        it("throws rather than ignoring a base fee adjustment it cannot apply", () => {
            const order = new CosignedV3DutchOrder(
                getFullOrderInfo({
                    outputs: [
                        {
                            ...getFullOrderInfo({}).outputs[0],
                            adjustmentPerGweiBaseFee: BigNumber.from(1),
                        },
                    ],
                }),
                CHAIN_ID
            );
            expect(() => order.resolve({ currentBlock: BLOCK_NUMBER })).to.throw(
                "options.blockBaseFee"
            );
        });

        // The reactor computes block.basefee - startingBaseFee for every order,
        // so a delta past int256 max reverts even when no adjustment applies.
        it("throws on a base fee delta past int256 max even without an adjustment", () => {
            const INT256_MAX = ethers.constants.MaxInt256;
            const order = new CosignedV3DutchOrder(
                getFullOrderInfo({
                    startingBaseFee: INT256_MAX.add(2),
                }),
                CHAIN_ID
            );
            expect(() =>
                order.resolve({
                    currentBlock: BLOCK_NUMBER,
                    blockBaseFee: BigNumber.from(1),
                })
            ).to.throw("SafeCast: int256 overflow");
            // the delta sits exactly at int256 max, which the reactor accepts
            expect(() =>
                order.resolve({
                    currentBlock: BLOCK_NUMBER,
                    blockBaseFee: BigNumber.from(2),
                })
            ).not.to.throw();
        });

        it("still resolves an unadjusted order without a base fee", () => {
            const order = new CosignedV3DutchOrder(
                getFullOrderInfo({
                    startingBaseFee: ethers.constants.MaxInt256.add(2),
                }),
                CHAIN_ID
            );
            expect(() => order.resolve({ currentBlock: BLOCK_NUMBER })).not.to.throw();
        });

        // The reactor scales outputs by exclusivityOverrideBps for any filler
        // without exclusive rights, so a filler that resolved the order without
        // the override would pay more than it was shown.
        describe("exclusivity override", () => {
            const exclusiveFiller = ethers.Wallet.createRandom().address;
            const otherFiller = ethers.Wallet.createRandom().address;

            const exclusiveOrder = (exclusivityOverrideBps: number) =>
                new CosignedV3DutchOrder(
                    getFullOrderInfo({
                        cosignerData: {
                            ...COSIGNER_DATA_WITH_OVERRIDES,
                            exclusiveFiller,
                            exclusivityOverrideBps: BigNumber.from(
                                exclusivityOverrideBps
                            ),
                        },
                    }),
                    CHAIN_ID
                );

            it("scales outputs for a non-exclusive filler inside the window", () => {
                const order = exclusiveOrder(100); // 1%
                const resolved = order.resolve({
                    currentBlock: BLOCK_NUMBER - 1,
                    filler: otherFiller,
                });
                // 2163420 * 10100 / 10000 rounds up to 2185055
                expect(resolved.outputs[0].amount.toString()).eq("2185055");
                // the input is never scaled by the override
                expect(resolved.input.amount).eq(
                    order.info.cosignerData.inputOverride
                );
            });

            it("does not scale outputs for the exclusive filler", () => {
                const order = exclusiveOrder(100);
                const resolved = order.resolve({
                    currentBlock: BLOCK_NUMBER - 1,
                    filler: exclusiveFiller,
                });
                expect(resolved.outputs[0].amount).eq(
                    order.info.cosignerData.outputOverrides[0]
                );
            });

            it("does not scale outputs once the exclusivity window has passed", () => {
                const order = exclusiveOrder(100);
                const currentBlock = BLOCK_NUMBER + 1;
                expect(
                    order
                        .resolve({ currentBlock, filler: otherFiller })
                        .outputs[0].amount.toString()
                ).eq(
                    order
                        .resolve({ currentBlock, filler: exclusiveFiller })
                        .outputs[0].amount.toString()
                );
            });

            it("resolves for an arbitrary filler when none is given", () => {
                const order = exclusiveOrder(100);
                expect(
                    order
                        .resolve({ currentBlock: BLOCK_NUMBER - 1 })
                        .outputs[0].amount.toString()
                ).eq("2185055");
            });

            it("throws for a strictly exclusive order it cannot fill", () => {
                const order = exclusiveOrder(0);
                expect(() =>
                    order.resolve({
                        currentBlock: BLOCK_NUMBER - 1,
                        filler: otherFiller,
                    })
                ).to.throw("NoExclusiveOverride");
            });
        });

        // The reactor rejects an override that worsens the order for the
        // swapper, so resolving one would report amounts it never settles.
        describe("cosigner amount validation", () => {
            it("throws when the input override exceeds the signed startAmount", () => {
                const order = new CosignedV3DutchOrder(
                    getFullOrderInfo({
                        cosignerData: {
                            ...COSIGNER_DATA_WITH_OVERRIDES,
                            inputOverride: RAW_AMOUNT.add(1),
                        },
                    }),
                    CHAIN_ID
                );
                expect(() =>
                    order.resolve({ currentBlock: BLOCK_NUMBER })
                ).to.throw("InvalidCosignerInput");
            });

            it("throws when an output override is below the signed startAmount", () => {
                const order = new CosignedV3DutchOrder(
                    getFullOrderInfo({
                        cosignerData: {
                            ...COSIGNER_DATA_WITH_OVERRIDES,
                            outputOverrides: [RAW_AMOUNT.sub(1)],
                        },
                    }),
                    CHAIN_ID
                );
                expect(() =>
                    order.resolve({ currentBlock: BLOCK_NUMBER })
                ).to.throw("InvalidCosignerOutput");
            });

            it("throws when outputOverrides does not cover every output", () => {
                const order = new CosignedV3DutchOrder(
                    getFullOrderInfo({
                        cosignerData: {
                            ...COSIGNER_DATA_WITH_OVERRIDES,
                            outputOverrides: [],
                        },
                    }),
                    CHAIN_ID
                );
                expect(() =>
                    order.resolve({ currentBlock: BLOCK_NUMBER })
                ).to.throw("InvalidCosignerOutput");
            });
        });
    });

    // relativeBlocks are packed one uint16 per slot. Both directions of that
    // packing had range bugs: encoding a value above uint16 silently overwrote
    // the neighbouring slot, and decoding called toNumber() on the whole packed
    // value before masking, which overflows the JS safe integer range.
    describe("relativeBlocks packing", () => {
        it("rejects a relativeBlock that does not fit in a uint16", () => {
            // 65536 would shift into the next slot and silently replace it
            expect(() => encodeRelativeBlocks([65536, 5])).to.throw(
                "out of uint16 range"
            );
        });

        it("accepts the largest valid uint16", () => {
            expect(encodeRelativeBlocks([65535]).toString()).to.eq("65535");
        });

        it("round-trips a full 16-point curve", () => {
            const relativeBlocks = Array.from(
                { length: 16 },
                (_, i) => (i + 1) * 4
            );
            const relativeAmounts = relativeBlocks.map((_, i) => BigInt(i + 1));
            const orderInfo = getFullOrderInfo({
                cosignerData: COSIGNER_DATA_WITHOUT_OVERRIDES,
                outputs: [
                    {
                        token: OUTPUT_TOKEN,
                        startAmount: RAW_AMOUNT,
                        curve: { relativeBlocks, relativeAmounts },
                        recipient: ethers.constants.AddressZero,
                        minAmount: RAW_AMOUNT.sub(16),
                        adjustmentPerGweiBaseFee: BigNumber.from(0),
                    },
                ],
            });
            const order = new CosignedV3DutchOrder(orderInfo, CHAIN_ID);
            const parsed = CosignedV3DutchOrder.parse(
                order.serialize(),
                CHAIN_ID
            );
            expect(parsed.info.outputs[0].curve.relativeBlocks).to.deep.eq(
                relativeBlocks
            );
        });
    });
});
