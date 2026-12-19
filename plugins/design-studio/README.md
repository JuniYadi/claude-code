# design-studio

Local HTML design canvas and Claude Code workflow driven by `DESIGN.md` tokens and HTML frames styled with Tailwind utility classes, inside a gitignored `.design/` directory.

## Install

```sh
claude plugin marketplace add JuniYadi/claude-code
claude plugin install design-studio@juniyadi-plugins
```

## Requirements

- Claude Code with plugin support
- Node.js 18 or newer (zero runtime dependencies)
- Any local static HTTP server to preview `.design/` (e.g. `python3 -m http.server`, `bunx serve`)

## Quick start

1. In your repository, run `/design-studio:design` (ask for `--with-demo` to include the sample Login → Sign Up → Reset Password → Dashboard flow). Its first step creates `DESIGN.md`, bootstraps `.design/`, syncs `.design/tokens.css`, and offers to add `.design/` to `.gitignore`.
2. Preview locally:
   ```sh
   python3 -m http.server 4173 -d .design
   # open http://localhost:4173
   ```
3. Describe screens, variants, multi-screen flows, or incoming Figma specs — Claude uses `/design-studio:design` to write self-contained HTML frames in `.design/frames/`, register them in `.design/frames.json`, and validate all links.

## Skills

| Skill | Invocation | Purpose |
|---|---|---|
| `/design-studio:design` | Model- or user-invoked | Bootstrap `DESIGN.md` and `.design/` (asks before any overwrite or `.gitignore` change), sync tokens, draft HTML frames with `data-goto` links, validate manifest/links, capture a per-frame behavior spec, and run the critique |

## Upgrading to 3.0

`/design-studio:init` was removed; its steps are now step 1 of `/design-studio:design`. Scripts, templates and assets moved into `skills/design/` so the skill folder is self-contained (for example `npx skills add`).

## CLI (`skills/design/scripts/studio.mjs`)

- `bootstrap --target <dir> [--with-demo] [--overwrite <rel>]...` — idempotent setup (also creates `.design/components/`); never overwrites differing files without `--overwrite`.
- `sync-tokens --target <dir> [--design <path>]` — parses YAML frontmatter in `DESIGN.md` and emits `.design/tokens.css` plus the Tailwind theme `.design/theme.css`.
- `build-css --target <dir> [--force] [--watch]` — precompiles `.design/preview.css` with the Tailwind CLI (needs `bunx` or `npx`), skipping the build when the content hash of frames + theme is unchanged; frames fall back to the CDN when it is stale.
- `check --target <dir>` — expands `data-include` slots first and reports a missing, invalid, or cyclic component; validates `.design/frames.json`, rejects path traversal, checks `entry`, `links[].to`, and in-HTML `data-goto` targets.
- `lint --target <dir> [--frame <id>]` — reports `<style>` rules, `style=` attributes, color literals, arbitrary `[...]` values and missing `tailwind.js`/`tokens.css` links. `check` applies the same rules to `approved` frames.
- `spec --target <dir> [--frame <id>] [--json]` — inventories interactive elements per frame with their `data-feature` ids (`MISSING` when unannotated).
- `consistency --target <dir> [--frame <id>] [--json]` — per `.design/ui.json` primitive: `data-ui` uses, raw uses, distinct class strings. Exits 1 when any raw use exists.
- `components --target <dir>` — writes `.design/frames/components.html` (the primitive sheet) from `ui.json`.
- `export-spec --target <dir> [--frame <id>] [--out <rel>]` — writes `docs/design/<frame-id>.md` for each approved frame that has `features[]`. Refuses to run while `check` fails.
- `flatten --target <dir> [--frame <id>] [--out <rel>]` — writes each frame with components inlined to `.design/dist/<id>.html` (no `data-include`; `--out` for a single frame). Exits 1 and writes nothing on include errors.
- `version` — prints the plugin version.

## Studio features

