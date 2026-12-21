# AGENTS.md

This is a component repo of [PennyWallet/Penny](https://github.com/PennyWallet/Penny), mounted at `packages/`. **All instructions live in the hub's `AGENTS.md`** (and `Constraints.md`, `ARCHITECTURE_ESSENTIALS.md`, `ROADMAP.md`). Work from a recursive clone of the hub, never from this repo alone.

Here, in short:
1. Every commit message names a `ROADMAP.md` task ID (e.g. `R5.03`). `.githooks/commit-msg` enforces it.
2. After committing here, push, then commit the submodule bump in the hub **with the `ROADMAP.md` update** (the hub's pre-commit hook enforces that).
3. Commit as the Teescom account (repo-local git config); no AI attribution in commits or PRs.
