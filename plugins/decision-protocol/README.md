# decision-protocol

A Claude Code plugin that makes decisions the source of truth for a codebase.

Flow: PRD use case with Given/When/Then scenarios (what, edited in place), then ADR decision (why this way, only added to) (`proposed`; a human accepts it), then code tagged `@adr ADR-NNNN.Dn`, committed as `type(ADR-NNNN.Dn): ...`. A fix restores a named accepted decision (Observed, Expected, Cause, Impact) and adds a test. A generated `STATUS.md` shows what is implemented and tested. Independent review and adversarial verification happen before merge.

## Install

```sh
claude plugin marketplace add JuniYadi/claude-code
claude plugin install decision-protocol@juniyadi-plugins
```

## Requirements

- Claude Code with plugin support
- git
- Node.js 18 or newer (the checker has no other dependencies)

## Quick start

1. In your repository, ask Claude to run the `decision-protocol-init` skill (`/decision-protocol:decision-protocol-init`). It asks for ADR scopes, governed, exempt and protected paths, and a test command, then writes `decision-protocol.config.json`.
2. `decision-protocol-init` vendors a pinned copy of the checker, git hooks and a GitHub Actions workflow into the repo (`.decision-protocol/`, `.github/workflows/decision-protocol.yml`). CI cannot see an installed plugin, so the repo carries its own copy; the plugin version is in `.decision-protocol/VERSION`. Existing files are never overwritten without asking.
3. Add a PRD use case (`docs/prd/`), then a `proposed` ADR from `docs/adr/_template.md`. A human sets it to `accepted`.
4. Code under governed paths exports only symbols tagged `/** @adr ADR-0001.D1 */`. Skill `change-protocol` guides Claude through this.
5. Run `node .decision-protocol/dp.mjs status` to regenerate `docs/adr/STATUS.md`, and `node .decision-protocol/dp.mjs check` to verify.

Commands: `check`, `status`, `why <target>`, `commit-msg <file>`, `gate`, `run-tests`, `guard-env`, `version`.

## Upgrading to 2.0

`/decision-protocol:init` is now `/decision-protocol:decision-protocol-init`. Scripts and templates moved into `skills/decision-protocol-init/` so the skill folder is self-contained (for example `npx skills add`). Trust only applies to the Claude Code plugin hooks; without them, the skill still asks you to confirm before it runs the vendored checker. Already vendored repos are unaffected.

## Use cases, scenarios and ADRs

Two artifacts, two jobs, so a growing feature does not spawn an ADR per change.

- **PRD use case** = what the system does. Extend a feature by adding a scenario to its use case; edit in place, git history is the changelog.
  ```md
  ### SB-1.S2 Pin an item
  - Given an expanded sidebar
  - When the user pins an item
  - Then it stays at the top after reload
  ```
  A test with `[SB-1.S2]` in its title proves it. `STATUS.md` gains a Scenarios table (no accepted decision, accepted no code, implemented no test, implemented tested). Each scenario needs Given, When and Then.
- **ADR decision** = why it is built this way. Keep one ADR per feature area, add `D2`, `D3` or an `Amendments` entry as it grows. Write a `### Dn: why ...` section for the reasoning behind each step. Open a new ADR only for a separate area or a reversal.
- **`amends` / `supersedes`** in a decision's front matter (`amends: [ADR-0007.D2]`, or a whole `ADR-0007`). A new decision that governs the same files as an accepted one must declare which, otherwise `check` warns (`overlap: "error"` makes it fail). `supersedes` requires the old decision to be marked `superseded`.
- **Existing repos are unaffected.** Nothing here is required: no scenarios means no scenario checks, and `@adr` tags, commit messages, hooks and CI work as before.

### Asking why

```sh
node .decision-protocol/dp.mjs why src/billing/pay.ts          # every tagged export and its decision
node .decision-protocol/dp.mjs why src/billing/pay.ts#pay      # one symbol
node .decision-protocol/dp.mjs why ADR-0007.D2                 # one decision
node .decision-protocol/dp.mjs why SB-1                        # a use case, its scenarios and decisions
node .decision-protocol/dp.mjs why SB-1.S2                     # one scenario
```

It prints state, paths, scenarios, code and tests, what amended or superseded the decision, its research notes, and the ADR's Context, that decision's own lines and `### Dn` section, and Consequences.

## Research for third-party decisions

