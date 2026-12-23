# Contributing to Penny-core

Thanks for helping. This repo holds `@penny/core` and `@penny/ui`. It is one part of [Penny](https://github.com/PennyWallet/Penny), and it only builds and tests inside the hub's workspace, so **work from a clone of the hub**, not from this repo alone.

The full guide is the hub's [CONTRIBUTING.md](https://github.com/PennyWallet/Penny/blob/main/CONTRIBUTING.md). In short:

1. Fork this repo on GitHub.
2. Clone the hub with its submodules and install (Node 22.13+, pnpm 11):
   ```bash
   git clone --recurse-submodules https://github.com/PennyWallet/Penny.git
   cd Penny && pnpm install
   ```
3. In `packages/`, add your fork as a remote and create a branch.
4. Make the change, then run from the hub root: `pnpm typecheck && pnpm lint && pnpm test`.
5. Commit with the roadmap task ID from the issue in the message, e.g. `Fix the history empty state (R5.10)`. The commit hook rejects messages without one.
6. Push to your fork and open a pull request **against this repo**. Link the issue.

You don't need to touch the hub. After merging, a maintainer bumps the submodule and updates `ROADMAP.md`.

Before you start, read [`Constraints.md`](https://github.com/PennyWallet/Penny/blob/main/Constraints.md): some files and logic (signing, limits, amounts, permissions) are off-limits without a maintainer's OK.

Found a security problem? Don't open a public issue; see "Security" in the hub's guide.

By contributing you agree that your work is released under this repo's [MIT licence](LICENSE) and that you follow the [Code of Conduct](CODE_OF_CONDUCT.md).
