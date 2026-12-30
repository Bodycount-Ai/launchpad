// Adapted from MeteoraAg/dynamic-bonding-curve-sdk tests/utils/tokenBadgeFlow.ts (MIT licence).
// On mainnet the DAMM v2 migration config already exists; a local Solana bank needs one made.
import {
  AccountRole,
  generateKeyPairSigner,
  getAddressEncoder,
  getBytesEncoder,
  getNullableEncoder,
  getProgramDerivedAddress,
  getStructEncoder,
  getU128Encoder,
  getU16Encoder,
  getU32Encoder,
  getU64Decoder,
  getU64Encoder,
  getU8Encoder,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import type { LiteSVM } from "litesvm";
import {
  ActivationType,
  CollectFeeMode,
  DAMM_V2_PROGRAM_ID,
  DammV2BaseFeeMode,
  deriveDbcPoolAuthority,
  findOperatorPda,
  MAX_SQRT_PRICE,
  MIN_SQRT_PRICE,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import { sendInstructions } from "./bank";

enum DammV2OperatorPermission {
  CreateConfigKey,
}
enum DammV2ConfigPermission {
  CreatePoolWithoutMintValidation,
}

async function deriveDammV2EventAuthority(): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: DAMM_V2_PROGRAM_ID,
    seeds: ["__event_authority"],
  });
  return pda;
}

const DAMM_V2_CREATE_OPERATOR_ACCOUNT_DISCRIMINATOR = new Uint8Array([
  221, 64, 246, 149, 240, 153, 229, 163,
]);
const DAMM_V2_CREATE_CONFIG_DISCRIMINATOR = new Uint8Array([201, 207, 243, 114, 75, 111, 47, 189]);

const dammV2CreateOperatorAccountEncoder = getStructEncoder([
  ["discriminator", getBytesEncoder()],
  ["permission", getU128Encoder()],
]);

// BaseFeeParameters.data is 27 raw bytes holding a BorshFeeTimeScheduler.
const dammV2CreateConfigEncoder = getStructEncoder([
  ["discriminator", getBytesEncoder()],
  ["index", getU64Encoder()],
  [
    "poolFees",
    getStructEncoder([
      [
        "baseFee",
        getStructEncoder([
          ["cliffFeeNumerator", getU64Encoder()],
          ["numberOfPeriod", getU16Encoder()],
          ["periodFrequency", getU64Encoder()],
          ["reductionFactor", getU64Encoder()],
          ["baseFeeMode", getU8Encoder()],
        ]),
      ],
      ["compoundingFeeBps", getU16Encoder()],
      ["padding", getU8Encoder()],
      [
        "dynamicFee",
        getNullableEncoder(
          getStructEncoder([
            ["binStep", getU16Encoder()],
            ["binStepU128", getU128Encoder()],
            ["filterPeriod", getU16Encoder()],
            ["decayPeriod", getU16Encoder()],
            ["reductionFactor", getU16Encoder()],
            ["maxVolatilityAccumulator", getU32Encoder()],
            ["variableFeeControl", getU32Encoder()],
          ]),
        ),
      ],
    ]),
  ],
  ["sqrtMinPrice", getU128Encoder()],
  ["sqrtMaxPrice", getU128Encoder()],
  ["vaultConfigKey", getAddressEncoder()],
  ["poolCreatorAuthority", getAddressEncoder()],
  ["activationType", getU8Encoder()],
  ["collectFeeMode", getU8Encoder()],
  ["permission", getU128Encoder()],
]);
export async function createDammV2MigrationConfig(
  svm: LiteSVM,
  admin: KeyPairSigner,
  feeBps = 100,
): Promise<Address> {
  const [[operatorPda], eventAuthority, poolCreatorAuthority] = await Promise.all([
    findOperatorPda({ whitelistedAddress: admin.address }, { programAddress: DAMM_V2_PROGRAM_ID }),
    deriveDammV2EventAuthority(),
    deriveDbcPoolAuthority(),
  ]);
  const index = getU64Decoder().decode(
    getAddressEncoder().encode((await generateKeyPairSigner()).address),
  );
  const [config] = await getProgramDerivedAddress({
    programAddress: DAMM_V2_PROGRAM_ID,
    seeds: ["config", getU64Encoder().encode(index)],
  });
  const signerPayerAccounts = [
    {
      address: admin.address,
      role: AccountRole.READONLY_SIGNER,
      signer: admin,
    },
    {
      address: admin.address,
      role: AccountRole.WRITABLE_SIGNER,
      signer: admin,
    },
    { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    { address: eventAuthority, role: AccountRole.READONLY },
    { address: DAMM_V2_PROGRAM_ID, role: AccountRole.READONLY },
  ] as const;
  const createOperatorAccount: Instruction = {
    programAddress: DAMM_V2_PROGRAM_ID,
    accounts: [
      { address: operatorPda, role: AccountRole.WRITABLE },
      { address: admin.address, role: AccountRole.READONLY },
      ...signerPayerAccounts,
    ],
    data: dammV2CreateOperatorAccountEncoder.encode({
      discriminator: DAMM_V2_CREATE_OPERATOR_ACCOUNT_DISCRIMINATOR,
      permission: 1n << BigInt(DammV2OperatorPermission.CreateConfigKey),
    }),
  };
  const createConfig: Instruction = {
    programAddress: DAMM_V2_PROGRAM_ID,
    accounts: [
      { address: config, role: AccountRole.WRITABLE },
      { address: operatorPda, role: AccountRole.READONLY },
      ...signerPayerAccounts,
    ],
    data: dammV2CreateConfigEncoder.encode({
      discriminator: DAMM_V2_CREATE_CONFIG_DISCRIMINATOR,
      index,
      poolFees: {
        baseFee: {
          cliffFeeNumerator: BigInt(feeBps) * 100_000n,
          numberOfPeriod: 0,
          periodFrequency: 0n,
          reductionFactor: 0n,
          baseFeeMode: DammV2BaseFeeMode.FeeTimeSchedulerLinear,
        },
        compoundingFeeBps: 0,
        padding: 0,
        dynamicFee: null,
      },
      sqrtMinPrice: MIN_SQRT_PRICE,
      sqrtMaxPrice: MAX_SQRT_PRICE,
      vaultConfigKey: SYSTEM_PROGRAM_ADDRESS,
      poolCreatorAuthority,
      activationType: ActivationType.Timestamp,
      collectFeeMode: CollectFeeMode.QuoteToken,
      permission: 1n << BigInt(DammV2ConfigPermission.CreatePoolWithoutMintValidation),
    }),
  };

  await sendInstructions(svm, [createOperatorAccount], admin);
  await sendInstructions(svm, [createConfig], admin);

  return config;
}
