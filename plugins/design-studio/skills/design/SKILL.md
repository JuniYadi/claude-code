---
name: design
description: Local UI design workflow in `.design/` with Tailwind utility classes (Play CDN preview). Use when prototyping screens, generating visual variants, wiring multi-screen flows, tweaking design tokens, critiquing UI layouts, or converting Figma/HTML specs into local frames.
---

`<skill-dir>` is the absolute path of the folder containing this SKILL.md; replace it before running any command.

Produce and iterate on UI frames as HTML files styled only with Tailwind utility classes inside the gitignored `.design/` workspace, driven by `DESIGN.md` tokens. Tailwind runs in preview mode through the Play CDN (development only, needs network); you choose classes and never configure it.

## Workflow

Execute in order; satisfy each step's completion criterion before advancing.

### 1. Ensure `.design/` Workspace
If `.design/index.html`, `.design/frames.json`, or `DESIGN.md` is missing, bootstrap (needs Node.js 18+; safe to re-run; never overwrite an existing `DESIGN.md` or modified file without asking):
```sh
node "<skill-dir>/scripts/studio.mjs" bootstrap --target "$PWD"
```
Add `--with-demo` only when the user asks for the sample Login → Sign Up → Reset Password → Dashboard flow. Output is `created`, `unchanged`, or `differs` per file. For any `differs`, show the user which files differ and re-run with `--overwrite <relative-path>` only after they agree.

If `.design/` is not ignored in `.gitignore`, show `<skill-dir>/templates/gitignore.snippet` and append it only after the user agrees.

Preview: `python3 -m http.server 4173 -d .design`, then open `http://localhost:4173`. Tell the user the preview loads Tailwind from the Play CDN (development only, needs network); production uses the project's own Tailwind build.

Done when `DESIGN.md`, `.design/index.html`, `.design/frames.json`, `.design/frames/`, and `.design/components/` exist.

### 2. Sync Tokens from `DESIGN.md`
Read `DESIGN.md` (YAML frontmatter + aesthetic rules). If the user supplies an incoming `.fig` file, Figma JSON, or external design reference, read [`references/figma-import.md`](references/figma-import.md) first and update `DESIGN.md` frontmatter.

Generate `.design/tokens.css` and `.design/theme.css` deterministically from `DESIGN.md`:
```sh
node "<skill-dir>/scripts/studio.mjs" sync-tokens --target "$PWD"
```
`theme.css` is the Tailwind v4 theme: shadcn names (`bg-primary`, `text-muted-foreground`, `border-border`) and every `DESIGN.md` color, radius and font resolve to `var(--…)` of `tokens.css`. A type size Tailwind's defaults lack (for example an 11px meta size) goes in the `DESIGN.md` `typography` section as `text-meta: "11px"` and becomes `text-meta`.

Done when `.design/tokens.css` and `.design/theme.css` match every frontmatter token in `DESIGN.md`.

### 3. Draft Frame(s) with Tailwind Utilities
Build components first, then thin pages. A frame written in one pass of 200+ lines silently drops behavior; small files are written and verified one at a time.
- Each reusable part (sidebar, top bar, form, table, card) is its own fragment at `.design/components/<name>.html` (name `[a-z0-9-]`, no `<html>`/`<head>`). Aim for under ~80 lines and one responsibility. Mark its `data-feature` ids and `data-goto` links inside it, add its `features[]`, then run `spec --target "$PWD" --frame <id>` on a frame that includes it before starting the next component.
- A page `.design/frames/<slug>.html` is a thin shell: the head below, layout classes, and `<X data-include="name"></X>` slots. The slot element is kept and its content is replaced by the component, so attributes on the slot (`class`, `data-feature`, `data-goto`) still apply and children inherit `data-feature`. Components may include components (max depth 8, no cycles). `check` reports a missing, badly named, or cyclic include.
- Never copy-paste a component's markup into a page; include it. Fix a component once and every page follows.

**Shell and primitives come from one source.** Agents that copy class strings from an example frame drift. Before the second frame:
1. Define the primitives (button variants, card, row, tab, input, status dot, page title, ...) in `.design/ui.json`: `{ "primitives": { "btn-primary": "<class string>" } }`. A value may also be `{ "class": "...", "sign": ["token", ...] }` to choose which tokens mark a raw copy. When the repo has `components.json`, take the class strings from `src/components/ui/*.tsx`.
2. Generate the reference sheet: `node "<skill-dir>/scripts/studio.mjs" components --target "$PWD"` writes `.design/frames/components.html` from `ui.json`. Register it in `frames.json`. Never hand-edit it.
3. Write pages with `data-ui="<name>"` plus layout-only classes (`mt-4`, `col-span-3`), never the primitive's own classes. `lint` fails `raw-primitive` on a tag that repeats a primitive's classes without `data-ui`.
4. Frames that share a shell (sidebar, top bar) are generated from one source (a component fragment, or your build script), never hand-edited one by one. Fix the source and regenerate.
5. A sub-agent gets `ui.json` (the primitive dictionary) and the page's content, not an example frame to imitate.
6. Run `consistency --target "$PWD"`: per primitive, `data-ui` uses, raw uses, and distinct class strings. Raw uses must be 0.

