# Solana programs for local tests

Copied unchanged from `MeteoraAg/dynamic-bonding-curve-sdk` (commit ac72f07, 2026-12-29),
`packages/dynamic-bonding-curve/tests/fixtures/` (MIT licence). The same Dynamic Bonding Curve
binary also ships in `MeteoraAg/meteora-invent` `studio/src/tests/artifacts/`.

| File                     | Program                       | sha256                                                           |
| ------------------------ | ----------------------------- | ---------------------------------------------------------------- |
| dynamic_bonding_curve.so | Meteora Dynamic Bonding Curve | 85f43457764052cb243060c3c6eed131861cf89419b121a2ea5a6f6009b52c7e |
| cp_amm.so                | Meteora DAMM v2               | 586ed1f98c38db6cc4f3f03382575a2ae82671c0532a29aeddd8aa77c56924c9 |
| metaplex.so              | Metaplex Token Metadata       | 28d1fcad13c77e5c976289a6983d1258309af4a9762cf50aef80b5537732e87f |

They run only inside LiteSVM in the test suite. Nothing here is deployed.
