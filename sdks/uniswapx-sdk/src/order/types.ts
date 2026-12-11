import { SignatureLike } from "@ethersproject/bytes";
import {
  PermitBatchTransferFromData,
  PermitTransferFromData,
} from "@uniswap/permit2-sdk";
import { BigNumber } from "ethers";

export type BlockOverrides = { number?: string } | undefined;

// General interface implemented by off chain orders
export interface OffChainOrder {
  chainId: number;

  /**
   * Returns the abi encoded order
   * @return The abi encoded serialized order which can be submitted on-chain
   */
  serialize(): string;
  /**
   * Recovers the given signature, returning the address which created it
   *  * @param signature The signature to recover
   *  * @returns address The address which created the signature
   */
  getSigner(signature: SignatureLike): string;
  /**
   * Returns the data for generating the maker EIP-712 permit signature
   * @return The data for generating the maker EIP-712 permit signature
   */
  permitData(): PermitTransferFromData | PermitBatchTransferFromData;
  /**
   * Returns the order hash
   * @return The order hash which is used as a key on-chain
   */
  hash(): string;

  /**
   * Returns any block overrides to be applied when quoting the order on chain
   * @return The block overrides
   */
  get blockOverrides(): BlockOverrides;
}

export type TokenAmount = {
  readonly token: string;
  readonly amount: BigNumber;
};

export type ResolvedRelayFee = {
  readonly token: string;
  readonly amount: BigNumber;
};

export type OrderInfo = {
  reactor: string;
  swapper: string;
  nonce: BigNumber;
  deadline: number;
  additionalValidationContract: string;
  additionalValidationData: string;
};

// options to resolve an order
export type OrderResolutionOptions = {
  timestamp: number;
  filler?: string;
};

export type PriorityOrderResolutionOptions = {
  priorityFee: BigNumber;
  currentBlock?: BigNumber;
};

export type V3OrderResolutionOptions = {
  currentBlock: number;
  /**
   * The address that calls the reactor, i.e. `msg.sender` to the reactor. For
   * most fillers this is the executor contract, not the EOA that signs the
   * transaction. The reactor grants exclusive filling rights by comparing
   * `exclusiveFiller` against `msg.sender`, so for an order exclusive to an
   * executor, passing the EOA that calls it resolves with the exclusivity
   * override applied even though the reactor would not apply it. Left
   * undefined, the order is resolved for an arbitrary filler.
   */
  filler?: string;
  /**
   * The base fee of the block the order would be filled in. Required to resolve
   * orders carrying a nonzero adjustmentPerGweiBaseFee, since the reactor
   * adjusts the base amounts by the delta against the order's startingBaseFee.
   */
  blockBaseFee?: BigNumber;
};

export type DutchOutput = {
  readonly token: string;
  readonly startAmount: BigNumber;
  readonly endAmount: BigNumber;
  readonly recipient: string;
};

export type DutchOutputJSON = Omit<DutchOutput, "startAmount" | "endAmount"> & {
  startAmount: string;
  endAmount: string;
};

export type DutchInput = {
  readonly token: string;
  readonly startAmount: BigNumber;
  readonly endAmount: BigNumber;
};

export type DutchInputJSON = Omit<DutchInput, "startAmount" | "endAmount"> & {
  startAmount: string;
  endAmount: string;
};

export type CosignerData = {
  decayStartTime: number;
  decayEndTime: number;
  exclusiveFiller: string;
  exclusivityOverrideBps: BigNumber;
  inputOverride: BigNumber;
  outputOverrides: BigNumber[];
};

export type CosignerDataJSON = {
  decayStartTime: number;
  decayEndTime: number;
  exclusiveFiller: string;
  exclusivityOverrideBps: number;
  inputOverride: string;
  outputOverrides: string[];
};

export type PriorityInput = {
  readonly token: string;
  readonly amount: BigNumber;
  readonly mpsPerPriorityFeeWei: BigNumber;
};

export type PriorityOutput = PriorityInput & {
  readonly recipient: string;
};

export type PriorityInputJSON = Omit<
  PriorityInput,
  "amount" | "mpsPerPriorityFeeWei"
> & {
  amount: string;
  mpsPerPriorityFeeWei: string;
};

export type PriorityOutputJSON = PriorityInputJSON & {
  recipient: string;
};

export type V3DutchInput = {
  readonly token: string;
  readonly startAmount: BigNumber;
  readonly curve: NonlinearDutchDecay;
  readonly maxAmount: BigNumber;
  readonly adjustmentPerGweiBaseFee: BigNumber;
};

export type V3DutchInputJSON = Omit<
  V3DutchInput,
  "startAmount" | "curve" | "maxAmount" | "adjustmentPerGweiBaseFee"
> & {
  startAmount: string;
  curve: NonlinearDutchDecayJSON;
  maxAmount: string;
  adjustmentPerGweiBaseFee: string;
};

export type NonlinearDutchDecay = {
  relativeBlocks: number[];
  relativeAmounts: bigint[]; // Cannot be BigNumber because could be negative
};

export type EncodedNonlinearDutchDecay = {
  relativeBlocks: BigNumber;
  relativeAmounts: string[];
};

export type EncodedV3DutchInput = Omit<V3DutchInput, "curve"> & {
  curve: EncodedNonlinearDutchDecay;
};

export type EncodedV3DutchOutput = Omit<V3DutchOutput, "curve"> & {
  curve: EncodedNonlinearDutchDecay;
};

export type NonlinearDutchDecayJSON = {
  relativeBlocks: number[];
  relativeAmounts: string[];
};

export type V3DutchOutput = {
  readonly token: string;
  readonly startAmount: BigNumber;
  readonly curve: NonlinearDutchDecay;
  readonly recipient: string;
  readonly minAmount: BigNumber;
  readonly adjustmentPerGweiBaseFee: BigNumber;
};

export type V3DutchOutputJSON = Omit<
  V3DutchOutput,
  "startAmount" | "curve" | "minAmount" | "adjustmentPerGweiBaseFee"
> & {
  startAmount: string;
  curve: NonlinearDutchDecayJSON;
  minAmount: string;
  adjustmentPerGweiBaseFee: string;
};
