#!/usr/bin/env node
// Local design-studio CLI (zero dependencies, Node 18+).
// Commands:
//   node studio.mjs bootstrap --target <repo> [--with-demo] [--overwrite <rel>]...
//   node studio.mjs sync-tokens --target <repo> [--design <path>]
//   node studio.mjs check --target <repo>
//   node studio.mjs spec --target <repo> [--frame <id>] [--json]
//   node studio.mjs export-spec --target <repo> [--frame <id>] [--out <rel>]
//   node studio.mjs lint --target <repo> [--frame <id>]
//   node studio.mjs consistency --target <repo> [--json]
//   node studio.mjs components --target <repo>
//   node studio.mjs flatten --target <repo> [--frame <id>] [--out <rel>]
//   node studio.mjs build-css --target <repo> [--force] [--watch]
//   node studio.mjs version
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, watch, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const skillRoot = resolve(here, "..");
// Keep in sync with .claude-plugin/plugin.json and marketplace.json (a test enforces it).
const VERSION = "3.1.0";
// Keep equal to the @tailwindcss/browser version pinned in templates/tailwind.js.
const TAILWIND_VERSION = "4.3.5";
const PREVIEW_INPUT = '@import "tailwindcss" source(none);\n@source "./frames";\n@import "./theme.css";\n';
const HASH_RE = /^\/\* studio-hash: ([0-9a-f]{16}) \*\//;
const VALID_STATUSES = new Set(["draft", "review", "approved"]);
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const INTERACTIVE_TAGS = new Set(["button", "textarea", "select", "form", "summary"]);
const INTERACTIVE_ROLES = new Set([
  "button", "tab", "switch", "checkbox", "radio", "menuitem", "menuitemcheckbox", "menuitemradio",
  "option", "link", "combobox", "slider", "textbox", "searchbox",
]);
const FEATURE_ID_RE = /^[A-Z][A-Z0-9]*-\d+$/;
const COLOR_ATTRS = ["fill", "stroke", "stop-color", "flood-color", "color"];
const COLOR_LITERAL_RE = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i;
// shadcn semantic color names -> DESIGN.md color keys. The first key present wins; a name
// with no key present is omitted, so its utilities do not exist and the lint catches them.
const SHADCN_ALIASES = {
  background: ["bg"],
  foreground: ["fg"],
  card: ["surface"],
  "card-foreground": ["fg"],
  popover: ["surface-elevated"],
  "popover-foreground": ["fg"],
  primary: ["accent"],
  "primary-foreground": ["accent-fg"],
  secondary: ["surface"],
  "secondary-foreground": ["fg"],
  muted: ["surface-elevated"],
  "muted-foreground": ["fg-muted"],
  accent: ["surface-elevated"],
  "accent-foreground": ["fg"],
  destructive: ["danger"],
  border: ["border"],
  input: ["input", "border"],
  ring: ["ring", "fg-muted"],
  sidebar: ["surface"],
  "sidebar-foreground": ["fg"],
  "sidebar-primary": ["accent"],
  "sidebar-primary-foreground": ["accent-fg"],
  "sidebar-accent": ["surface-elevated"],
  "sidebar-accent-foreground": ["fg"],
  "sidebar-border": ["border"],
  "sidebar-ring": ["ring", "fg-muted"],
};

export function safeRelPath(label, p) {
  if (typeof p !== "string" || !p.trim()) throw new Error(`${label} must be a non-empty relative path`);
  if (isAbsolute(p)) throw new Error(`${label} must be relative: ${p}`);
  const norm = normalize(p).replace(/\\/g, "/");
  if (norm === ".." || norm.startsWith("../") || norm.includes("/../")) {
    throw new Error(`${label} escapes workspace: ${p}`);
  }
  return norm;
}

function unquote(raw) {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function stripInlineComment(raw) {
  let quote = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote && raw[i - 1] !== "\\") quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

export function parseDesignFrontmatter(markdown) {
  const m = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) throw new Error("DESIGN.md is missing YAML frontmatter (--- ... ---)");

  const result = {};
  let section = null;
  for (const rawLine of m[1].split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith("#")) continue;
    const indent = rawLine.match(/^(\s*)/)[1].length;
    const cleaned = stripInlineComment(rawLine);
    const colonIdx = cleaned.indexOf(":");
    if (colonIdx === -1) continue;

    const key = cleaned.slice(0, colonIdx).trim();
    const val = cleaned.slice(colonIdx + 1).trim();

    if (indent === 0) {
      if (!val) {
        section = key;
        result[section] = {};
      } else {
        section = null;
        result[key] = unquote(val);
      }
    } else if (section) {
      result[section][key] = unquote(val);
    }
  }
  return result;
}

export function tokensCssFromDesign(markdown) {
  const fm = parseDesignFrontmatter(markdown);
  const lines = [":root {"];
  const emitSection = (sectionName, prefix) => {
    const obj = fm[sectionName];
    if (!obj || typeof obj !== "object") return;
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined && v !== "") lines.push(`  --${prefix}${k}: ${v};`);
    }
  };
  emitSection("colors", "color-");
  emitSection("typography", "");
  emitSection("radii", "radius-");
  emitSection("spacing", "space-");
  emitSection("motion", "motion-");

  if (lines.length === 1) throw new Error("DESIGN.md frontmatter defines no token sections");
  lines.push("}", "");
  return lines.join("\n");
}