A decision that depends on an outside API, library or service sets `external: true` and `research: [docs/research/<topic>.md]`. The note (`docs/research/_template.md`) has front matter `sources` (primary document URLs) and `retrieved: YYYY-MM-DD`, then facts relied on, what was not verified and options considered. `check` fails when an `external` decision has no note, the note is missing, or `sources` / `retrieved` are absent. It warns when `retrieved` is older than `researchMaxAgeDays` (default 180). It cannot judge whether the facts are true; the independent review checks them against the sources.

## Configuration

`decision-protocol.config.json`: `scopes`, `adrDir`, `prdPaths`, `governed`, `exempt`, `protected`, `testCommand`, `rules`, and optional `testPatterns`, `commitTypes`, `requireUseCase`, `statusFile`, `researchDir` (default `docs/research`), `researchMaxAgeDays` (default 180), `overlap` and `scenarioTests` (each `off`, `warn` or `error`, default `warn`). `rules` lists optional repo-specific rule modules (empty by default; see `skills/decision-protocol-init/templates/examples/`). The core has no layout or boundary rules of its own.

## Hooks

The plugin hooks run in every project but do nothing unless `decision-protocol.config.json` exists. When it exists and Node.js is missing, they say how to install it.

### Trust

A cloned repository can ship any config, rule module or checker, so the plugin hooks run nothing from a repository until you trust it. Without trust they only print a message and decision checks stay off. Trust is a per-user record stored outside the repo (in `${CLAUDE_PLUGIN_DATA}`, keyed by the repo path) holding a hash of the vendored checker, `decision-protocol.config.json` and every listed rule module. It is set only by the `decision-protocol-init` skill after it shows you the test command, rule modules and checker version and you confirm. If any of those files change, the hooks stop running, explain why, and need a new review through `decision-protocol-init`. Trust is about the plugin hooks; the vendored git hooks and CI run in your own repo, and `testCommand` runs only when you or CI invoke it.

The vendored git hooks follow. The vendored git hooks are `commit-msg` (message format and fix rules), `pre-commit` (blocks committing environment files; only `.env.example` style templates pass) and `pre-push` (check plus tests). Fix the reported problem instead of skipping hooks.

## Tests and databases

`pre-push` and CI run only your `testCommand`. They never default to a database. If tests need one, make `testCommand` create a throwaway database (a container or a temporary database dropped afterwards), never a shared developer database. The checker never reads environment files.

## Limits

- Export detection is text based, not a parser. It covers `export function|class|const|let|var|enum|namespace|default`, `export declare`, `export * from`, `export { a } from`, `export { a }` lists, indented and multi-line exports, `module.exports` and `exports.x =`, and ignores comments and string contents. It does not cover type-only exports (`export type`, `export interface`, `export {}`), `export =`, dynamic assignments such as `Object.assign(module.exports, ...)`, code hidden by a regular expression literal containing a quote, or code generated at build time. Other languages need one `@adr` comment per governed file.
- The `fix` test check accepts any added line in a test file that contains `[ADR-NNNN.Dn]`, including a comment. It proves a marker was added, not that a test exists or fails first; the independent review has to confirm that.
- Merge and revert commits skip the message rules only when git confirms them (several parents or `MERGE_HEAD`; `REVERT_HEAD` or a `This reverts commit <sha>` line naming an existing commit). The revert check does not compare the diff with the reverted commit.
- Config paths (`adrDir`, `statusFile`, `prdPaths`, `rules`) must be relative and stay inside the project.
- `STATUS.md` and the stale check cover decisions, tags and test titles `[ADR-NNNN.Dn]`; they do not prove a test is meaningful.
- Overlap detection compares the files each decision's `paths` match (or, when neither matches a file yet, the directory prefixes). It cannot tell whether two decisions are about the same behaviour, only the same code.
- Scenario text is not executed. The link is the `[UC-n.Sm]` marker in a test title, which proves a test was named for the scenario, not that it checks the Then step.
- Accepting a decision is a human act; the tooling cannot tell who edited the front matter.
- Hooks can be bypassed by someone with shell access; CI is the backstop.
- Trust is only as strong as the confirmation step: it is asked by the `decision-protocol-init` skill, which cannot stop a user or a prompt-injected agent from running `trust.mjs --yes` directly.
- Not tested here: installing through `claude plugin install` on a real machine.

## License

MIT, see `LICENSE`.
