---
name: change-protocol
description: Required steps before adding, fixing, refactoring or removing code in a repo that has decision-protocol.config.json. Use whenever you are about to change governed code or are asked to fix a bug.
---

# Change protocol

Decisions are the source of truth. No code without a decision. The checker (`node .decision-protocol/dp.mjs check`), git hooks and CI enforce this; never skip or work around them. If the repo has no `decision-protocol.config.json`, this skill does not apply.

## Order

PRD use case (with scenarios), then ADR decision, then code.

What the system does lives in the PRD use case and changes in place. Why it is built this way lives in the ADR and is only added to. Triage every change first:

- **Behaviour change or extension of an existing feature** (a new case for the sidebar): add or edit a Given/When/Then scenario `UC-n.Sm` under the existing use case. Do not open a new ADR just because behaviour changed. Add a decision only if you also made a real design choice.
- **Design choice** (how, with trade-offs): a decision `Dn` with state `proposed`; a human accepts it. Never mark a decision `accepted` yourself; ask the user.
- **Same code as an accepted decision**: first run `node .decision-protocol/dp.mjs why <file or id>`. Add a new `Dn` to that ADR (or an `Amendments` entry) and set `amends: [ADR-NNNN.Dn]`. Open a new ADR only for a separate area. To reverse a decision, use `supersedes:` and mark the old one `superseded` with `superseded_by`.
- Code may only be tagged with, and commits may only cite, an accepted decision.

## Research before a third-party decision

When a decision depends on an outside API, library or service, do not decide from memory:

1. Read the primary sources (official docs, API reference, changelog, pricing and limits pages) for the version you will use.
2. Write `docs/research/<topic>.md` from the template: `sources`, `retrieved` date, `version`, the facts relied on, what you could not verify, and the options considered.
3. Set `external: true` and `research: [docs/research/<topic>.md]` on the decision. The checker fails without a note and warns when it is older than `researchMaxAgeDays`.
4. The reviewer checks the claims against the cited sources. The checker cannot know whether a fact is true.

## Finding the reason behind code

Before changing or questioning existing code, ask for the rationale instead of reading every ADR:
`node .decision-protocol/dp.mjs why src/path/file.ts` (or `file#symbol`, `ADR-NNNN.Dn`, `UC-n`, `UC-n.Sm`). It prints the decision, its context, the per-step reasoning, scenarios, research, and what amended it. If the answer is missing or wrong, fix the ADR; do not guess.

## Before editing code

1. Read `docs/adr/STATUS.md`, then run `why` on the file you will change. Note the id `ADR-NNNN.Dn`, its `paths` and its scenarios.
2. No decision covers it: stop and propose one. Behaviour nobody specified is not a bug.
3. Classify: `feat`, `fix`, `refactor` (no behaviour change), `test`, `perf`.
4. `fix`: write Observed, Expected (cite the accepted decision), Cause, Impact first. If Expected cannot cite a decision it is not a bug. Add a test titled `[ADR-NNNN.Dn] ...` that fails before the fix; when the bug breaks a scenario, include `[UC-n.Sm]` in the title too.
5. Protected paths (see config): get the plan approved, then write `.claude/intent.json` with `decision`, `type` and, for fix, the four fields. The gate hook denies edits without it.

## While writing

- Every exported function, class, enum or const in governed JS/TS gets `/** @adr ADR-NNNN.Dn */`. Other governed languages need an `@adr` comment in the file. Tests and exempt paths are excluded.
- A test for a scenario carries `[UC-n.Sm]` in its title. `check` prints `warn:` lines (untested scenarios, overlapping decisions, stale research); treat them as work to do, not noise.
- Run `node .decision-protocol/dp.mjs check` and the project tests, then `node .decision-protocol/dp.mjs status` and commit `STATUS.md`.

## Commit

`type(ADR-NNNN.Dn): summary`. Use `docs(no-adr)` or `chore(no-adr)` only when no governed code is touched. A `fix` body has `Observed:`, `Expected:`, `Cause:`, `Impact:` lines. When a hook rejects a commit or push, fix the cause; do not skip hooks.

## Before merge

1. Independent review: someone other than the author (a separate reviewer agent or a person, with a fresh context) reads the diff against the decision and PRD use case, not against the author's summary. Findings are fixed or answered.
2. Adversarial verification: a verifier tries to break it. Add an untagged export, cite a proposed decision, drop the fix test, run the suite on a clean checkout. Record what was tried and the result.

## Rule files

`docs/adr/`, `decision-protocol.config.json`, `.decision-protocol/`, and the CI workflow ask the user before editing. Change them only when the user asked for that in this session. Never read or commit `.env` files.
