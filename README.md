# penny-core

This repo holds `@penny/core` (payment pipeline, the x402 and MPP adapters, `decide()`, signer, pairing, receipts, data models) and `@penny/ui` (shared React components).

It is one of the component repos of **[Penny](https://github.com/PennyWallet/Penny)**, a wallet that pays HTTP 402 requests (x402 and MPP) on **Stellar testnet** in USDC. It's mounted as a git submodule at `packages/` in the hub, and it **is not meant to be built on its own**: it depends on sibling workspace packages, the hub's `pnpm-workspace.yaml`, its lockfile and its TypeScript and ESLint config.

## Work on it

```bash
git clone --recurse-submodules https://github.com/PennyWallet/Penny.git
cd Penny
pnpm install
pnpm --filter @penny/core test
```

## Rules

Docs, the task list (`ROADMAP.md`) and all agent and contributor rules live in the hub: read its `AGENTS.md`, `Constraints.md` and `ROADMAP.md` before changing anything here. Commit messages in this repo must name a roadmap task ID such as `R3.08` (enforced by `.githooks/commit-msg`). Then bump the submodule in the hub in a commit that updates `ROADMAP.md`.

Testnet only. Never commit secrets.

## Licence

MIT, see [LICENSE](LICENSE). Contributing: [CONTRIBUTING.md](CONTRIBUTING.md).