// Tailwind v4 theme for the Play CDN preview, generated from the same frontmatter as tokens.css.
// `@theme inline` makes each utility resolve to var(--...) of tokens.css, so live token edits
// in the Studio still reach the frames. Default colors are reset: a class outside the palette
// generates nothing and is reported as unknown.
export function themeCssFromDesign(markdown) {
  const fm = parseDesignFrontmatter(markdown);
  const present = (section) => Object.entries(fm[section] ?? {}).filter(([, v]) => v !== undefined && v !== "").map(([k]) => k);
  const colors = new Set(present("colors"));

  const aliases = [];
  for (const [name, sources] of Object.entries(SHADCN_ALIASES)) {
    const source = sources.find((s) => colors.has(s));
    if (source) aliases.push([name, source]);
  }
  const aliased = new Set(aliases.map(([name]) => name));

  const theme = ["  --color-*: initial;", "  --color-white: #fff;", "  --color-black: #000;"];
  for (const [name] of aliases) theme.push(`  --color-${name}: var(--${name});`);
  for (const key of colors) if (!aliased.has(key)) theme.push(`  --color-${key}: var(--color-${key});`);
  for (const key of present("radii")) theme.push(`  --radius-${key}: var(--radius-${key});`);
  for (const key of present("typography")) if (/^(font|text|leading|tracking)-/.test(key)) theme.push(`  --${key}: var(--${key});`);
  if (fm.spacing?.unit) theme.push("  --spacing: var(--space-unit);");

  const out = ["/* generated from DESIGN.md by design-studio sync-tokens; do not edit */"];
  if (aliases.length) out.push(":root {", ...aliases.map(([name, source]) => `  --${name}: var(--color-${source});`), "}", "");
  out.push("@theme inline {", ...theme, "}");

  const base = [];
  if (aliased.has("border") || aliased.has("ring")) {
    const decls = [aliased.has("border") && "border-color: var(--border);", aliased.has("ring") && "outline-color: var(--ring);"].filter(Boolean);
    base.push(`  *, ::after, ::before { ${decls.join(" ")} }`);
  }
  const body = [
    aliased.has("background") && "background: var(--background);",
    aliased.has("foreground") && "color: var(--foreground);",
    fm.typography?.["font-sans"] && "font-family: var(--font-sans);",
    fm.typography?.["body-size"] && "font-size: var(--body-size);",
  ].filter(Boolean);
  if (body.length) base.push(`  body { ${body.join(" ")} }`);
  if (base.length) out.push("", "@layer base {", ...base, "}");
  out.push("");
  return out.join("\n");
}

export function syncTokens(targetDir, designRel = "DESIGN.md") {
  const root = resolve(targetDir);
  const designPath = join(root, safeRelPath("design", designRel));
  if (!existsSync(designPath)) {
    throw new Error(`Missing ${designRel} at ${designPath}`);
  }
  const md = readFileSync(designPath, "utf8");
  const css = tokensCssFromDesign(md);
  const theme = themeCssFromDesign(md);
  const outPath = join(root, ".design/tokens.css");
  const themePath = join(root, ".design/theme.css");
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, css);
  writeFileSync(themePath, theme);
  return { outPath, themePath, tokenCount: (css.match(/^\s+--/gm) || []).length };
}

export function bootstrapWorkspace(targetDir, { withDemo = false, overwrite = new Set() } = {}) {
  const root = resolve(targetDir);
  if (!existsSync(root)) throw new Error(`Target directory does not exist: ${root}`);

  const readSkill = (rel) => readFileSync(join(skillRoot, rel), "utf8");
  const files = [
    { rel: "DESIGN.md", text: readSkill("templates/DESIGN.md") },
    { rel: ".design/index.html", text: readSkill("assets/studio.html") },
    { rel: ".design/tailwind.js", text: readSkill("templates/tailwind.js") },
  ];

  if (withDemo) {
    files.push({ rel: ".design/frames.json", text: readSkill("templates/demo/frames.json") });
    const demoDir = join(skillRoot, "templates/demo/frames");
    for (const name of readdirSync(demoDir).sort()) {
      if (name.endsWith(".html")) {
        files.push({ rel: `.design/frames/${name}`, text: readSkill(`templates/demo/frames/${name}`) });
      }
    }
  } else {
    files.push({
      rel: ".design/frames.json",
      text: `${JSON.stringify({ project: "Workspace", frames: [] }, null, 2)}\n`,
    });
  }

  mkdirSync(join(root, ".design/frames"), { recursive: true });
  mkdirSync(join(root, ".design/components"), { recursive: true });
  const results = [];
  for (const f of files) {
    const abs = join(root, f.rel);
    let state = "created";
    if (existsSync(abs)) {
      if (readFileSync(abs, "utf8") === f.text) {
        results.push({ rel: f.rel, state: "unchanged" });
        continue;
      }
      if (!overwrite.has(f.rel)) {
        results.push({ rel: f.rel, state: "differs" });
        continue;
      }
      state = "overwritten";
    }
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.text);
    results.push({ rel: f.rel, state });
  }
  return results;
}

const COMPONENT_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const MAX_INCLUDE_DEPTH = 8;
const SLOT_RE = /<([a-zA-Z][\w-]*)\b([^>]*?\sdata-include\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*)>\s*<\/\1\s*>/g;

// Expands `<X data-include="name"></X>` slots with .design/components/<name>.html. The slot element is
// kept (its attributes still apply); only its content is replaced. Returns { html, errors, used }.
export function expandIncludes(designDir, html) {
  const errors = [];
  const used = new Set();
  const expand = (src, stack) =>
    src.replace(SLOT_RE, (whole, tag, attrs, dq, sq) => {
      const name = dq ?? sq;
      if (!COMPONENT_NAME_RE.test(name)) {
        errors.push(`Invalid component name '${name}' in data-include (expected ${COMPONENT_NAME_RE})`);
        return whole;
      }
      if (stack.includes(name)) {
        errors.push(`Cyclic include: ${[...stack, name].join(" -> ")}`);
        return whole;
      }
      if (stack.length >= MAX_INCLUDE_DEPTH) {
        errors.push(`Include depth exceeds ${MAX_INCLUDE_DEPTH}: ${[...stack, name].join(" -> ")}`);
        return whole;
      }
      const file = join(designDir, "components", `${name}.html`);
      if (!existsSync(file)) {
        errors.push(`Missing component '${name}' (.design/components/${name}.html)`);
        return whole;
      }
      used.add(name);
      return `<${tag}${attrs}>${expand(readFileSync(file, "utf8"), [...stack, name])}</${tag}>`;
    });
  const out = expand(html, []);
  return { html: out, errors: [...new Set(errors)], used: [...used] };
}

