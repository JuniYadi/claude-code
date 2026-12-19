// Scenarios, overlap guard, research notes and `why`. Run with: node --test plugins/decision-protocol/tests
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { analyze, loadConfig, statusText, why } from "../skills/decision-protocol-init/scripts/dp.mjs";

const dpPath = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/decision-protocol-init/scripts/dp.mjs");
const CONFIG = { scopes: ["app"], governed: ["src/**/*.ts"], testCommand: "" };
const PRD = `# Sidebar

| SB-1 | Sidebar navigation |

### SB-1.S1 Collapse on mobile
- Given a viewport under 640px
- When the page loads
- Then the sidebar is collapsed

### SB-1.S2 Pin an item
- Given an expanded sidebar
- When the user pins an item
- Then it stays at the top after reload
`;
const adr = (n, decisions, body = "") => `---\nadr: ADR-${n}\ndecisions:\n${decisions}\n---\n${body}`;
const D = (key, extra = "") => `  ${key}: { title: Sidebar state in URL, state: accepted, paths: ["src/sidebar/**"], use_cases: [SB-1]${extra} }`;
const BODY = `# ADR-0001

## Context
Reload must keep the layout, so state cannot live only in memory.

## Decision
D1: keep sidebar state in the URL query.

### D1: why a query and not a store
A shared link must open with the same layout, which a store cannot do.

## Consequences
Every scenario needs a reload test.
`;

