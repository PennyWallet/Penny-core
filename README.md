# penny-core

The shared code behind [Penny](https://github.com/PennyWallet/Penny), a wallet that pays HTTP 402 Payment Required requests (x402 and MPP) in USDC on Stellar testnet. The web app, the extension and the `stellar-pay` command line are thin screens over this repo.

| Package                 | What it holds                                                                                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@penny/core` (`core/`) | Reading a 402, deciding whether to pay, signing, receipts, pairing, and the smart-account wallet. No browser or Node code: each app passes in its own `Platform` |
| `@penny/ui` (`ui/`)     | Shared React components: the approval sheet, amounts, daily-limit meter, pairing code, receipt rows, testnet banner                                              |

## What happens to a payment

`createPenny().fetch(url)` is the only way in:

1. Read the 402, and check the network and the asset (by its contract ID).
2. Decide whether to pay, ask or refuse. `decide()` is a pure function.
3. Reserve the amount and save a receipt, one payment at a time per device.
4. Sign once, with the device's own key.
5. Send the signed payment, and resend the same one if needed. It never signs a second time for one request.
6. Record the result. With no clear answer, it looks the payment up on-chain.

## Which limits are on-chain

| Limit                                                                                                 | Where                                                                                         |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Daily limit per device                                                                                | On-chain, by OpenZeppelin's spending-limit policy                                             |
| Approved sellers, for a terminal that asked for them when pairing: they share the daily limit equally | On-chain, by our own policy (`contracts/site-budget`) alone, which standard x402 shops accept |
| Auto-pay up to 0.10 USDC, 1 USDC per site per day, trusted sites, asking again within 10 s            | In this code, not on-chain                                                                    |

## Where things are (`core/src`)

| Folder                             | Job                                                                         |
| ---------------------------------- | --------------------------------------------------------------------------- |
| `protocols/`                       | x402 and MPP: reading prices, building payments with the official libraries |
| `decide/`, `money/`                | The pay, ask or refuse rules, and exact amounts (never floats)              |
| `pipeline/`, `queue/`, `receipts/` | The steps above                                                             |
| `signing/`, `wallet/`, `pairing/`  | Device keys, the smart account, adding and removing devices, recovery       |
| `storage/`, `config/`              | Local storage, and the checked settings                                     |

Apps import only from `@penny/core` itself, never from a folder inside it. More: [architecture](https://github.com/PennyWallet/Penny/blob/main/ARCHITECTURE.md), [how data moves](https://github.com/PennyWallet/Penny/blob/main/FLOW.md).

## Working on it

This repo is a git submodule of the hub, mounted at `packages/`. It can't be built on its own: it needs the hub's workspace, lockfile and settings.

```bash
git clone --recurse-submodules https://github.com/PennyWallet/Penny.git
cd Penny
pnpm install
pnpm run setup   # testnet accounts and .env, a minute or two
pnpm demo        # shops on :8787, web app on :5173, and the extension build
```

Tests: `pnpm --filter @penny/core test` and `pnpm --filter @penny/ui test`. They never use the network.

Before you open a pull request, run `pnpm typecheck && pnpm lint && pnpm test` in the hub. Commit messages here must name a [roadmap](https://github.com/PennyWallet/Penny/blob/main/ROADMAP.md) task ID, such as `R3.08`. The rules for people and AI agents are in the hub: [CONTRIBUTING](https://github.com/PennyWallet/Penny/blob/main/CONTRIBUTING.md), [AGENTS](https://github.com/PennyWallet/Penny/blob/main/AGENTS.md) and [Constraints](https://github.com/PennyWallet/Penny/blob/main/Constraints.md).

Penny is testnet only and unaudited. Never commit secrets.

## Licence

MIT, see [LICENSE](LICENSE).