export function extractGotoTargets(html) {
  const targets = new Set();
  const attrRe = /data-goto\s*=\s*(?:"([^"]+)"|'([^']+)')/g;
  let m;
  while ((m = attrRe.exec(html)) !== null) targets.add((m[1] ?? m[2]).trim());

  const msgRe = /studio:goto['"]\s*,\s*to\s*:\s*['"]([^'"]+)['"]/g;
  while ((m = msgRe.exec(html)) !== null) targets.add(m[1].trim());
  return [...targets];
}

export function checkWorkspace(targetDir) {
  const root = resolve(targetDir);
  const designDir = join(root, ".design");
  const manifestPath = join(designDir, "frames.json");
  const problems = [];

  if (!existsSync(manifestPath)) {
    return { ok: false, frameCount: 0, linkCount: 0, problems: ["Missing .design/frames.json"] };
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (err) {
    return { ok: false, frameCount: 0, linkCount: 0, problems: [`Invalid .design/frames.json: ${err.message}`] };
  }

  if (!manifest || !Array.isArray(manifest.frames)) {
    return { ok: false, frameCount: 0, linkCount: 0, problems: [".design/frames.json must contain a frames array"] };
  }

  const ids = new Set();
  const featureOwner = new Map();
  for (const f of manifest.frames) {
    if (!f || typeof f.id !== "string" || !f.id.trim()) {
      problems.push("Frame entry is missing a non-empty string id");
      continue;
    }
    if (ids.has(f.id)) problems.push(`Duplicate frame id '${f.id}'`);
    ids.add(f.id);
    if (f.status && !VALID_STATUSES.has(f.status)) {
      problems.push(`Frame '${f.id}' has invalid status '${f.status}' (expected draft|review|approved)`);
    }
    if (f.features !== undefined && !Array.isArray(f.features)) {
      problems.push(`Frame '${f.id}' features must be an array`);
    } else {
      for (const ft of f.features ?? []) {
        if (!ft || typeof ft.id !== "string" || !FEATURE_ID_RE.test(ft.id)) {
          problems.push(`Frame '${f.id}' has a feature with invalid id '${ft?.id ?? ""}' (expected e.g. LOGIN-1)`);
        } else if (featureOwner.has(ft.id)) {
          problems.push(`Duplicate feature id '${ft.id}' (frames '${featureOwner.get(ft.id)}' and '${f.id}')`);
        } else {
          featureOwner.set(ft.id, f.id);
        }
      }
    }
  }

  if (manifest.entry && !ids.has(manifest.entry)) {
    problems.push(`Manifest entry '${manifest.entry}' does not match any frame id`);
  }

  let linkCount = 0;
  let featureCount = 0;
  // Lint is enforced only in workspaces that have the Tailwind preview loader (`bootstrap` writes it).
  const tailwindMode = existsSync(join(designDir, "tailwind.js"));
  for (const f of manifest.frames) {
    if (!f || !f.id) continue;
    let relFile;
    try {
      relFile = safeRelPath(`frame '${f.id}' file`, f.file);
    } catch (err) {
      problems.push(err.message);
      continue;
    }

    const absFile = resolve(designDir, relFile);
    if (relative(designDir, absFile).startsWith("..")) {
      problems.push(`Frame '${f.id}' file escapes .design/: ${f.file}`);
      continue;
    }
    if (!existsSync(absFile)) {
      problems.push(`Frame '${f.id}' file not found: .design/${relFile}`);
      continue;
    }

    if (Array.isArray(f.links)) {
      for (const lk of f.links) {
        linkCount += 1;
        if (!lk || typeof lk.to !== "string" || !ids.has(lk.to)) {
          problems.push(`Frame '${f.id}' link points to unknown frame '${lk?.to ?? ""}'`);
        }
      }
    }

    const inc = expandIncludes(designDir, readFileSync(absFile, "utf8"));
    for (const e of inc.errors) problems.push(`Frame '${f.id}' (${relFile}): ${e}`);
    const html = inc.html;
    for (const target of extractGotoTargets(html)) {
      if (!ids.has(target)) {
        problems.push(`Frame '${f.id}' (${relFile}) has broken data-goto target '${target}'`);
      }
    }

    const features = Array.isArray(f.features)
      ? f.features.filter((ft) => ft && typeof ft.id === "string" && FEATURE_ID_RE.test(ft.id))
      : [];
    const scan = scanFrameHtml(html);
    const defined = new Set(features.map((ft) => ft.id));
    for (const ref of scan.byFeature.keys()) {
      if (!defined.has(ref)) problems.push(`Frame '${f.id}' (${relFile}) references unknown feature '${ref}'`);
    }
    featureCount += features.length;
    if (f.status === "approved") {
      problems.push(...approvalProblems(f, relFile, features, scan));
      if (tailwindMode) problems.push(...lintProblems(f, relFile, html, loadPrimitives(targetDir)));
    }
  }

  const warnings = [];
  if (previewCssState(targetDir) === "stale") warnings.push("preview.css is stale (frames or theme changed); run: node studio.mjs build-css");

  return { ok: problems.length === 0, frameCount: manifest.frames.length, linkCount, featureCount, problems, warnings };
}

function parseAttrs(src) {
  const attrs = {};
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(src)) !== null) attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return attrs;
}