function repo(files, config = CONFIG) {
  const root = mkdtempSync(join(tmpdir(), "dp-spec-"));
  const all = { "decision-protocol.config.json": JSON.stringify(config), "docs/adr/app/0001-sidebar.md": adr("0001", D("D1"), BODY), "docs/prd/sidebar.md": PRD, ...files };
  for (const [p, c] of Object.entries(all)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}
const run = async (root, config) => (await analyze(root, loadConfig(root))).ctx;
const problems = async (root) => (await run(root)).problems.filter((e) => !e.includes("out of date"));
const CODE = { "src/sidebar/a.ts": "/** @adr ADR-0001.D1 */\nexport function sidebar() {}\n" };

test("scenarios are parsed and need Given, When and Then", async () => {
  const ctx = await run(repo({}));
  assert.deepEqual([...ctx.scenarios.keys()], ["SB-1.S1", "SB-1.S2"]);
  assert.ok(ctx.useCases.has("SB-1"));
  assert.ok(!ctx.useCases.has("SB-1.S1"));
  const bad = await problems(repo({ "docs/prd/sidebar.md": "| SB-1 | x |\n### SB-1.S1 Broken\n- Given a thing\n- Then nothing else\n" }));
  assert.match(bad.join(), /scenario SB-1\.S1 has no 'When' step/);
});

test("scenario of an unknown use case and unknown test marker are reported", async () => {
  assert.match((await problems(repo({ "docs/prd/x.md": "### ZZ-9.S1 Orphan\n- Given a\n- When b\n- Then c\n" }))).join(), /use case ZZ-9, which is not defined/);
  assert.match((await problems(repo({ "src/sidebar/a.test.ts": "test('[SB-1.S9] x')\n" }))).join(), /cites scenario SB-1\.S9/);
});

test("untested scenario with code warns by default, errors when configured, and tests clear it", async () => {
  const withCode = repo(CODE);
  const ctx = await run(withCode);
  assert.equal(ctx.problems.filter((e) => /SB-1\.S/.test(e)).length, 0);
  assert.equal(ctx.warnings.filter((w) => /has code but no test/.test(w)).length, 2);
  const strict = await problems(repo(CODE, { ...CONFIG, scenarioTests: "error" }));
  assert.equal(strict.filter((e) => /has code but no test/.test(e)).length, 2);
  const tested = await run(repo({ ...CODE, "src/sidebar/a.test.ts": "test('[SB-1.S1] collapses')\ntest('[SB-1.S2] pins')\n" }));
  assert.deepEqual(tested.warnings, []);
});

test("overlapping new ADR warns, errors on request, and amends or supersedes clears it", async () => {
  const second = (extra = "") => ({ "docs/adr/app/0002-sidebar-pin.md": adr("0002", D("D1", extra).replace("Sidebar state in URL", "Pinned items")) });
  const files = { ...CODE, "src/sidebar/b.ts": "/** @adr ADR-0001.D1 */\nexport const b = 1;\n" };
  assert.match((await run(repo({ ...files, ...second() }))).warnings.join(), /ADR-0002\.D1: governs the same code as accepted ADR-0001\.D1/);
  assert.match((await problems(repo({ ...files, ...second() }, { ...CONFIG, overlap: "error" }))).join(), /governs the same code/);
  assert.deepEqual((await run(repo({ ...files, ...second(", amends: [ADR-0001.D1]") }, { ...CONFIG, overlap: "error" }))).problems.filter((e) => /same code/.test(e)), []);
  assert.deepEqual((await run(repo({ ...files, ...second(", amends: ADR-0001") }, { ...CONFIG, overlap: "error" }))).problems.filter((e) => /same code/.test(e)), []);
  assert.deepEqual((await run(repo({ ...files, ...second() }, { ...CONFIG, overlap: "off" }))).warnings.filter((w) => /same code/.test(w)), []);
});

test("different code does not overlap; amends of an unknown decision fails", async () => {
  const other = adr("0002", D("D1").replace("src/sidebar/**", "src/billing/**"));
  const files = { "src/sidebar/a.ts": "// x\n", "src/billing/a.ts": "// x\n", "docs/adr/app/0002-billing.md": other };
  assert.deepEqual((await run(repo(files))).warnings.filter((w) => /same code/.test(w)), []);
  const typo = { "docs/adr/app/0002-billing.md": adr("0002", D("D1", ", amends: [ADR-0099.D1]").replace("src/sidebar/**", "src/billing/**")) };
  assert.match((await problems(repo(typo))).join(), /amends ADR-0099\.D1, which no ADR defines/);
});

test("supersedes needs the old decision marked superseded", async () => {
  const files = { "docs/adr/app/0002-new.md": adr("0002", D("D1", ", supersedes: [ADR-0001.D1]")) };
  assert.match((await problems(repo(files))).join(), /supersedes ADR-0001\.D1, which is still accepted/);
});

test("external decisions need a research note with sources and a date", async () => {
  const ext = (research = "") => ({ "docs/adr/app/0001-sidebar.md": adr("0001", D("D1", `, external: true${research}`), BODY) });
  assert.match((await problems(repo(ext()))).join(), /depends on a third party/);
  assert.match((await problems(repo(ext(", research: [docs/research/nope.md]")))).join(), /research note docs\/research\/nope\.md does not exist/);
  const bare = repo({ ...ext(", research: [docs/research/a.md]"), "docs/research/a.md": "no front matter\n" });
  assert.match((await problems(bare)).join("\n"), /needs 'sources'[\s\S]*needs 'retrieved/);
  const day = new Date().toISOString().slice(0, 10);
  const good = repo({ ...ext(", research: [docs/research/a.md]"), "docs/research/a.md": `---\nsources: [https://example.com/docs]\nretrieved: ${day}\n---\nFacts.\n` });
  const ctx = await run(good);
  assert.deepEqual(ctx.problems.filter((e) => !e.includes("out of date")), []);
  assert.deepEqual(ctx.warnings, []);
  const old = repo({ ...ext(", research: [docs/research/a.md]"), "docs/research/a.md": "---\nsources: [https://example.com/docs]\nretrieved: 2020-01-01\n---\n" });
  assert.match((await run(old)).warnings.join(), /older than 180 days/);
  assert.match((await problems(repo(ext(", research: [../x.md]")))).join(), /must stay inside the project/);
});

test("invalid new config values are rejected", () => {
  assert.throws(() => loadConfig(repo({}, { ...CONFIG, overlap: "loud" })), /"overlap" must be one of/);
  assert.throws(() => loadConfig(repo({}, { ...CONFIG, researchMaxAgeDays: 0 })), /positive number/);
});

test("status lists scenarios only when they exist", async () => {
  const root = repo({ ...CODE, "src/sidebar/a.test.ts": "test('[SB-1.S1] collapses')\n" });
  const text = statusText(await analyze(root, loadConfig(root)));
  assert.match(text, /\| SB-1\.S1 \| Collapse on mobile \| implemented, tested \|/);
  assert.match(text, /\| SB-1\.S2 \| Pin an item \| implemented, no test \|/);
  const none = repo({ "docs/prd/sidebar.md": "| SB-1 | Sidebar |\n" });
  assert.doesNotMatch(statusText(await analyze(none, loadConfig(none))), /## Scenarios/);
});

test("why answers from a decision id, a scenario, a use case and a file", async () => {
  const root = repo({ ...CODE, "src/sidebar/a.test.ts": "test('[SB-1.S1] collapses')\n" });
  const a = await analyze(root, loadConfig(root));
  const byDecision = why(a, "ADR-0001.D1", root);
  assert.match(byDecision, /Sidebar state in URL/);
  assert.match(byDecision, /Reload must keep the layout/);
  assert.match(byDecision, /D1: keep sidebar state in the URL query/);
  assert.match(byDecision, /D1: why a query and not a store/);
  assert.match(byDecision, /A shared link must open with the same layout/);
  assert.match(byDecision, /Every scenario needs a reload test/);
  assert.match(byDecision, /SB-1\.S2 {2}Pin an item {2}\(implemented, no test\)/);
  assert.match(why(a, "SB-1.S1", root), /Then the sidebar is collapsed[\s\S]*ADR-0001\.D1/);
  assert.match(why(a, "SB-1", root), /SB-1\.S1[\s\S]*ADR-0001\.D1/);
  assert.match(why(a, "ADR-0001", root), /ADR-0001\.D1/);
  const byFile = why(a, "src/sidebar/a.ts", root);
  assert.match(byFile, /sidebar {2}-> {2}ADR-0001\.D1/);
  assert.match(byFile, /Reload must keep the layout/);
  assert.match(why(a, "src/sidebar/a.ts#sidebar", root), /ADR-0001\.D1/);
  assert.match(why(a, "src/sidebar/a.ts#other", root), /no tagged export named 'other'; decisions governing this path: ADR-0001\.D1/);
  assert.equal(why(a, "ADR-0042.D1", root), null);
  assert.equal(why(a, "src/missing.ts", root), null);
});

test("why shows what amended a decision", async () => {
  const root = repo({ ...CODE, "docs/adr/app/0002-pin.md": adr("0002", D("D1", ", amends: [ADR-0001.D1]").replace("Sidebar state in URL", "Pinned items")) });
  const a = await analyze(root, loadConfig(root));
  assert.match(why(a, "ADR-0001.D1", root), /Amended by: {2}ADR-0002\.D1/);
  assert.match(why(a, "ADR-0002.D1", root), /Amends: {6}ADR-0001\.D1/);
});

test("why command line prints the answer and fails for an unknown target", () => {
  const root = repo(CODE);
  const ok = spawnSync("node", [dpPath, "why", "ADR-0001.D1", "--root", root], { encoding: "utf8" });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /Sidebar state in URL/);
  const bad = spawnSync("node", [dpPath, "why", "ADR-0099.D1", "--root", root], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /nothing found/);
});

test("check prints warnings without failing", () => {
  const root = repo(CODE);
  spawnSync("node", [dpPath, "status", "--root", root]);
  const r = spawnSync("node", [dpPath, "check", "--root", root], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /warn: .*SB-1\.S1/);
});
