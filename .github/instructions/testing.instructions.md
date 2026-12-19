---
description: "Use when writing or updating Node.js tests and Amplify Preview HTTP checks."
applyTo: "tests/**,**/*.test.mjs"
---

# Testing

- Use `node:test` and `node:assert/strict`. Put local unit tests in `tests/unit/` and the read-only Amplify Preview HTTP check in `tests/preview/`.
- Test observable behavior and public contracts with deterministic, synthetic fixtures. Do not send email or make production writes from tests.
- Use a real PostgreSQL database for tests that depend on database constraints, transactions, locks, concurrency, or migration state.
- Run `pnpm test`, `pnpm lint`, `pnpm format:check`, and `pnpm typecheck` locally. CI runs `pnpm test:preview` against the deployment associated with the PR head commit.