`data-ui` is not expanded by the preview loader: either a build step writes the full class string next to `data-ui` (as the `components` frame does), or list the full classes yourself until one exists.

Write each screen or variant to `.design/frames/<slug>.html`. Your job is choosing classes; the setup is already done.
- `<head>` holds exactly `<link rel="stylesheet" href="../tokens.css">` and `<script src="../tailwind.js"></script>`. `tailwind.js` is the preview loader written by `bootstrap`. Never add Tailwind setup, `<style>` rules, `style=""` attributes, or color literals.
- Colors come only from theme classes: shadcn names (`bg-background`, `bg-card`, `bg-primary`, `text-muted-foreground`, `border-border`, `bg-sidebar`) and `DESIGN.md` names (`text-success`, `text-danger`, `bg-surface-elevated`). The default palette is removed, so `bg-zinc-900` generates nothing.
- Radii, spacing and type use the theme scale (`rounded-md`, `gap-2`, `text-sm`, `font-mono`). An arbitrary value such as `h-[13px]` needs `data-allow="reason"` on that element.
- Before drawing a screen, list `.design/components/` and include the existing component (sidebar, top bar, status bar); never copy-paste its markup. The same primitive comes from `.design/ui.json` and is written as `data-ui`; without `ui.json`, define it first (see above). Do not copy class strings from another frame.
- A primitive no approved frame has yet is drawn once, then reused. Never restyle it per screen.
- Icons are inline SVG with `stroke="currentColor"`.
- Wire multi-screen navigation with `data-goto="<target-frame-id>"` on buttons, links, or `<form>` elements (or `window.parent.postMessage({ type: 'studio:goto', to: '<target-frame-id>' }, '*')` for conditional JS flows). Studio intercepts these to pan/focus on the canvas and transition inside Play mode.
- When generating alternatives, create 2–3 distinct frames (`<slug>-a.html`, `<slug>-b.html`, `<slug>-c.html`) under a shared `group` that vary layout structure or density rather than accent color alone.
- Populate realistic domain copy, interactive states, and `font-variant-numeric: tabular-nums` for metrics.
- Mark every interactive element (`button`, `a[href]`, `input`, `select`, `textarea`, `form`, `summary`, `[role=tab|switch|menuitem|…]`, `[data-goto]`) with `data-feature="<ID>"` on itself or an ancestor. Children inherit it and the nearest ancestor wins. Use `data-feature="none"` only for a control with no behavior to build (decorative mock). Details in step 6.

Done when every requested screen/variant exists under `.design/frames/`, shared parts live in `.design/components/`, each renders at its target viewport, and `lint` reports it clean.

### 3b. Precompile the Preview CSS
After adding or editing frames (or `sync-tokens`), run:
```sh
node "<skill-dir>/scripts/studio.mjs" build-css --target "$PWD"
```
Use `--watch` while iterating. It writes `.design/preview.css` with a `studio-hash` of the frames, `theme.css` and `preview.in.css`, so it is a no-op ("up to date") when nothing changed; `--force` rebuilds. Needs `bunx` or `npx`. Frames link `preview.css` first; if it is missing or stale (unknown classes) they fall back to the Play CDN, and `check` warns about a stale file.

### 4. Register in `.design/frames.json`
Update `.design/frames.json` with an optional `entry` frame ID (Play mode start screen) and one entry per frame:

```json
{
  "project": "Workspace",
  "entry": "auth-login",
  "frames": [
    {
      "id": "auth-login",
      "title": "Sign In",
      "file": "frames/auth-login.html",
      "group": "auth",
      "viewport": { "width": 1280, "height": 800 },
      "position": { "x": 80, "y": 140 },
      "status": "draft",
      "links": [
        { "to": "ops-dashboard", "label": "Sign in" },
        { "to": "auth-signup", "label": "Create account" }
      ],
      "notes": "Entry screen for authentication flow"
    }
  ]
}
```

Add `features[]` per frame. Each entry is one behavior a developer must build; the HTML cannot say all of it:

