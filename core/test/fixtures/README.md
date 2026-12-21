# Recorded 402 fixtures

Real responses recorded on Stellar testnet on 2026-12-21 by the day 1 spike (hub `scripts/spike/`, ROADMAP R2.08).
**Never edit these by hand** (Constraints.md §1.2): record a new file and add it next to the old one.
Bad-input cases (wrong network, bad amount, several options) are built inside the tests from these recordings, using
the library's own `encodePaymentRequiredHeader`, so no hand-made fixture can drift from the real format.

| File | Source |
|---|---|
| `x402-v2-402.json` | `@x402/hono` 2.34 402 with `PAYMENT-REQUIRED` (0.05 USDC, `stellar:testnet`, testnet USDC SAC) |
| `x402-v2-paid-200.json` | Paid retry, settled; `PAYMENT-RESPONSE` carries the tx hash |
| `x402-v2-paid-402.json` | Paid retry rejected by the stock facilitator (`invalid_exact_stellar_payload_event_not_transfer`) |
| `mpp-charge-402.json` | `@stellar/mpp` 0.7.1 charge 402 (`WWW-Authenticate: Payment …`); MPP is P1 (D22) |