function isInteractive(tag, attrs) {
  if (tag === "input") return (attrs.type ?? "text").toLowerCase() !== "hidden";
  if (tag === "a") {
    if ("href" in attrs) return true;
  } else if (INTERACTIVE_TAGS.has(tag)) {
    return true;
  }
  return "data-goto" in attrs || INTERACTIVE_ROLES.has((attrs.role ?? "").toLowerCase());
}

function elementLabel(src, tag, attrs, tagEnd) {
  let label = attrs["aria-label"] ?? attrs.title ?? attrs.placeholder ?? attrs.value;
  if (!label && !VOID_TAGS.has(tag)) {
    const close = src.indexOf(`</${tag}`, tagEnd);
    const chunk = src.slice(tagEnd, close === -1 ? tagEnd + 200 : Math.min(close, tagEnd + 400));
    label = chunk.replace(/<[^>]*>/g, " ");
  }
  label = (label || attrs.name || attrs.id || "").replace(/\s+/g, " ").trim();
  return label.length > 48 ? `${label.slice(0, 47)}…` : label;
}

// Scans a frame for interactive elements and `data-feature` annotations.
// `data-feature` takes one or more feature ids (space/comma separated) or "none", and is
// inherited by descendants until a nearer ancestor overrides it.
export function scanFrameHtml(html) {
  const src = html.replace(
    /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>/gi,
    (m) => m.replace(/[^\n]/g, " ")
  );
  const tagRe = /<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
  const elements = [];
  const byFeature = new Map();
  const stack = [];
  let line = 1;
  let last = 0;
  let m;
  while ((m = tagRe.exec(src)) !== null) {
    for (let i = last; i < m.index; i++) if (src.charCodeAt(i) === 10) line++;
    last = m.index;
    const tag = m[2].toLowerCase();
    if (m[1]) {
      const at = stack.findLastIndex((s) => s.tag === tag);
      if (at !== -1) stack.length = at;
      continue;
    }
    const attrs = parseAttrs(m[3].replace(/\/\s*$/, ""));
    const own = "data-feature" in attrs ? attrs["data-feature"].split(/[\s,]+/).filter(Boolean) : [];
    const refs = own.length ? own : stack.length ? stack[stack.length - 1].refs : [];
    const interactive = isInteractive(tag, attrs);
    if (interactive || own.length) {
      const el = { tag, line, label: elementLabel(src, tag, attrs, tagRe.lastIndex), refs, interactive };
      if (interactive) elements.push(el);
      for (const r of interactive ? refs : own) {
        if (r === "none") continue;
        if (!byFeature.has(r)) byFeature.set(r, []);
        byFeature.get(r).push(el);
      }
    }
    if (!VOID_TAGS.has(tag) && !/\/\s*$/.test(m[3])) stack.push({ tag, refs });
  }
  return { elements, byFeature };
}

function approvalProblems(f, relFile, features, scan) {
  const out = [];
  for (const ft of features) {
    const at = `Frame '${f.id}' feature '${ft.id}'`;
    if (typeof ft.title !== "string" || !ft.title.trim()) out.push(`${at} needs a title`);
    if (typeof ft.behavior !== "string" || !ft.behavior.trim()) out.push(`${at} needs a behavior`);
    if (ft.open) out.push(`${at} has an unresolved question${typeof ft.open === "string" ? `: ${ft.open}` : ""}`);
    if (ft.global !== true && !scan.byFeature.has(ft.id)) {
      out.push(`${at} has no element with data-feature="${ft.id}" (set "global": true for shortcuts, responsive or persistence rules)`);
    }
  }
  const missing = scan.elements.filter((e) => e.refs.length === 0);
  if (missing.length) {
    const lines = missing.slice(0, 10).map((e) => e.line).join(", ");
    out.push(
      `Frame '${f.id}' (${relFile}) is approved but ${missing.length} interactive element(s) have no data-feature (lines ${lines}${missing.length > 10 ? ", …" : ""}); run 'spec --frame ${f.id}'`
    );
  }
  return out;
}

const blankOut = (m) => m.replace(/[^\n]/g, " ");

function splitTopLevel(token, sep) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of token) {
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth--;
    if (ch === sep && depth === 0) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  return parts;
}