```json
"features": [
  {
    "id": "LOGIN-2",
    "title": "Passkey sign-in",
    "trigger": "Click 'Use passkey' or press Enter in the email field",
    "behavior": "Starts WebAuthn; on success navigates to ops-dashboard.",
    "states": ["loading: button disabled, spinner", "error: inline message, field keeps focus"],
    "rules": ["Hidden when navigator.credentials is unavailable"],
    "data": "POST /session/passkey",
    "adr": "ADR-0003.D2"
  }
]
```

Fields: `id` (`AREA-n`, unique across the manifest), `title`, `behavior` (required); `trigger`, `states`, `rules`, `data` (where the content comes from; write `none (example data)` for placeholder content that must not be built), `adr` (decision id once one exists), `global: true` (rule with no single element: shortcuts, responsive, persistence), `open` (unresolved question; blocks approval).

Valid `status` values: `draft`, `review`, `approved`. `position` (`{x, y}`) is optional for 2D canvas placement; `links` draws labeled SVG flow arrows between frames. Remove entries whose files were deleted.

Done when `.design/frames.json` matches every frame in `.design/frames/`.

### 5. Validate, Critique & Verify
- Validate manifest paths, `entry`, `links[].to`, and in-HTML `data-goto` targets:
  ```sh
  node "<skill-dir>/scripts/studio.mjs" check --target "$PWD"
  ```
- Lint the design-system rules, including `raw-primitive` when `.design/ui.json` exists (`check` also enforces them on `approved` frames):
  ```sh
  node "<skill-dir>/scripts/studio.mjs" lint --target "$PWD" --frame <id>
  ```
- Find classes that generate nothing. Tailwind drops an unknown class silently, so static checks cannot see it. With browser tooling, open each frame through the preview server, wait 3 seconds, and read `document.documentElement.getAttribute('data-studio-unknown-classes')`. Fix every class listed; the usual causes are a default-palette color or a shadcn name missing from `theme.css`. Without browser tooling, report this check as not run.
- Score every new or revised frame against [`references/critique.md`](references/critique.md); revise any axis below 8/10.
- Preview locally via `python3 -m http.server 4173 -d .design` (or `bunx serve .design -l 4173`). Inspect in a browser when browser tooling is available; otherwise provide the preview command to the user.

Done when `check` and `lint` exit 0, the unknown-class list is empty (or reported as not run), all frames pass critique, and preview/verification results are reported.

### 6. Capture the Behavior Spec (required before `approved`)
The HTML shows how a screen looks, not everything it does. A frame may move to `approved` only when every behavior is written down.

1. List what is covered and what is missing:
   ```sh
   node "<skill-dir>/scripts/studio.mjs" spec --target "$PWD" --frame <id>
   ```
   Each interactive element prints with its feature id, `none`, or `MISSING`.
2. Write `features[]` in `frames.json` and annotate the markup. Cover what markup cannot show: keyboard shortcuts, responsive rules, persistence across restarts, empty/loading/error/disabled states and the reason a control is disabled, validation, limits, and where each piece of data comes from.
3. Intent you cannot infer goes in `open` and is asked of the user. Do not guess.
4. Run `check`. On an `approved` frame it fails while any interactive element lacks `data-feature`, any feature has no element (unless `global`), any `behavior` is empty, or any `open` remains.
5. Set `status: "approved"` only after `check` passes and the user approves.
6. Export the tracked spec, since `.design/` is gitignored:
   ```sh
   node "<skill-dir>/scripts/studio.mjs" export-spec --target "$PWD" --frame <id>
   ```
   This writes `docs/design/<id>.md` (override with `--out`), including a "UI primitives" list of the `data-ui` names the frame uses, which developers map to `components/ui/*.tsx`. Commit it. Never hand-edit it; change `frames.json` and re-export.
7. If `decision-protocol.config.json` exists, follow `change-protocol`: add one PRD use case per feature, and one ADR per frame or flow with one `Dn` per cohesive behavior group, state `proposed`, citing the feature ids in the decision text. Set each feature's `adr` to its `ADR-NNNN.Dn`. Never mark a decision `accepted`; a human does that. Features whose `data` is unsupported or whose `open` is set become "Open tasks" in the ADR, not code.

Done when `check` exits 0, `docs/design/<id>.md` exists and is committed, and (if governed) the ADR and PRD rows are proposed.

## Handoff to Production
Once a frame reaches `approved`:
- Back-port any token tweaks exported from the Studio `Tokens` drawer into `DESIGN.md` frontmatter and re-run `sync-tokens`.
- Build from `docs/design/<id>.md` for behavior and from the approved `.design/frames/<slug>.html` for visuals. The spec wins on behavior, `DESIGN.md` wins where a frame breaks a token or rule. Do not copy placeholder data marked `none (example data)`.
- Run `flatten` to get a single combined HTML per frame (`.design/dist/<id>.html`) for handoff/sharing.
- Implement only features whose decision is accepted. Keep `.design/` out of git.
