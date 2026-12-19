// Run with: node --test plugins/design-studio/tests
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  bootstrapWorkspace,
  previewCssState,
  previewHash,
  checkWorkspace,
  exportSpec,
  expandIncludes,
  lintFrameHtml,
  extractGotoTargets,
  parseDesignFrontmatter,
  scanFrameHtml,
  syncTokens,
  themeCssFromDesign,
  tokensCssFromDesign,
} from "../skills/design/scripts/studio.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const cliPath = resolve(here, "../skills/design/scripts/studio.mjs");

const repoRoot = resolve(here, "../../..");
const pluginVersion = JSON.parse(readFileSync(resolve(here, "../.claude-plugin/plugin.json"), "utf8")).version;

function tempRepo() {
  return mkdtempSync(join(tmpdir(), "design-studio-"));
}

test("parseDesignFrontmatter and tokensCssFromDesign map all sections", () => {
  const md = `---
name: Demo
colors:
  bg: "#0b0c0e" # dark background
  accent: "#3b82f6"
typography:
  font-sans: "'Inter', sans-serif"
  body-size: "15px"
radii:
  sm: "6px"
spacing:
  unit: "4px"
motion:
  fast: "120ms ease"
---

# Body
`;
  const fm = parseDesignFrontmatter(md);
  assert.equal(fm.colors.bg, "#0b0c0e");
  assert.equal(fm.typography["font-sans"], "'Inter', sans-serif");

  const css = tokensCssFromDesign(md);
  assert.match(css, /--color-bg: #0b0c0e;/);
  assert.match(css, /--color-accent: #3b82f6;/);
  assert.match(css, /--font-sans: 'Inter', sans-serif;/);
  assert.match(css, /--radius-sm: 6px;/);
  assert.match(css, /--space-unit: 4px;/);
  assert.match(css, /--motion-fast: 120ms ease;/);
});

test("bootstrap is idempotent and refuses to overwrite modified files without --overwrite", () => {
  const root = tempRepo();
  const first = bootstrapWorkspace(root);
  assert.ok(first.every((r) => r.state === "created"));
  assert.ok(existsSync(join(root, "DESIGN.md")));
  assert.ok(existsSync(join(root, ".design/index.html")));
  assert.ok(existsSync(join(root, ".design/frames.json")));

  const second = bootstrapWorkspace(root);
  assert.ok(second.every((r) => r.state === "unchanged"));

  // Modify DESIGN.md locally; re-run must report differs and preserve user edits
  writeFileSync(join(root, "DESIGN.md"), "---\ncolors:\n  bg: \"#111111\"\n---\n");
  const third = bootstrapWorkspace(root);
  assert.equal(third.find((r) => r.rel === "DESIGN.md").state, "differs");
  assert.match(readFileSync(join(root, "DESIGN.md"), "utf8"), /#111111/);

  // Explicit overwrite replaces the named file
  const fourth = bootstrapWorkspace(root, { overwrite: new Set(["DESIGN.md"]) });
  assert.equal(fourth.find((r) => r.rel === "DESIGN.md").state, "overwritten");
  assert.match(readFileSync(join(root, "DESIGN.md"), "utf8"), /Default Studio System/);
});

test("bootstrap --with-demo + sync-tokens + check passes with zero broken links", () => {
  const root = tempRepo();
  const res = bootstrapWorkspace(root, { withDemo: true });
  assert.ok(res.some((r) => r.rel === ".design/frames/auth-login.html" && r.state === "created"));

  const synced = syncTokens(root);
  assert.ok(synced.tokenCount >= 20);
  assert.ok(existsSync(join(root, ".design/tokens.css")));

  const check = checkWorkspace(root);
  assert.equal(check.ok, true, check.problems.join("\n"));
  assert.equal(check.frameCount, 5);
  assert.equal(check.linkCount, 10);
});

test("check catches broken entry, broken links, broken data-goto, and path traversal", () => {
  const root = tempRepo();
  bootstrapWorkspace(root);
  writeFileSync(
    join(root, ".design/frames/a.html"),
    '<!DOCTYPE html><button data-goto="missing-screen">Go</button>'
  );
  writeFileSync(
    join(root, ".design/frames.json"),
    JSON.stringify({
      project: "Broken",
      entry: "nonexistent-entry",
      frames: [
        {
          id: "screen-a",
          title: "A",
          file: "frames/a.html",
          status: "invalid-status",
          links: [{ to: "ghost-target", label: "Ghost" }],
        },
        {
          id: "escape",
          title: "Escape",
          file: "../../etc/passwd",
        },
      ],
    })
  );

  const check = checkWorkspace(root);
  assert.equal(check.ok, false);
  const joined = check.problems.join("\n");
  assert.match(joined, /Manifest entry 'nonexistent-entry'/);
  assert.match(joined, /invalid status 'invalid-status'/);
  assert.match(joined, /unknown frame 'ghost-target'/);
  assert.match(joined, /broken data-goto target 'missing-screen'/);
  assert.match(joined, /escapes workspace/);
});

test("extractGotoTargets detects both data-goto attributes and postMessage calls", () => {
  const html = `
    <a data-goto="auth-signup">Sign up</a>
    <form data-goto='ops-dashboard'></form>
    <script>window.parent.postMessage({ type: 'studio:goto', to: 'auth-login' }, '*');</script>
  `;
  assert.deepEqual(extractGotoTargets(html).sort(), ["auth-login", "auth-signup", "ops-dashboard"]);
});

test("CLI end-to-end executes bootstrap, sync-tokens, check, and version", () => {
  const root = tempRepo();
  const run = (args) => spawnSync(process.execPath, [cliPath, ...args], { encoding: "utf8" });

  const ver = run(["version"]);
  assert.equal(ver.status, 0);
  assert.match(ver.stdout, new RegExp(`design-studio ${pluginVersion.replaceAll(".", "\\.")}`));

  const boot = run(["bootstrap", "--target", root, "--with-demo"]);
  assert.equal(boot.status, 0, boot.stderr);
  assert.match(boot.stdout, /created \.design\/index\.html/);

  const sync = run(["sync-tokens", "--target", root]);
  assert.equal(sync.status, 0, sync.stderr);
  assert.match(sync.stdout, /synced \d+ tokens/);

  const chk = run(["check", "--target", root]);
  assert.equal(chk.status, 0, chk.stderr);
  assert.match(chk.stdout, /ok: 5 frame\(s\), 10 link\(s\) verified/);
});

function specRepo({ status, html, features }) {
  const root = tempRepo();
  bootstrapWorkspace(root);
  const page = `<!DOCTYPE html><html><head><link rel="stylesheet" href="../tokens.css"><script src="../tailwind.js"></script></head><body>${html}</body></html>`;
  writeFileSync(join(root, ".design/frames/a.html"), page);
  writeFileSync(
    join(root, ".design/frames.json"),
    JSON.stringify({
      project: "P",
      frames: [{ id: "login", title: "Login", file: "frames/a.html", status, features }],
    })
  );
  return root;
}

test("scanFrameHtml finds interactive elements and inherits data-feature from ancestors", () => {
  const html = `<!-- <button>commented</button> -->
<script>const s = "<button>in script</button>";</script>
<form data-feature="LOGIN-1">
  <input type="email" placeholder="Email">
  <input type="hidden" name="csrf">
  <button>Sign in</button>
  <a href="#x" data-feature="LOGIN-2 LOGIN-3">Forgot</a>
</form>
<div data-feature="none"><button>Decor</button></div>
<button>Orphan</button>
<span role="tab">T</span><a>plain</a>`;
  const { elements, byFeature } = scanFrameHtml(html);
  assert.equal(elements.length, 7);
  assert.deepEqual(
    elements.filter((e) => e.refs.length === 0).map((e) => e.tag).sort(),
    ["button", "span"]
  );
  assert.deepEqual([...byFeature.keys()].sort(), ["LOGIN-1", "LOGIN-2", "LOGIN-3"]);
  assert.equal(byFeature.get("LOGIN-1").length, 3);
});

test("check gates approval on behavior coverage but not draft or review", () => {
  const html =
    '<form data-feature="LOGIN-1"><input placeholder="Email"><button>Sign in</button></form><button>Help</button>';
  const feature = { id: "LOGIN-1", title: "Sign in", behavior: "Submits credentials; inline error on 401." };

  let res = checkWorkspace(specRepo({ status: "review", html, features: [feature] }));
  assert.equal(res.ok, true, res.problems.join("\n"));

  res = checkWorkspace(specRepo({ status: "approved", html, features: [feature] }));
  assert.equal(res.ok, false);
  assert.match(res.problems.join("\n"), /1 interactive element\(s\) have no data-feature/);

  const fixed = html.replace("<button>Help</button>", '<button data-feature="none">Help</button>');
  res = checkWorkspace(specRepo({ status: "approved", html: fixed, features: [feature] }));
  assert.equal(res.ok, true, res.problems.join("\n"));
  assert.equal(res.featureCount, 1);
});

test("check rejects incomplete, orphaned, open, and malformed features on approved frames", () => {
  const html = '<button data-feature="LOGIN-9">Go</button><button data-feature="LOGIN-1">Ok</button>';
  const res = checkWorkspace(
    specRepo({
      status: "approved",
      html,
      features: [
        { id: "LOGIN-1", title: "Ok" },
        { id: "LOGIN-2", title: "Remember", behavior: "Persists", open: "Persist across restart?" },
        { id: "bad", title: "x", behavior: "x" },
        { id: "LOGIN-3", title: "Cmd+Enter submits", behavior: "Same as Ok", global: true },
      ],
    })
  );
  assert.equal(res.ok, false);
  const joined = res.problems.join("\n");
  assert.match(joined, /unknown feature 'LOGIN-9'/);
  assert.match(joined, /'LOGIN-1' needs a behavior/);
  assert.match(joined, /'LOGIN-2' has an unresolved question: Persist across restart\?/);
  assert.match(joined, /'LOGIN-2' has no element with data-feature/);
  assert.match(joined, /invalid id 'bad'/);
  assert.doesNotMatch(joined, /'LOGIN-3' has no element/);
});

test("export-spec writes a Markdown spec per approved frame and refuses when check fails", () => {
  const root = specRepo({
    status: "approved",
    html: '<form data-feature="LOGIN-1"><button>Sign in</button></form>',
    features: [
      {
        id: "LOGIN-1",
        title: "Sign in",
        behavior: "Submits credentials.",
        states: ["loading: button disabled", "error: inline message"],
        rules: ["Email required"],
        data: "POST /session",
        adr: "ADR-0003.D1",
      },
      { id: "LOGIN-2", title: "Cmd+Enter submits", behavior: "Same as Sign in.", global: true },
    ],
  });
  assert.deepEqual(exportSpec(root), ["docs/design/login.md"]);
  const md = readFileSync(join(root, "docs/design/login.md"), "utf8");
  assert.match(md, /### LOGIN-1: Sign in/);
  assert.match(md, /\*\*Decision:\*\* ADR-0003\.D1/);
  assert.match(md, /\*\*States:\*\* loading: button disabled; error: inline message/);
  assert.match(md, /`<button>` "Sign in"/);
  assert.match(md, /none \(global rule\)/);
  assert.throws(() => exportSpec(root, { out: "../escape" }), /escapes workspace/);

  const bad = specRepo({ status: "approved", html: "<button>Go</button>", features: [] });
  assert.throws(() => exportSpec(bad), /check failed/);
  assert.equal(existsSync(join(bad, "docs/design")), false);

  const run = (args) => spawnSync(process.execPath, [cliPath, ...args], { encoding: "utf8" });
  const inv = run(["spec", "--target", bad, "--json"]);
  assert.equal(inv.status, 0, inv.stderr);
  assert.deepEqual(JSON.parse(inv.stdout)[0].elements.map((e) => e.refs), [[]]);
  assert.equal(run(["check", "--target", bad]).status, 1);
});

test("themeCssFromDesign maps DESIGN.md to shadcn aliases and Tailwind theme variables", () => {
  const css = themeCssFromDesign(
    readFileSync(resolve(here, "../skills/design/templates/DESIGN.md"), "utf8")
  );
  assert.match(css, /--color-\*: initial;/);
  assert.match(css, /--primary: var\(--color-accent\);/);
  assert.match(css, /--primary-foreground: var\(--color-accent-fg\);/);
  assert.match(css, /--input: var\(--color-border\);/);
  assert.match(css, /--color-primary: var\(--primary\);/);
  assert.match(css, /--color-success: var\(--color-success\);/);
  assert.match(css, /--radius-md: var\(--radius-md\);/);
  assert.match(css, /--font-sans: var\(--font-sans\);/);
  assert.match(css, /--spacing: var\(--space-unit\);/);
  assert.match(css, /body \{[^}]*font-size: var\(--body-size\);/);

  const root = tempRepo();
  bootstrapWorkspace(root);
  syncTokens(root);
  assert.equal(readFileSync(join(root, ".design/theme.css"), "utf8"), css);
  assert.match(readFileSync(join(root, ".design/tailwind.js"), "utf8"), /@tailwindcss\/browser@4\.\d+\.\d+/);

  const partial = themeCssFromDesign('---\ncolors:\n  bg: "#000"\n  fg: "#fff"\n---\n');
  assert.match(partial, /--color-background: var\(--background\);/);
  assert.doesNotMatch(partial, /--color-primary:/);
});

test("lintFrameHtml flags hand-written CSS, color literals and arbitrary values; data-allow exempts an element", () => {
  const issues = lintFrameHtml(`<html><head><style>.x { color: red }</style></head><body>
<div style="color:red" class="p-4">a</div>
<svg><path fill="#fff"/></svg>
<div class="h-[13px] hover:bg-[#fff] data-[on=true]:flex">b</div>
<div class="h-[13px]" data-allow="1px hairline">c</div>
</body></html>`);
  const count = (rule) => issues.filter((i) => i.rule === rule).length;
  assert.equal(count("missing-tailwind"), 1);
  assert.equal(count("missing-tokens"), 1);
  assert.equal(count("style-block"), 1);
  assert.equal(count("style-attr"), 1);
  assert.equal(count("color-literal"), 1);
  assert.equal(count("arbitrary-value"), 2);
  assert.equal(issues.find((i) => i.rule === "style-attr").line, 2);

  const clean = lintFrameHtml(
    '<head><link rel="stylesheet" href="../tokens.css"><script src="../tailwind.js"></script></head><body class="bg-background"><svg class="size-4"><path stroke="currentColor"/></svg></body>'
  );
  assert.deepEqual(clean, []);
});

test("check applies the design-system lint only to approved frames in Tailwind workspaces", () => {
  const root = specRepo({ status: "approved", html: '<button data-feature="none">Go</button>', features: [] });
  assert.equal(checkWorkspace(root).ok, true);

  writeFileSync(
    join(root, ".design/frames/a.html"),
    '<head><style>.b { color: red }</style></head><button data-feature="none" style="color:red">Go</button>'
  );
  const res = checkWorkspace(root);
  assert.equal(res.ok, false);
  assert.match(res.problems.join("\n"), /breaks the design system \(\d+ issue\(s\)\).*style="…"/);

  const manifest = JSON.parse(readFileSync(join(root, ".design/frames.json"), "utf8"));
  manifest.frames[0].status = "review";
  writeFileSync(join(root, ".design/frames.json"), JSON.stringify(manifest));
  assert.equal(checkWorkspace(root).ok, true);

  manifest.frames[0].status = "approved";
  writeFileSync(join(root, ".design/frames.json"), JSON.stringify(manifest));
  rmSync(join(root, ".design/tailwind.js"));
  assert.equal(checkWorkspace(root).ok, true);
});

function componentRepo(html, components, features = []) {
  const root = specRepo({ status: "draft", html, features });
  mkdirSync(join(root, ".design/components"), { recursive: true });
  for (const [name, body] of Object.entries(components)) {
    writeFileSync(join(root, `.design/components/${name}.html`), body);
  }
  return root;
}

test("bootstrap creates .design/components and expandIncludes keeps the slot element", () => {
  const root = componentRepo('<nav class="x" data-feature="NAV-1" data-include="nav"></nav>', {
    nav: '<a href="#">Home</a><div data-include="logo"></div>',
    logo: "<b>L</b>",
  });
  bootstrapWorkspace(root);
  assert.ok(existsSync(join(root, ".design/components")));
  const { html, errors } = expandIncludes(join(root, ".design"), '<nav class="x" data-include="nav"></nav>');
  assert.deepEqual(errors, []);
  assert.equal(html, '<nav class="x" data-include="nav"><a href="#">Home</a><div data-include="logo"><b>L</b></div></nav>');
});

test("spec inherits data-feature from the slot into the component's elements", () => {
  const root = componentRepo('<div data-feature="NAV-1" data-include="nav"></div>', { nav: "<button>Go</button>" });
  const r = spawnSync("node", [cliPath, "spec", "--target", root, "--json"], { encoding: "utf8" });
  const out = JSON.parse(r.stdout);
  const btn = out[0].elements.find((e) => e.tag === "button");
  assert.ok(btn && JSON.stringify(btn).includes("NAV-1"));
});

test("check reports missing, invalid-name and cyclic includes", () => {
  const missing = checkWorkspace(componentRepo('<div data-include="nope"></div>', {}));
  assert.match(missing.problems.join("\n"), /Missing component 'nope'/);
  const bad = checkWorkspace(componentRepo('<div data-include="../evil"></div>', {}));
  assert.match(bad.problems.join("\n"), /Invalid component name '..\/evil'/);
  const cyc = checkWorkspace(
    componentRepo('<div data-include="a"></div>', { a: '<i data-include="b"></i>', b: '<i data-include="a"></i>' })
  );
  assert.match(cyc.problems.join("\n"), /Cyclic include: a -> b -> a/);
});

test("check validates data-goto inside a component", () => {
  const res = checkWorkspace(componentRepo('<div data-include="nav"></div>', { nav: '<a data-goto="ghost">x</a>' }));
  assert.match(res.problems.join("\n"), /broken data-goto target 'ghost'/);
  const ok = checkWorkspace(componentRepo('<div data-include="nav"></div>', { nav: '<a data-goto="login">x</a>' }));
  assert.equal(ok.ok, true);
});

test("flatten inlines components, drops data-include, keeps slot attrs; missing component exits 1", () => {
  const root = componentRepo(
    '<nav data-include="topbar" data-goto="home" class="x"></nav>',
    { topbar: "<b>Brand</b>" }
  );
  const run = () => spawnSync("node", [cliPath, "flatten", "--target", root], { encoding: "utf8" });
  const ok = run();
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /\.design\/dist\/login\.html/);
  const out = readFileSync(join(root, ".design/dist/login.html"), "utf8");
  assert.match(out, /<b>Brand<\/b>/);
  assert.doesNotMatch(out, /data-include/);
  assert.match(out, /data-goto="home"/);
  assert.match(out, /class="x"/);

  rmSync(join(root, ".design/dist"), { recursive: true });
  rmSync(join(root, ".design/components/topbar.html"));
  const bad = run();
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Missing component 'topbar'/);
  assert.equal(existsSync(join(root, ".design/dist/login.html")), false);
});

test("lintFrameHtml flags raw-primitive: a primitive's classes without data-ui", () => {
  const head = '<head><link rel="stylesheet" href="../tokens.css"><script src="../tailwind.js"></script></head>';
  const prims = { "btn-primary": "rounded-md bg-primary px-3 text-primary-foreground", tag: "rounded-sm" };
  const issues = lintFrameHtml(
    `${head}<body><button class="rounded-md bg-primary px-3 text-primary-foreground mt-2">raw</button>` +
      '<button data-ui="btn-primary" class="mt-2">ok</button>' +
      '<button class="rounded-md bg-primary px-3 text-primary-foreground" data-allow="demo">allowed</button>' +
      '<span class="rounded-sm">single-token primitives are ignored</span></body>',
    prims
  );
  assert.deepEqual(issues.map((i) => i.rule), ["raw-primitive"]);
  assert.match(issues[0].msg, /btn-primary/);
});

test("VERSION constant matches plugin.json and the marketplace entry", () => {
  const market = JSON.parse(readFileSync(resolve(repoRoot, ".claude-plugin/marketplace.json"), "utf8"));
  const entry = market.plugins.find((p) => p.name === "design-studio");
  assert.equal(entry.version, pluginVersion);
  const ver = spawnSync(process.execPath, [cliPath, "version"], { encoding: "utf8" });
  assert.equal(ver.stdout.trim(), `design-studio ${pluginVersion}`);
});

test("CLI runs through a symlinked skill directory", () => {
  const dir = tempRepo();
  const link = join(dir, "design");
  symlinkSync(resolve(here, "../skills/design"), link, "dir");
  const target = tempRepo();
  const boot = spawnSync(process.execPath, [join(link, "scripts/studio.mjs"), "bootstrap", "--target", target], { encoding: "utf8" });
  assert.equal(boot.status, 0, boot.stderr);
  assert.match(boot.stdout, /created \.design\/index\.html/);
  assert.ok(existsSync(join(target, "DESIGN.md")));
});

test("previewHash tracks frame and theme content; previewCssState detects staleness", () => {
  const dir = tempRepo();
  try {
    const d = join(dir, ".design");
    mkdirSync(join(d, "frames"), { recursive: true });
    writeFileSync(join(d, "theme.css"), "@theme { --color-a: red; }");
    writeFileSync(join(d, "frames", "a.html"), "<p class=\"p-4\">a</p>");
    const h1 = previewHash(dir);
    assert.match(h1, /^[0-9a-f]{16}$/);
    assert.equal(previewHash(dir), h1);
    assert.equal(previewCssState(dir), "missing");
    writeFileSync(join(d, "preview.css"), `/* studio-hash: ${h1} */\n.p-4{padding:1rem}`);
    assert.equal(previewCssState(dir), "fresh");
    writeFileSync(join(d, "frames", "a.html"), "<p class=\"p-8\">a</p>");
    assert.notEqual(previewHash(dir), h1);
    assert.equal(previewCssState(dir), "stale");
    writeFileSync(join(d, "frames.json"), JSON.stringify({ frames: [{ id: "a", file: "frames/a.html" }] }));
    assert.match(checkWorkspace(dir).warnings.join("\n"), /preview\.css is stale/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
