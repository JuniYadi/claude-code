# Design Critique Rubric

Score every created or revised frame across the five visual axes (0–10 each), plus axis 6 once the frame is `review` or `approved`, and axis 7 for every frame after the first. Any axis below **8/10** triggers a focused revision pass before delivery.

## Axes

1. **Token Fidelity (0–10)**
   - Uses theme utility classes (`bg-card`, `text-muted-foreground`, `rounded-md`, `text-success`) generated from `DESIGN.md`; no `<style>` rules, `style=` attributes, color literals or unexplained arbitrary values.
   - Preserves neutral-surface dominance (≥ 85% neutral, accent reserved for primary CTA and active indicators).
   - Follows `DESIGN.md` depth rules (hairline borders and stepped surfaces over heavy drop shadows).

2. **Visual Hierarchy (0–10)**
   - Single unmistakable primary focal point within 2 seconds of scanning.
   - Clear typographic scale separation (display/page title ≥ 1.6x body on app views, ≥ 2.2x on hero views).
   - Secondary metadata visibly recedes via `--color-fg-muted` and smaller scale.

3. **Layout & Rhythm (0–10)**
   - Padding, gaps, and section cadence follow the 4px spacing rhythm cleanly.
   - Zero horizontal overflow, clipped labels, or colliding controls at the declared `viewport` dimensions.
   - Asymmetric or purposeful composition tailored to content rather than uniform equal-width filler grids.

4. **Content & Affordance Realism (0–10)**
   - Realistic domain copy, plausible metrics formatted with `font-variant-numeric: tabular-nums`, and crisp inline SVG icons.
   - Interactive elements show clear hover/focus/active affordances; missing brand images use explicit labeled wireframes.

5. **Craft & Restraint (0–10)**
   - Aligned baselines across rows, cards, and icon+label pairs.
   - Intentional negative space; every border, badge, and divider earns its pixels.

6. **Behavior Spec Completeness (0–10)** (skip while `draft`)
   - `spec --frame <id>` shows zero `MISSING` elements and `check` passes.
   - Every state a user can reach is a feature: empty, loading, error, disabled (with reason), validation, keyboard, responsive, persistence.
   - Each feature's `data` names a real source, or says `none (example data)`; no open questions remain.
   - A developer who never saw the frame could build it from `docs/design/<id>.md` plus the HTML.

7. **Cross-Frame Consistency (0–10)** (skip for the first frame of a project; score from tool output, not impression)
   - Shell regions (sidebar, top bar, status bar) use the same classes as the nearest approved frame; each difference is a deliberate state named in the frame's `notes`.
   - The same primitive (button, badge, tab, list row, card) has an identical class string across frames, and matches `src/components/ui` when the repo has shadcn components. Measure it: `studio.mjs consistency --target "$PWD"` prints raw uses and distinct class strings per `.design/ui.json` primitive; any raw use caps this axis at 5, and several variants of one primitive need a stated reason.
   - `lint` reports clean and `data-studio-unknown-classes` is empty.
   - Type sizes come from the `DESIGN.md` scale; no one-off sizes.

## Output Format

Record the critique concisely during revision (internal or reported if asked):

```text
Critique <frame-id>: Token 9 | Hierarchy 8 | Rhythm 7 | Realism 9 | Craft 8 | Spec 9 | Consistency 9 (59/70)
Fixes:
- [Rhythm] Align KPI card heights and normalize section gap to 24px.
```