// Static design-system checks for a frame written with Tailwind utility classes.
// An element with a non-empty `data-allow="reason"` is exempt from the per-element rules.
// Whether every class actually generates CSS is only known in a browser: the preview loader
// writes unknown classes to <html data-studio-unknown-classes>.
export function lintFrameHtml(html, primitives = {}) {
  const issues = [];
  const prims = primitiveSigns(primitives);
  const text = html.replace(/<!--[\s\S]*?-->/g, blankOut);
  const lineAt = (idx) => text.slice(0, idx).split("\n").length;

  if (!/<script\b[^>]*\bsrc\s*=\s*["'][^"']*tailwind\.js/i.test(text)) {
    issues.push({ line: 1, rule: "missing-tailwind", msg: 'missing <script src="../tailwind.js"></script> in <head>' });
  }
  if (!/<link\b[^>]*tokens\.css/i.test(text)) {
    issues.push({ line: 1, rule: "missing-tokens", msg: 'missing <link rel="stylesheet" href="../tokens.css"> in <head>' });
  }
  for (const m of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
    if (m[1].replace(/\/\*[\s\S]*?\*\//g, "").includes("{")) {
      issues.push({ line: lineAt(m.index), rule: "style-block", msg: "hand-written CSS in <style>; use utility classes (theme changes belong in DESIGN.md)" });
    }
  }

  const markup = text.replace(/<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>/gi, blankOut);
  const tagRe = /<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
  let m;
  while ((m = tagRe.exec(markup)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = parseAttrs(m[2].replace(/\/\s*$/, ""));
    if ((attrs["data-allow"] ?? "").trim()) continue;
    const line = lineAt(m.index);
    const raw = "data-ui" in attrs ? null : rawPrimitive(attrs.class, prims);
    if (raw) issues.push({ line, rule: "raw-primitive", msg: `<${tag}> repeats the classes of primitive '${raw}'; write data-ui="${raw}" plus layout classes only` });
    if ("style" in attrs) issues.push({ line, rule: "style-attr", msg: `style="…" on <${tag}>; use utility classes` });
    for (const a of COLOR_ATTRS) {
      if (a in attrs && COLOR_LITERAL_RE.test(attrs[a])) {
        issues.push({ line, rule: "color-literal", msg: `${a}="${attrs[a]}" on <${tag}>; use currentColor or a theme color class` });
      }
    }
    for (const token of (attrs.class ?? "").split(/\s+/).filter(Boolean)) {
      if (splitTopLevel(token, ":").pop().includes("[")) {
        issues.push({ line, rule: "arbitrary-value", msg: `arbitrary value '${token}'; use a theme utility or add data-allow="reason"` });
      }
    }
  }
  return issues;
}

function lintProblems(f, relFile, html, primitives) {
  const issues = lintFrameHtml(html, primitives);
  if (!issues.length) return [];
  const shown = issues.slice(0, 8).map((i) => `L${i.line} ${i.msg}`).join("; ");
  return [
    `Frame '${f.id}' (${relFile}) is approved but breaks the design system (${issues.length} issue(s)): ${shown}${issues.length > 8 ? "; …" : ""}; run 'lint --frame ${f.id}'`,
  ];
}

function readFrames(targetDir, frameId) {
  const designDir = join(resolve(targetDir), ".design");
  const manifestPath = join(designDir, "frames.json");
  if (!existsSync(manifestPath)) throw new Error("Missing .design/frames.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const frames = (manifest.frames ?? []).filter((f) => !frameId || f.id === frameId);
  if (frameId && frames.length === 0) throw new Error(`Unknown frame '${frameId}'`);
  return frames.map((f) => {
    const rel = safeRelPath(`frame '${f.id}' file`, f.file);
    const abs = resolve(designDir, rel);
    if (relative(designDir, abs).startsWith("..")) throw new Error(`Frame '${f.id}' file escapes .design/: ${f.file}`);
    if (!existsSync(abs)) throw new Error(`Frame '${f.id}' file not found: .design/${rel}`);
    return { f, rel, html: expandIncludes(designDir, readFileSync(abs, "utf8")).html };
  });
}

export function inventoryWorkspace(targetDir, frameId) {
  return readFrames(targetDir, frameId).map(({ f, rel, html }) => ({
    id: f.id,
    status: f.status ?? "draft",
    file: rel,
    features: Array.isArray(f.features) ? f.features : [],
    elements: scanFrameHtml(html).elements,
  }));
}

export function lintWorkspace(targetDir, frameId) {
  const primitives = loadPrimitives(targetDir);
  return readFrames(targetDir, frameId).map(({ f, rel, html }) => ({
    id: f.id,
    status: f.status ?? "draft",
    file: rel,
    issues: lintFrameHtml(html, primitives),
  }));
}

// Shared primitives live in .design/ui.json: { "primitives": { "btn-primary": "<class string>", ... } }.
// Pages write data-ui="btn-primary" plus layout-only classes; a tag that repeats a primitive's
// whole class string without data-ui is the drift the `raw-primitive` lint rule catches.
export function loadPrimitives(targetDir) {
  const p = join(resolve(targetDir), ".design", "ui.json");
  if (!existsSync(p)) return {};
  const prims = JSON.parse(readFileSync(p, "utf8")).primitives;
  const ok = (v) => typeof v === "string" || (v && typeof v.class === "string" && (v.sign === undefined || Array.isArray(v.sign)));
  if (!prims || typeof prims !== "object" || !Object.values(prims).every(ok)) {
    throw new Error('.design/ui.json must be { "primitives": { "<name>": "<class string>" | { "class": "...", "sign": ["token", ...] } } }');
  }
  return prims;
}

// Signature = the tokens whose presence, without data-ui, marks a raw copy. Default: the whole
// class string when it has at least MIN_SIGN tokens (short ones like "text-sm text-muted-foreground"
// match unrelated elements). A primitive may list its own `sign` tokens to opt in.
const MIN_SIGN = 4;
function primitiveSigns(primitives) {
  return Object.entries(primitives)
    .map(([name, v]) => {
      const toks = typeof v === "string" ? v.split(/\s+/).filter(Boolean) : (v.sign ?? v.class.split(/\s+/).filter(Boolean));
      return [name, new Set(toks), typeof v === "string" || !v.sign ? MIN_SIGN : 1];
    })
    .filter(([, set, min]) => set.size >= min)
    .map(([name, set]) => [name, set])
    .sort((a, b) => b[1].size - a[1].size);
}

function rawPrimitive(cls, signs) {
  const toks = new Set((cls ?? "").split(/\s+/).filter(Boolean));
  for (const [name, set] of signs) if ([...set].every((t) => toks.has(t))) return name;
  return null;
}

// Per primitive: data-ui uses, raw uses, and distinct class strings among all matching tags.
export function consistencyReport(targetDir, frameId) {
  const primitives = loadPrimitives(targetDir);
  const signs = primitiveSigns(primitives);
  const rows = new Map(Object.keys(primitives).map((n) => [n, { name: n, uses: 0, raw: 0, variants: new Set() }]));
  for (const { html } of readFrames(targetDir, frameId)) {
    for (const t of html.replace(/<!--[\s\S]*?-->/g, blankOut).matchAll(/<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g)) {
      const attrs = parseAttrs(t[2].replace(/\/\s*$/, ""));
      const ui = attrs["data-ui"];
      const raw = ui ? null : rawPrimitive(attrs.class, signs);
      const row = rows.get(ui || raw);
      if (!row) continue;
      if (ui) row.uses++; else row.raw++;
      row.variants.add((attrs.class ?? "").split(/\s+/).filter(Boolean).sort().join(" "));
    }
  }
  return [...rows.values()].map((r) => ({ name: r.name, uses: r.uses, raw: r.raw, variants: r.variants.size }));
}

// Writes .design/frames/components.html: one cell per primitive, generated from ui.json.
export function writeComponentsFrame(targetDir) {
  const prims = Object.fromEntries(Object.entries(loadPrimitives(targetDir)).map(([n, v]) => [n, typeof v === "string" ? v : v.class]));
  if (!Object.keys(prims).length) throw new Error("No primitives: create .design/ui.json first");
  const esc = (v) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const cells = Object.entries(prims).map(([n, c]) =>
    `    <div class="flex flex-col gap-2"><div class="flex min-h-12 items-center"><div data-ui="${n}" class="${esc(c)}">${esc(n)}</div></div><p class="font-mono text-sm text-muted-foreground">${esc(n)}</p></div>`);
  const html = `<!doctype html>
<html><head>
  <link rel="stylesheet" href="../tokens.css">
  <script src="../tailwind.js"></script>
</head>
<body class="bg-background p-8 text-foreground">
  <!-- Generated by 'studio.mjs components' from .design/ui.json. Do not hand-edit. -->
  <div class="grid grid-cols-4 gap-8">
${cells.join("\n")}
  </div>
</body></html>
`;
  const rel = ".design/frames/components.html";
  mkdirSync(join(resolve(targetDir), ".design", "frames"), { recursive: true });
  writeFileSync(join(resolve(targetDir), rel), html);
  return rel;
}

// data-ui names used in a frame, for export-spec (dev maps each to a components/ui/*.tsx).
function uiNames(html) {
  const out = new Set();
  for (const m of html.matchAll(/\bdata-ui\s*=\s*["']([^"']+)["']/g)) out.add(m[1]);
  return [...out].sort();
}

function featureMarkdown(ft, els) {
  const list = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(String);
  const out = [`### ${ft.id}: ${ft.title}`, ""];
  if (ft.adr) out.push(`- **Decision:** ${ft.adr}`);
  if (ft.trigger) out.push(`- **Trigger:** ${ft.trigger}`);
  out.push(`- **Behavior:** ${ft.behavior}`);
  const states = list(ft.states);
  if (states.length) out.push(`- **States:** ${states.join("; ")}`);
  const rules = list(ft.rules);
  if (rules.length) {
    out.push("- **Rules:**");
    for (const r of rules) out.push(`  - ${r}`);
  }
  if (ft.data) out.push(`- **Data source:** ${ft.data}`);
  const seen = [...new Set(els.map((e) => `\`<${e.tag}>\`${e.label ? ` "${e.label}"` : ""}`))];
  const shown = seen.slice(0, 8).join(", ") + (seen.length > 8 ? `, +${seen.length - 8} more` : "");
  out.push(`- **Elements:** ${seen.length ? shown : ft.global ? "none (global rule)" : "none"}`);
  return out.join("\n");
}

function frameSpecMarkdown(f, scan, ui = []) {
  const out = [
    `# ${f.title ?? f.id} (\`${f.id}\`)`,
    "",
    `Generated by \`design-studio export-spec\` from \`.design/${f.file}\`. Edit the features in \`.design/frames.json\` and re-export; do not hand-edit this file.`,
    "",
    `- **Status:** ${f.status}`,
  ];
  if (f.viewport) out.push(`- **Viewport:** ${f.viewport.width}×${f.viewport.height}`);
  if (f.notes) out.push(`- **Notes:** ${f.notes}`);
  if (Array.isArray(f.links) && f.links.length) {
    out.push("", "## Navigation", "");
    for (const lk of f.links) out.push(`- ${lk.label ? `${lk.label} → ` : ""}\`${lk.to}\``);
  }
  if (ui.length) out.push("", "## UI primitives", "", "Map each `data-ui` name to its component (for example `components/ui/*.tsx`):", "", ...ui.map((n) => `- \`${n}\``));
  out.push("", "## Features", "");
  for (const ft of f.features) out.push(featureMarkdown(ft, scan.byFeature.get(ft.id) ?? []), "");
  return `${out.join("\n").trimEnd()}\n`;
}

// Writes a tracked Markdown spec per approved frame. Refuses to run while `check` fails.
export function exportSpec(targetDir, { out = "docs/design", frame } = {}) {
  const root = resolve(targetDir);
  const outRel = safeRelPath("--out", out).replace(/\/+$/, "");
  const res = checkWorkspace(root);
  if (!res.ok) throw new Error(`check failed, fix before exporting:\n- ${res.problems.join("\n- ")}`);
  const designDir = join(root, ".design");
  const manifest = JSON.parse(readFileSync(join(designDir, "frames.json"), "utf8"));
  if (frame) {
    const f = manifest.frames.find((x) => x.id === frame);
    if (!f) throw new Error(`Unknown frame '${frame}'`);
    if (f.status !== "approved") throw new Error(`Frame '${frame}' is not approved (status: ${f.status ?? "draft"})`);
  }
  const written = [];
  for (const f of manifest.frames) {
    if (frame ? f.id !== frame : f.status !== "approved") continue;
    if (!Array.isArray(f.features) || f.features.length === 0) continue;
    if (!/^[A-Za-z0-9][\w.-]*$/.test(f.id)) throw new Error(`Frame id '${f.id}' is not usable as a file name`);
    const html = expandIncludes(designDir, readFileSync(resolve(designDir, f.file), "utf8")).html;
    const scan = scanFrameHtml(html);
    const rel = `${outRel}/${f.id}.md`;
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), frameSpecMarkdown(f, scan, uiNames(html)));
    written.push(rel);
  }
  return written;
}

// Writes each frame with components inlined to .design/dist/<id>.html. Slots lose `data-include`
// so the preview loader will not expand them again. Writes nothing if any include fails.
export function flattenFrames(targetDir, { frame, out } = {}) {
  const designDir = join(resolve(targetDir), ".design");
  const manifestPath = join(designDir, "frames.json");
  if (!existsSync(manifestPath)) throw new Error("Missing .design/frames.json");
  const frames = (JSON.parse(readFileSync(manifestPath, "utf8")).frames ?? []).filter((f) => !frame || f.id === frame);
  if (frame && frames.length === 0) throw new Error(`Unknown frame '${frame}'`);
  if (out !== undefined && frames.length !== 1) throw new Error("--out needs a single frame (use --frame <id>)");
  const outRel = out !== undefined ? safeRelPath("--out", out) : null;
  const outputs = [];
  const errors = [];
  for (const f of frames) {
    if (!/^[A-Za-z0-9][\w.-]*$/.test(f.id)) throw new Error(`Frame id '${f.id}' is not usable as a file name`);
    const rel = safeRelPath(`frame '${f.id}' file`, f.file);
    const abs = resolve(designDir, rel);
    if (relative(designDir, abs).startsWith("..")) throw new Error(`Frame '${f.id}' file escapes .design/: ${f.file}`);
    if (!existsSync(abs)) throw new Error(`Frame '${f.id}' file not found: .design/${rel}`);
    const res = expandIncludes(designDir, readFileSync(abs, "utf8"));
    errors.push(...res.errors.map((e) => `${f.id}: ${e}`));
    const html = res.html.replace(/(<[a-zA-Z][\w-]*\b[^>]*?)\sdata-include\s*=\s*(?:"[^"]*"|'[^']*')/g, "$1");
    outputs.push({ path: outRel ?? `.design/dist/${f.id}.html`, html });
  }
  if (errors.length) throw Object.assign(new Error(errors.join("\n")), { flattenErrors: errors });
  const root = resolve(targetDir);
  for (const o of outputs) {
    mkdirSync(dirname(join(root, o.path)), { recursive: true });
    writeFileSync(join(root, o.path), o.html);
  }
  return outputs.map((o) => o.path);
}

function listHtml(dir, base = dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...listHtml(full, base));
    else if (e.name.endsWith(".html")) out.push(relative(base, full).split("\\").join("/"));
  }
  return out;
}

// First 16 hex of sha256 over sorted frames/**/*.html + theme.css + preview.in.css.
export function previewHash(targetDir) {
  const designDir = join(resolve(targetDir), ".design");
  const h = createHash("sha256");
  for (const rel of listHtml(join(designDir, "frames")).sort()) {
    h.update(`frame:${rel}\0`).update(readFileSync(join(designDir, "frames", rel))).update("\0");
  }
  for (const f of ["theme.css", "preview.in.css"]) {
    h.update(`${f}\0`);
    if (existsSync(join(designDir, f))) h.update(readFileSync(join(designDir, f)));
    h.update("\0");
  }
  return h.digest("hex").slice(0, 16);
}

// "missing" (no preview.css), "stale" (hash differs or unstamped) or "fresh".
export function previewCssState(targetDir) {
  const css = join(resolve(targetDir), ".design", "preview.css");
  if (!existsSync(css)) return "missing";
  const m = HASH_RE.exec(readFileSync(css, "utf8").split("\n", 1)[0]);
  return m && m[1] === previewHash(targetDir) ? "fresh" : "stale";
}

function tailwindCli() {
  for (const [bin, pre] of [["bunx", []], ["npx", ["--yes"]]]) {
    if (spawnSync(bin, ["--version"], { stdio: "ignore" }).status === 0) return [bin, [...pre, `@tailwindcss/cli@${TAILWIND_VERSION}`]];
  }
  throw new Error("build-css needs bunx or npx on PATH to run @tailwindcss/cli; install Bun or Node/npm, or keep using the CDN preview");
}

// `@import "tailwindcss"` resolves upward from .design/. When no project provides it, install the
// pinned package once into a user cache and link it as .design/node_modules (.design/ is gitignored).
function ensureTailwindPackage(designDir) {
  for (let d = designDir; ; d = dirname(d)) {
    if (existsSync(join(d, "node_modules", "tailwindcss", "package.json"))) return;
    if (dirname(d) === d) break;
  }
  const cache = join(homedir(), ".cache", "design-studio", `tailwindcss-${TAILWIND_VERSION}`);
  if (!existsSync(join(cache, "node_modules", "tailwindcss", "package.json"))) {
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "package.json"), "{\"private\":true}\n");
    const useBun = spawnSync("bun", ["--version"], { stdio: "ignore" }).status === 0;
    const res = spawnSync(useBun ? "bun" : "npm", [useBun ? "add" : "install", `tailwindcss@${TAILWIND_VERSION}`], { cwd: cache, encoding: "utf8" });
    if (res.status !== 0) throw new Error(`could not install tailwindcss@${TAILWIND_VERSION}: ${(res.stderr || res.stdout || "").trim()}`);
  }
  symlinkSync(join(cache, "node_modules"), join(designDir, "node_modules"), "dir");
}