- **Canvas & Grid modes (`G`):** infinite pan/zoom artboard canvas (`Space`+drag, `Cmd/Ctrl`+scroll, `F` fit) and side-by-side comparison grid.
- **Flow connectors (`L`):** SVG Bézier arrows with labels drawn from `frames[].links` and optional 2D `position: { x, y }`.
- **Interactive Play mode (`P`):** full-screen prototype player starting from `entry`, with `←`/`→` history, screen jumper, clickable `[data-goto]` transitions, and hotspot flash (`H`).
- **Live Tokens drawer (`T`):** edits `:root` CSS variables across all iframes live, with Copy CSS / Export `.css`.
- **Config JSON drawer (`J`):** inspect/edit `frames.json` live (`Apply JSON`), import/export `frames.json` or portable `.design.json` bundles (manifest + tokens + embedded frame HTML and components rendered offline via `srcdoc`), or drag-and-drop any `.json` file onto the canvas.
- **Zero-daemon live reload:** polls `frames.json`, `tokens.css`, and frame headers every 1.5s.

## Preview mode (Tailwind Play CDN)

Frames use Tailwind utility classes, and authors only choose classes. `bootstrap` writes `.design/tailwind.js`, a loader that runs Tailwind through the [Play CDN](https://tailwindcss.com/docs/installation/play-cdn), pinned to `@tailwindcss/browser@4.3.5`. Tailwind documents the CDN as development-only, and it needs network access. Use it for preview only: do not ship it or build product CSS from it.

`sync-tokens` also writes `.design/theme.css`, a Tailwind v4 `@theme inline` file generated from `DESIGN.md`. It maps shadcn names (`bg-primary`, `text-muted-foreground`, `border-border`) and your own tokens to `var(--…)` of `tokens.css`, so live edits in the Tokens drawer still reach the frames. The default palette is reset, so a class outside the theme generates nothing, and the loader lists those classes in `<html data-studio-unknown-classes>`. Exported bundles embed the theme and loader.

## Components

Pages can be composed from small fragments in `.design/components/<name>.html` (`[a-z0-9-]`, no `<html>`/`<head>`). Any `<X data-include="name"></X>` is a slot: the element is kept (so `class`, `data-feature`, `data-goto` on it still apply) and its content becomes the component. Includes nest (depth 8, cycles rejected). `check`, `lint`, `spec` and `export-spec` evaluate the expanded page; the preview loader expands slots in the browser, and bundle export embeds the components used (`components` in the `.design.json`). Live reload does not poll component files; reload the frame after editing one.

## Behavior specs

Shared primitives: `.design/ui.json` (`{ "primitives": { "<name>": "<class string>" } }`) is the one source for button, card, row and similar class strings. Pages use `data-ui="<name>"` plus layout classes; `lint` reports `raw-primitive` for a tag that repeats a primitive's classes (default signature: the whole string, at least 4 tokens; override with `{ "class", "sign" }`) without `data-ui`. Not built yet: a preview/build step that expands `data-ui` from `ui.json`; until then a generator writes the full classes beside `data-ui`.

Frames are HTML, so behavior that markup cannot show (states, validation, shortcuts, data source) gets lost at approval. Each frame in `frames.json` can carry `features[]` (`id`, `title`, `behavior`, optional `trigger`, `states`, `rules`, `data`, `adr`, `global`, `open`), and markup points at them with `data-feature="LOGIN-2"` (or `"none"`). On an `approved` frame `check` fails when an interactive element has no `data-feature`, a feature has no element (unless `global`), a `behavior` is empty, or an `open` question remains. `export-spec` then writes a tracked `docs/design/<frame-id>.md`, because `.design/` is gitignored. See `skills/design/SKILL.md` step 6, including how to feed a repo that uses `decision-protocol`.

## Tests

```sh
node --test plugins/design-studio/tests
```

## License

MIT, see repository `LICENSE`.
