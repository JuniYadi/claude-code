# juniyadi-plugins

Claude Code plugin marketplace for development and design workflows.

## Add Marketplace

```sh
claude plugin marketplace add JuniYadi/claude-code
```

## Plugins

| Plugin | Category | Description | Install |
|---|---|---|---|
| [**decision-protocol**](plugins/decision-protocol/README.md) | productivity | PRD use case with Given/When/Then scenarios, then ADR decision (amended, not multiplied; research-backed for third parties), then tagged code. Includes checker with a `why` lookup, git hooks, CI template, and skills (`/decision-protocol:decision-protocol-init`, `/decision-protocol:change-protocol`). | `claude plugin install decision-protocol@juniyadi-plugins` |
| [**design-studio**](plugins/design-studio/README.md) | design | Local HTML design canvas with Tailwind utility-class frames (Play CDN preview, needs network), live CSS tokens, per-frame behavior specs, SVG flow connectors, interactive Play mode, and JSON/bundle import-export (`/design-studio:design`). | `claude plugin install design-studio@juniyadi-plugins` |

## Other agents

Each skill folder is self-contained (its scripts, templates and assets live next to its `SKILL.md`), so skills work outside Claude Code.

- Codex: `codex plugin marketplace add JuniYadi/claude-code`, then `codex plugin add <plugin>@juniyadi-plugins`.
- Any other agent: `npx skills add JuniYadi/claude-code --skill '*' -a codex -a opencode -a gemini-cli`.

npx installs do not include the decision-protocol editor hooks (the Claude Code plugin hooks that gate edits). Its git hooks and CI workflow, vendored into your repo by `decision-protocol-init`, still apply.

## Tests

Requires Node.js 18+ (zero external dependencies):

```sh
node --test plugins/decision-protocol/tests plugins/design-studio/tests
```

## License

MIT, see [`LICENSE`](LICENSE).