export function buildCss(targetDir, { force = false } = {}) {
  const designDir = join(resolve(targetDir), ".design");
  if (!existsSync(designDir)) throw new Error("Missing .design/ (run bootstrap first)");
  const input = join(designDir, "preview.in.css");
  if (!existsSync(input)) writeFileSync(input, PREVIEW_INPUT);
  if (!existsSync(join(designDir, "theme.css"))) throw new Error("Missing .design/theme.css (run sync-tokens first)");
  const hash = previewHash(targetDir);
  if (!force && previewCssState(targetDir) === "fresh") return { built: false, hash };
  const [bin, pre] = tailwindCli();
  ensureTailwindPackage(designDir);
  const out = join(designDir, "preview.css");
  const res = spawnSync(bin, [...pre, "-i", input, "-o", out, "--minify"], { cwd: designDir, encoding: "utf8" });
  if (res.status !== 0) throw new Error(`tailwind CLI failed: ${(res.stderr || res.stdout || "").trim()}`);
  writeFileSync(out, `/* studio-hash: ${hash} */\n${readFileSync(out, "utf8")}`);
  return { built: true, hash };
}

function getVersion() {
  return VERSION;
}

function runCli() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const opt = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
  const flag = (name) => args.includes(name);

  if (cmd === "version") {
    console.log(`design-studio ${getVersion()}`);
    return;
  }

  const target = opt("--target")[0] ?? process.cwd();

  if (cmd === "bootstrap") {
    const results = bootstrapWorkspace(target, {
      withDemo: flag("--with-demo"),
      overwrite: new Set(opt("--overwrite")),
    });
    for (const r of results) console.log(`${r.state} ${r.rel}`);
    console.log(`bootstrapped design-studio ${getVersion()}`);
    return;
  }

  if (cmd === "sync-tokens") {
    const designRel = opt("--design")[0] ?? "DESIGN.md";
    const { tokenCount } = syncTokens(target, designRel);
    console.log(`synced ${tokenCount} tokens to .design/tokens.css and .design/theme.css`);
    return;
  }

  if (cmd === "build-css") {
    const run = () => {
      const r = buildCss(target, { force: flag("--force") });
      console.log(r.built ? `built preview.css (hash ${r.hash})` : `preview.css up to date (hash ${r.hash})`);
    };
    run();
    if (flag("--watch")) {
      let timer;
      const rerun = () => {
        clearTimeout(timer);
        timer = setTimeout(() => { try { run(); } catch (e) { console.error(`ERROR: ${e.message}`); } }, 300);
      };
      const d = join(resolve(target), ".design");
      for (const [p, rec] of [[join(d, "frames"), true], [join(d, "theme.css"), false]]) {
        if (existsSync(p)) watch(p, { recursive: rec }, (_e, name) => { if (!name || /\.(html|css)$/.test(name)) rerun(); });
      }
      console.log("watching .design/frames and theme.css (Ctrl-C to stop)");
    }
    return;
  }

  if (cmd === "check") {
    const res = checkWorkspace(target);
    if (!res.ok) {
      for (const p of res.problems) console.error(`ERROR: ${p}`);
      process.exit(1);
    }
    for (const w of res.warnings ?? []) console.warn(`WARN: ${w}`);
    console.log(`ok: ${res.frameCount} frame(s), ${res.linkCount} link(s) verified`);
    if (res.featureCount) console.log(`ok: ${res.featureCount} feature(s) defined`);
    return;
  }

  if (cmd === "lint") {
    let total = 0;
    for (const r of lintWorkspace(target, opt("--frame")[0])) {
      total += r.issues.length;
      console.log(`${r.id} [${r.status}] ${r.file}: ${r.issues.length ? `${r.issues.length} issue(s)` : "clean"}`);
      for (const i of r.issues) console.log(`  L${i.line} ${i.rule}: ${i.msg}`);
    }
    if (total) process.exit(1);
    return;
  }

  if (cmd === "consistency") {
    const rows = consistencyReport(target, opt("--frame")[0]);
    if (flag("--json")) console.log(JSON.stringify(rows, null, 2));
    else for (const r of rows) console.log(`${r.name}: ${r.uses} data-ui, ${r.raw} raw, ${r.variants} variant(s)`);
    if (rows.some((r) => r.raw)) process.exit(1);
    return;
  }

  if (cmd === "components") {
    console.log(`wrote ${writeComponentsFrame(target)}; register it in frames.json if missing`);
    return;
  }

  if (cmd === "spec") {
    const inventory = inventoryWorkspace(target, opt("--frame")[0]);
    if (flag("--json")) {
      console.log(JSON.stringify(inventory, null, 2));
      return;
    }
    for (const f of inventory) {
      const missing = f.elements.filter((e) => e.refs.length === 0).length;
      const none = f.elements.filter((e) => e.refs.length > 0 && e.refs.every((r) => r === "none")).length;
      console.log(
        `${f.id} [${f.status}] ${f.file}: ${f.elements.length} interactive, ${missing} missing, ${none} none, ${f.features.length} feature(s)`
      );
      for (const e of f.elements) {
        console.log(`  L${e.line} <${e.tag}> ${JSON.stringify(e.label)} -> ${e.refs.length ? e.refs.join(",") : "MISSING"}`);
      }
    }
    return;
  }

  if (cmd === "export-spec") {
    const written = exportSpec(target, { out: opt("--out")[0], frame: opt("--frame")[0] });
    for (const rel of written) console.log(`wrote ${rel}`);
    console.log(`exported ${written.length} frame spec(s)`);
    return;
  }

  if (cmd === "flatten") {
    for (const rel of flattenFrames(target, { frame: opt("--frame")[0], out: opt("--out")[0] })) console.log(`wrote ${rel}`);
    return;
  }

  console.error(
    "usage: node studio.mjs <bootstrap|sync-tokens|build-css|check|lint|consistency|components|spec|export-spec|flatten|version> [--target <dir>] [--with-demo] [--overwrite <rel>] [--frame <id>] [--json] [--out <rel>] [--force] [--watch]"
  );
  process.exit(64);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    runCli();
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
}
