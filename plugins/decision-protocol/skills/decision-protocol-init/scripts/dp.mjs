#!/usr/bin/env node
// decision-protocol checker. Dependency-free, Node.js 18+.
// Commands: check [--stdin] | status | why <target> | commit-msg <file> [--commit <sha>] | gate | run-tests | guard-env | version
// Global option: --root <dir> (default: git top level of the working directory).
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** Replaced with the plugin version when the checker is vendored into a repository. */
export const VERSION = "__DP_VERSION__";

const DECISION_ID = /ADR-[0-9]{4}\.D[0-9]+/g;
const STATES = [
  "proposed",
  "accepted",
  "superseded",
  "rejected",
];
const FIX_FIELDS = [
  "observed",
  "expected",
  "cause",
  "impact",
];
const CONFIG_FILE = "decision-protocol.config.json";
const JS_FILE = /\.(?:[cm]?[jt]sx?)$/;
const ENV_ALLOWED = /^\.env\.(example|sample|template|dist)$/;

// ---- globs --------------------------------------------------------------
export function globToRegex(glob) {
  const expand = (s) => {
    const m = s.match(/\{([^{}]*)\}/);
    if (!m) return [s];
    return m[1].split(",").flatMap((alt) => expand(s.slice(0, m.index) + alt + s.slice(m.index + m[0].length)));
  };
  const one = (s) => {
    let r = "";
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === "*") {
        if (s[i + 1] === "*") {
          i++;
          if (s[i + 1] === "/") {
            i++;
            r += "(?:.*/)?";
          } else r += ".*";
        } else r += "[^/]*";
      } else if (c === "?") r += "[^/]";
      else r += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return r;
  };
  return new RegExp("^(?:" + expand(glob).map(one).join("|") + ")$");
}
export const matches = (globs, p) => globs.some((g) => globToRegex(g).test(p));

// ---- minimal YAML (front matter subset) ---------------------------------
// Supports block mappings, block lists, flow [a, b] and {k: v}, quoted and plain scalars, # comments.
function stripComment(l) {
  let q = null;
  for (let i = 0; i < l.length; i++) {
    const c = l[i];
    if (q) {
      if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === "#" && (i === 0 || /\s/.test(l[i - 1]))) return l.slice(0, i);
  }
  return l;
}
const unquote = (s) => (/^(".*"|'.*')$/.test(s) ? s.slice(1, -1) : s);
function scalar(s) {
  s = s.trim();
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null" || s === "~" || s === "") return null;
  return unquote(s);
}
function flow(st) {
  const ws = () => {
    while (/\s/.test(st.s[st.p] ?? "")) st.p++;
  };
  ws();
  const c = st.s[st.p];
  if (c === "[") {
    st.p++;
    const arr = [];
    for (;;) {
      ws();
      if (st.s[st.p] === "]") {
        st.p++;
        return arr;
      }
      if (st.p >= st.s.length) throw new Error("unterminated [");
      arr.push(flow(st));
      ws();
      if (st.s[st.p] === ",") st.p++;
    }
  }
  if (c === "{") {
    st.p++;
    const obj = {};
    for (;;) {
      ws();
      if (st.s[st.p] === "}") {
        st.p++;
        return obj;
      }
      if (st.p >= st.s.length) throw new Error("unterminated {");
      const km = st.s.slice(st.p).match(/^("[^"]*"|'[^']*'|[^:,{}[\]]+?)\s*:/);
      if (!km) throw new Error(`bad key near '${st.s.slice(st.p, st.p + 20)}'`);
      st.p += km[0].length;
      obj[unquote(km[1].trim())] = flow(st);
      ws();
      if (st.s[st.p] === ",") st.p++;
    }
  }
  if (c === '"' || c === "'") {
    const end = st.s.indexOf(c, st.p + 1);
    if (end < 0) throw new Error("unterminated quote");
    const v = st.s.slice(st.p + 1, end);
    st.p = end + 1;
    return v;
  }
  const m = st.s.slice(st.p).match(/^[^,\]}]*/);
  st.p += m[0].length;
  return scalar(m[0]);
}
function parseValue(s) {
  s = s.trim();
  if (s[0] === "[" || s[0] === "{") {
    const st = { s, p: 0 };
    const v = flow(st);
    if (s.slice(st.p).trim()) throw new Error(`unexpected '${s.slice(st.p).trim()}'`);
    return v;
  }
  return scalar(s);
}
function parseBlock(lines, st, indent) {
  const isItem = (t) => t.startsWith("- ") || t === "-";
  if (isItem(lines[st.i].text)) {
    const arr = [];
    while (st.i < lines.length && lines[st.i].indent === indent && isItem(lines[st.i].text)) {
      arr.push(parseValue(lines[st.i].text.slice(1)));
      st.i++;
    }
    return arr;
  }
  const obj = {};
  while (st.i < lines.length && lines[st.i].indent === indent) {
    const { text } = lines[st.i];
    const m = text.match(/^("[^"]*"|'[^']*'|[^:\s][^:]*?)\s*:(?:\s+(.*))?$/);
    if (!m) throw new Error(`cannot parse '${text}'`);
    st.i++;
    if (m[2] !== undefined && m[2] !== "") obj[unquote(m[1])] = parseValue(m[2]);
    else if (st.i < lines.length && (lines[st.i].indent > indent || (lines[st.i].indent === indent && isItem(lines[st.i].text))))
      obj[unquote(m[1])] = parseBlock(lines, st, lines[st.i].indent);
    else obj[unquote(m[1])] = null;
  }
  if (st.i < lines.length && lines[st.i].indent > indent) throw new Error(`bad indentation at '${lines[st.i].text}'`);
  return obj;
}
export function parseYaml(text) {
  const lines = text
    .split("\n")
    .map(stripComment)
    .filter((l) => l.trim() !== "")
    .map((l) => ({ indent: l.match(/^ */)[0].length, text: l.trim() }));
  if (!lines.length) return {};
  return parseBlock(lines, { i: 0 }, lines[0].indent);
}

// ---- configuration ------------------------------------------------------
const DEFAULT_TEST_PATTERNS = ["**/*.test.*", "**/*.spec.*", "**/*_test.*", "**/test_*.py", "**/test/**", "**/tests/**", "**/__tests__/**"];

/** Accepts only project-relative paths that stay inside the project. Returns the normalized path. */
export function safeRelPath(name, value) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`"${name}" must be a non-empty string`);
  const v = value.replace(/\\/g, "/");
  if (v.startsWith("/") || /^[A-Za-z]:/.test(v)) throw new Error(`"${name}" must be relative to the project (got '${value}')`);
  const norm = posix.normalize(v);
  if (norm.split("/").includes("..")) throw new Error(`"${name}" must stay inside the project (got '${value}')`);
  return norm.replace(/\/+$/, "") || ".";
}

function stringList(raw, key, fallback) {
  const v = raw[key] ?? fallback;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Error(`"${key}" must be an array of strings`);
  return v;
}

const LEVELS = ["off", "warn", "error"];

function oneOf(raw, key, allowed, fallback) {
  const v = raw[key] ?? fallback;
  if (!allowed.includes(v)) throw new Error(`"${key}" must be one of ${allowed.join(", ")}`);
  return v;
}

function positiveNumber(raw, key, fallback) {
  const v = raw[key] ?? fallback;
  if (typeof v !== "number" || !(v > 0)) throw new Error(`"${key}" must be a positive number`);
  return v;
}

export function loadConfig(root) {
  const file = join(root, CONFIG_FILE);
  if (!existsSync(file)) return null;
  const raw = JSON.parse(readFileSync(file, "utf8"));
  const adrDir = safeRelPath("adrDir", raw.adrDir ?? "docs/adr");
  const prdPaths = stringList(raw, "prdPaths", ["docs/prd/*.md"]);
  prdPaths.forEach((g) => safeRelPath("prdPaths", g));
  const rules = stringList(raw, "rules", []);
  rules.forEach((r) => safeRelPath("rules", r));
  return {
    scopes: stringList(raw, "scopes", []),
    adrDir,
    prdPaths,
    governed: stringList(raw, "governed", []),
    exempt: stringList(raw, "exempt", []),
    protected: stringList(raw, "protected", []),
    testPatterns: stringList(raw, "testPatterns", DEFAULT_TEST_PATTERNS),
    testCommand: String(raw.testCommand ?? ""),
    rules,
    commitTypes: stringList(raw, "commitTypes", ["feat", "fix", "refactor", "test", "perf"]),
    requireUseCase: raw.requireUseCase ?? true,
    statusFile: safeRelPath("statusFile", raw.statusFile ?? `${adrDir}/STATUS.md`),
    researchDir: safeRelPath("researchDir", raw.researchDir ?? "docs/research"),
    researchMaxAgeDays: positiveNumber(raw, "researchMaxAgeDays", 180),
    overlap: oneOf(raw, "overlap", LEVELS, "warn"),
    scenarioTests: oneOf(raw, "scenarioTests", LEVELS, "warn"),
  };
}

const isTest = (c, p) => matches(c.testPatterns, p);
export const isGoverned = (c, p) => matches(c.governed, p) && !matches(c.exempt, p) && !isTest(c, p);
const isProtectedFile = (c, p) => matches(c.protected, p) && !matches(c.exempt, p) && !isTest(c, p);
const coveredBy = (decision, p) => matches(decision.paths, p);

function listFiles(root) {
  const r = spawnSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8" });
  if (r.status === 0) return r.stdout.split("\0").filter((f) => f && existsSync(join(root, f))).sort();
  const found = [];
  const descend = (dir) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (!entry.isDirectory()) found.push(rel);
      else if (entry.name !== "node_modules" && entry.name !== ".git") descend(rel);
    }
  };
  descend("");
  return found.sort();
}

/** Writes a file below root, refusing targets that resolve (through symlinks) outside it. */
function writeInside(root, rel, text) {
  const abs = resolve(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  const realRoot = realpathSync(root);
  const realDir = realpathSync(dirname(abs));
  if (realDir !== realRoot && !realDir.startsWith(realRoot + sep)) throw new Error(`${rel} resolves outside the project`);
  writeFileSync(abs, text);
}

// ---- loading decisions and use cases ------------------------------------
export function load(root, config, files = listFiles(root)) {
  const ctx = { root, config, decisions: new Map(), useCases: new Set(), scenarios: new Map(), bodies: new Map(), problems: [], warnings: [] };
  const complain = (msg) => ctx.problems.push(msg);
  const numbers = new Map();
  const adrFiles = files.filter((f) => f.startsWith(`${config.adrDir}/`) && /^\d{4}-[^/]*\.md$/.test(posix.basename(f)));

  for (const file of adrFiles) {
    const num = posix.basename(file).slice(0, 4);
    const folder = posix.dirname(file.slice(config.adrDir.length + 1));
    const scope = folder === "." ? "default" : folder.split("/")[0];
    if (config.scopes.length && !config.scopes.includes(scope))
      complain(`${file}: folder '${scope}' is not one of the "scopes" in ${CONFIG_FILE} (${config.scopes.join(", ")})`);
    if (numbers.has(num)) complain(`${file}: ADR number ${num} is also used by ${numbers.get(num)}`);
    numbers.set(num, file);

    const adrText = readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n");
    const block = adrText.match(/^---\n([\s\S]*?)\n---/);
    if (!block) {
      complain(`${file}: no front matter block found`);
      continue;
    }
    ctx.bodies.set(file, adrText.slice(block[0].length));
    let meta;
    try {
      meta = parseYaml(block[1]);
    } catch (e) {
      complain(`${file}: front matter could not be parsed (${e.message})`);
      continue;
    }
    if (meta?.adr !== `ADR-${num}`) complain(`${file}: front matter 'adr' should read ADR-${num}`);
    for (const [key, entry] of Object.entries(meta?.decisions ?? {})) {
      const id = `${meta?.adr}.${key}`;
      if (!/^D\d+$/.test(key) || !STATES.includes(entry?.state) || !entry?.title)
        complain(`${file}: ${id} requires a title and a state, one of ${STATES.join("|")}`);
      const decision = {
        id,
        file,
        title: String(entry?.title ?? ""),
        state: entry?.state,
        paths: entry?.paths ?? [],
        protected: entry?.protected === true,
        use_cases: entry?.use_cases ?? [],
        superseded_by: entry?.superseded_by,
        scope: String(meta?.scope ?? scope),
        adrNum: Number(num),
        amends: asList(entry?.amends),
        supersedes: asList(entry?.supersedes),
        external: entry?.external === true,
        research: asList(entry?.research),
      };
      ctx.decisions.set(id, decision);
    }
  }
  for (const file of files) {
    if (!matches(config.prdPaths, file) || !file.endsWith(".md") || posix.basename(file).startsWith("_")) continue;
    const text = readFileSync(join(root, file), "utf8");
    for (const hit of text.matchAll(/^(?:\|\s*|#+\s*)([A-Z][A-Z0-9]*-\d+)\b(?!\.S\d)/gm)) ctx.useCases.add(hit[1]);
    parseScenarios(ctx, file, text);
  }
  return ctx;
}

const asList = (v) => (v == null ? [] : (Array.isArray(v) ? v : [v]).map(String));

// A scenario is a heading `### BIL-1.S2 Title` followed by Given/When/Then lines, inside a PRD file.
const SCENARIO_HEAD = /^#+\s*([A-Z][A-Z0-9]*-\d+)\.(S\d+)\b[:\s-]*(.*)$/;
function parseScenarios(ctx, file, text) {
  let cur = null;
  const close = () => {
    if (!cur) return;
    const body = cur.steps.join("\n");
    for (const k of ["Given", "When", "Then"])
      if (!new RegExp(`^\\W*${k}\\b`, "im").test(body)) ctx.problems.push(`${file}: scenario ${cur.id} has no '${k}' step`);
    cur = null;
  };
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const h = line.match(SCENARIO_HEAD);
    if (h) {
      close();
      const id = `${h[1]}.${h[2]}`;
      if (ctx.scenarios.has(id)) {
        ctx.problems.push(`${file}: scenario ${id} is also defined in ${ctx.scenarios.get(id).file}`);
        continue;
      }
      cur = { id, useCase: h[1], title: h[3].trim(), file, steps: [] };
      ctx.scenarios.set(id, cur);
    } else if (/^(#|\|)/.test(line)) close();
    else if (cur && line.trim()) cur.steps.push(line.trim());
  }
  close();
}

// ---- source scanning ----------------------------------------------------
/** Why a tag cannot be honored, or undefined when it is fine. */
function tagFault(ctx, p, id) {
  const d = ctx.decisions.get(id) ?? null;
  if (!d) return `${p}: @adr refers to ${id}, which no ADR defines`;
  if (d.state === "superseded") return `${p}: ${id} was superseded${d.superseded_by ? ` by ${d.superseded_by}` : ""}; tag the replacement`;
  if (d.state !== "accepted") return `${p}: ${id} is still '${d.state}'; only accepted decisions may be implemented`;
  if (!coveredBy(d, p)) return `${p}: ${id} governs ${d.paths.join(", ") || "no paths"}, not this file`;
}

/** Blanks comments and string contents (keeping offsets and newlines) so exports are only found in code. */
function maskNonCode(src) {
  let out = "";
  let i = 0;
  const blankTo = (end) => {
    out += src.slice(i, end).replace(/[^\n]/g, " ");
    i = end;
  };
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (c === "/" && next === "/") {
      const nl = src.indexOf("\n", i);
      blankTo(nl < 0 ? src.length : nl);
    } else if (c === "/" && next === "*") {
      const close = src.indexOf("*/", i + 2);
      blankTo(close < 0 ? src.length : close + 2);
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && !(c !== "`" && src[j] === "\n")) j += src[j] === "\\" ? 2 : 1;
      blankTo(Math.min(j + 1, src.length));
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const EXPORT_FORMS = new RegExp(
  "^[ \\t]*(?:" +
    "export\\s+(?:declare\\s+)?(?:default\\s+)?(?:async\\s+)?(?:abstract\\s+)?(function\\*?|class|const|let|var|enum|namespace)\\b\\s*([A-Za-z_$][\\w$]*)?" +
    "|export\\s+default\\b" +
    "|export\\s*\\*" +
    "|export\\s*\\{(?!\\s*\\})" +
    "|module\\.exports\\b" +
    "|exports\\.[\\w$]+\\s*=" +
    ")",
  "gm",
);

/** True when the closest comment above line k is a block carrying an @adr tag (decorator lines are skipped). */
function hasDecisionDoc(lines, k) {
  let j = k - 1;
  while (j >= 0 && (lines[j].trim() === "" || /^\s*@[\w.]+/.test(lines[j]))) j--;
  if (j < 0 || !lines[j].trim().endsWith("*/")) return false;
  let start = j;
  while (start > 0 && !lines[start].includes("/*")) start--;
  return /@adr\b[^\n]*ADR-\d{4}\.D\d+/.test(lines.slice(start, j + 1).join("\n"));
}

/** Checks one governed file; returns the decision ids it implements and records problems on ctx. */
function scanSource(ctx, p, text) {
  const implemented = new Set();
  let tagCount = 0;
  for (const m of text.matchAll(/@adr\b(.*)/g)) {
    const ids = m[1].match(DECISION_ID);
    if (!ids) ctx.problems.push(`${p}: unreadable @adr tag '${m[0].trim()}'; write ADR-NNNN.Dn`);
    for (const id of ids || []) {
      tagCount++;
      const fault = tagFault(ctx, p, id);
      if (fault) ctx.problems.push(fault);
      else implemented.add(id);
    }
  }
  if (!JS_FILE.test(p)) {
    if (!tagCount) ctx.problems.push(`${p}: governed file carries no @adr comment; add one naming the decision it implements`);
    return Array.from(implemented);
  }
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const code = maskNonCode(lines.join("\n"));
  for (const m of code.matchAll(EXPORT_FORMS)) {
    const k = code.slice(0, m.index).split("\n").length - 1;
    if (hasDecisionDoc(lines, k)) continue;
    const name = m[2] ?? (m[1] ? "default" : m[0].trim().replace(/\s+/g, " "));
    ctx.problems.push(`${p}: '${name}' is exported without an @adr tag; every governed export must name the decision it implements`);
  }
  return Array.from(implemented);
}

function requireProtectedDecision(ctx, p) {
  const backed = [...ctx.decisions.values()].some((d) => d.protected && d.state === "accepted" && coveredBy(d, p));
  if (!backed) ctx.problems.push(`${p}: lies in a protected path but no accepted decision with protected: true covers it; record that decision first`);
}

async function loadRules(ctx) {
  const loaded = [];
  for (const rel of ctx.config.rules) {
    try {
      loaded.push((await import(pathToFileURL(resolve(ctx.root, rel)).href)).default);
    } catch (e) {
      ctx.problems.push(`rule module ${rel} failed to load: ${e.message}`);
    }
  }
  return loaded.filter(Boolean);
}

// ---- repository-wide analysis -------------------------------------------
export async function analyze(root, config, only) {
  const files = listFiles(root);
  const ctx = load(root, config, files);
  const implementedIn = new Map();
  const testedBy = new Map();
  const scenarioTestedBy = new Map();
  const record = (map, key, file) => map.set(key, [...new Set([...(map.get(key) ?? []), file])]);
  const rules = await loadRules(ctx);
  const forRule = (extra) => ({ root, config, decisions: ctx.decisions, ...extra });

  for (const p of files) {
    if (only !== undefined && only !== p) continue;
    if (isProtectedFile(config, p)) requireProtectedDecision(ctx, p);
    if (isGoverned(config, p)) {
      const text = readFileSync(join(root, p), "utf8");
      for (const id of scanSource(ctx, p, text)) record(implementedIn, id, p);
      for (const rule of rules)
        for (const msg of (await rule.checkFile?.(forRule({ path: p, text }))) ?? []) ctx.problems.push(`${p}: [${rule.name ?? "rule"}] ${msg}`);
    }
    if (isTest(config, p)) {
      for (const m of readFileSync(join(root, p), "utf8").matchAll(/\[(ADR-\d{4}\.D\d+)\]/g)) {
        if (!only && !ctx.decisions.has(m[1])) ctx.problems.push(`${p}: test cites ${m[1]}, which no ADR defines`);
        record(testedBy, m[1], p);
      }
      for (const m of readFileSync(join(root, p), "utf8").matchAll(/\[([A-Z][A-Z0-9]*-\d+\.S\d+)\]/g)) {
        if (!only && !ctx.scenarios.has(m[1])) ctx.problems.push(`${p}: test cites scenario ${m[1]}, which no PRD file defines`);
        record(scenarioTestedBy, m[1], p);
      }
    }
  }
  if (only) {
    ctx.problems = ctx.problems.filter((e) => e.startsWith(`${only}:`));
    return { ctx, testedBy, implementedIn, scenarioTestedBy };
  }

  for (const d of [...ctx.decisions.values()]) {
    if (config.requireUseCase && d.state !== "rejected" && !d.use_cases.length) ctx.problems.push(`${d.id}: lists no use case, but at least one PRD use case is required`);
    for (const u of d.use_cases) if (!ctx.useCases.has(u)) ctx.problems.push(`${d.id}: use case ${u} was not found in the PRD files (${config.prdPaths.join(", ")})`);
    if (d.state === "accepted" && !d.paths.length) ctx.problems.push(`${d.id}: accepted decisions must list the 'paths' they govern`);
    if (d.state === "superseded" && !ctx.decisions.has(d.superseded_by)) ctx.problems.push(`${d.id}: marked superseded without a valid 'superseded_by' target`);
    if (d.state === "accepted" && d.protected && !testedBy.has(d.id) && implementedIn.has(d.id))
      ctx.problems.push(`${d.id}: protected decision has code but no test whose title starts with [${d.id}]`);
  }
  checkLinks(ctx);
  checkOverlap(ctx, files);
  checkResearch(ctx, files);
  checkScenarioTests(ctx, implementedIn, scenarioTestedBy);
  for (const rule of rules) for (const msg of (await rule.checkRepo?.(forRule({ files }))) ?? []) ctx.problems.push(`[${rule.name ?? "rule"}] ${msg}`);
  const result = { ctx, implementedIn, testedBy, scenarioTestedBy };
  const statusPath = join(root, config.statusFile);
  if (!existsSync(statusPath) || readFileSync(statusPath, "utf8") !== statusText(result))
    ctx.problems.push(`${config.statusFile} is out of date or missing; regenerate it with the 'status' command`);
  return result;
}

// ---- links between decisions, overlap, research, scenarios --------------
const adrOf = (id) => id.split(".")[0];
const reports = (ctx, level, msg) => {
  if (level === "error") ctx.problems.push(msg);
  else if (level === "warn") ctx.warnings.push(msg);
};
/** True when `d` declares that it amends or supersedes `o` (a decision id or a whole ADR id). */
const declares = (d, o) => [...d.amends, ...d.supersedes].some((t) => t === o.id || t === adrOf(o.id));

function checkLinks(ctx) {
  const known = (t) => ctx.decisions.has(t) || [...ctx.decisions.keys()].some((id) => adrOf(id) === t);
  for (const d of ctx.decisions.values()) {
    for (const t of d.amends) if (!known(t)) ctx.problems.push(`${d.id}: amends ${t}, which no ADR defines`);
    for (const t of d.supersedes) {
      if (!known(t)) ctx.problems.push(`${d.id}: supersedes ${t}, which no ADR defines`);
      else if (ctx.decisions.get(t)?.state === "accepted") ctx.problems.push(`${d.id}: supersedes ${t}, which is still accepted; mark it superseded with superseded_by: ${d.id}`);
    }
  }
}

const dirPrefix = (g) => {
  const lit = g.split(/[*?{[]/)[0];
  return lit.slice(0, lit.lastIndexOf("/") + 1);
};

/**
 * A new decision that governs the same code as an accepted one must say how they relate (amends or
 * supersedes), so a feature grows inside its existing ADR instead of spawning a new one.
 */
function checkOverlap(ctx, files) {
  const { overlap } = ctx.config;
  if (overlap === "off") return;
  const live = [...ctx.decisions.values()].filter((d) => d.paths.length && (d.state === "accepted" || d.state === "proposed"));
  const covered = new Map(live.map((d) => [d.id, new Set(files.filter((f) => coveredBy(d, f)))]));
  const sharePath = (a, b) => {
    const fa = covered.get(a.id);
    const fb = covered.get(b.id);
    if ([...fa].some((f) => fb.has(f))) return true;
    if (fa.size || fb.size) return false;
    return a.paths.some((x) => b.paths.some((y) => dirPrefix(x).startsWith(dirPrefix(y)) || dirPrefix(y).startsWith(dirPrefix(x))));
  };
  for (const d of live)
    for (const o of live) {
      if (o.state !== "accepted" || o.adrNum >= d.adrNum || declares(d, o) || o.superseded_by === d.id) continue;
      if (sharePath(d, o))
        reports(ctx, overlap, `${d.id}: governs the same code as accepted ${o.id} (${o.title}); add 'amends: [${o.id}]' or 'supersedes: [${o.id}]', or add a decision to ${adrOf(o.id)} instead of a new ADR`);
    }
}

/** A decision that depends on a third party must cite research notes with sources and a retrieval date. */
function checkResearch(ctx, files) {
  const { config } = ctx;
  const now = Date.now();
  for (const d of ctx.decisions.values()) {
    if (d.external && d.state !== "rejected" && !d.research.length)
      ctx.problems.push(`${d.id}: depends on a third party (external: true) but lists no 'research' note; record the sources in ${config.researchDir}/`);
    for (const rel of d.research) {
      let p;
      try {
        p = safeRelPath("research", rel);
      } catch (e) {
        ctx.problems.push(`${d.id}: ${e.message}`);
        continue;
      }
      if (!files.includes(p)) {
        ctx.problems.push(`${d.id}: research note ${rel} does not exist`);
        continue;
      }
      const meta = (readFileSync(join(ctx.root, p), "utf8").replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---/) ?? [])[1];
      let note;
      try {
        note = meta ? parseYaml(meta) : null;
      } catch (e) {
        ctx.problems.push(`${p}: front matter could not be parsed (${e.message})`);
        continue;
      }
      const sources = asList(note?.sources);
      const retrieved = String(note?.retrieved ?? "");
      const when = /^\d{4}-\d{2}-\d{2}$/.test(retrieved) ? Date.parse(retrieved) : NaN;
      if (!sources.length) ctx.problems.push(`${p}: research note needs 'sources' (URLs of the primary documents)`);
      if (Number.isNaN(when)) ctx.problems.push(`${p}: research note needs 'retrieved: YYYY-MM-DD'`);
      else if ((now - when) / 86400000 > config.researchMaxAgeDays)
        ctx.warnings.push(`${p}: retrieved ${retrieved}, older than ${config.researchMaxAgeDays} days; re-check the sources before relying on ${d.id}`);
    }
  }
}

const acceptedFor = (ctx, useCase) => [...ctx.decisions.values()].filter((d) => d.state === "accepted" && d.use_cases.includes(useCase));

function scenarioProgress(a, sc) {
  const owners = acceptedFor(a.ctx, sc.useCase);
  const tested = a.scenarioTestedBy?.has(sc.id);
  if (!owners.length) return "no accepted decision";
  if (!owners.some((d) => a.implementedIn.has(d.id))) return "accepted, no code yet";
  return tested ? "implemented, tested" : "implemented, no test";
}

function checkScenarioTests(ctx, implementedIn, scenarioTestedBy) {
  const level = ctx.config.scenarioTests;
  if (level === "off") return;
  for (const sc of ctx.scenarios.values()) {
    if (!ctx.useCases.has(sc.useCase)) {
      ctx.problems.push(`${sc.file}: scenario ${sc.id} belongs to use case ${sc.useCase}, which is not defined`);
      continue;
    }
    if (scenarioProgress({ ctx, implementedIn, scenarioTestedBy }, sc) === "implemented, no test")
      reports(ctx, level, `${sc.file}: scenario ${sc.id} (${sc.title}) has code but no test whose title contains [${sc.id}]`);
  }
}

function progress(a, d) {
  if (d.state !== "accepted") return d.state;
  if (!a.implementedIn.has(d.id)) return "accepted, no code yet";
  return a.testedBy.has(d.id) ? "accepted, code and test present" : "accepted, code present, no test";
}

export const gaps = (a) =>
  [...a.ctx.decisions.values()].filter((d) => d.state === "accepted" && !(a.implementedIn.has(d.id) && a.testedBy.has(d.id))).map((d) => `${d.id} (${progress(a, d)})`);

export function statusText(a) {
  const files = (xs) => (xs?.length ? xs.map((x) => `\`${x}\``).join("<br>") : "-");
  const all = [...a.ctx.decisions.values()].sort((x, y) => x.id.localeCompare(y.id, "en", { numeric: true }));
  const out = [
    "# Decision status",
    "",
    "Generated file; change the ADRs or the code, then run the `status` command. Code lists files tagged `@adr`. Tests lists test files with a `[ADR-NNNN.Dn]` marker.",
  ];
  for (const scope of [...new Set(all.map((d) => d.scope))].sort()) {
    out.push("", `## ${scope}`, "", "| ID | Decision | Status | Use cases | Code | Tests |", "|:--|:--|:--|:--|:--|:--|");
    for (const d of all.filter((x) => x.scope === scope))
      out.push(`| ${d.id} | ${d.title} | ${progress(a, d)}${d.protected ? " (protected)" : ""} | ${d.use_cases.join(", ") || "-"} | ${files(a.implementedIn.get(d.id))} | ${files(a.testedBy.get(d.id))} |`);
  }
  if (a.ctx.scenarios.size) {
    out.push("", "## Scenarios", "", "| Scenario | Title | Status | Decisions | Tests |", "|:--|:--|:--|:--|:--|");
    for (const sc of [...a.ctx.scenarios.values()].sort((x, y) => x.id.localeCompare(y.id, "en", { numeric: true })))
      out.push(`| ${sc.id} | ${sc.title || "-"} | ${scenarioProgress(a, sc)} | ${acceptedFor(a.ctx, sc.useCase).map((d) => d.id).join(", ") || "-"} | ${files(a.scenarioTestedBy?.get(sc.id))} |`);
  }
  return out.join("\n") + "\n";
}

// ---- why: the rationale behind code, a decision, a use case or a scenario ----
function sectionsOf(body) {
  const out = [];
  for (const line of body.split("\n")) {
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) out.push({ level: h[1].length, title: h[2].trim(), lines: [] });
    else out.at(-1)?.lines.push(line);
  }
  return out;
}

/** Rationale for one decision: ADR context, its own lines or section, and consequences. */
function rationaleFor(ctx, d) {
  const secs = sectionsOf(ctx.bodies.get(d.file) ?? "");
  const key = d.id.split(".")[1];
  const text = (s) => s.lines.join("\n").trim();
  const out = [];
  const context = secs.find((s) => /^context\b/i.test(s.title));
  if (context && text(context)) out.push(["Context", text(context)]);
  const own = [];
  const decision = secs.find((s) => /^decisions?\b/i.test(s.title));
  for (const line of decision?.lines ?? []) if (new RegExp(`^\\s*(?:[-*]\\s*)?\\**${key}\\**\\s*[:.\\-]`).test(line)) own.push(line.trim());
  secs.forEach((s, i) => {
    if (!new RegExp(`^${key}(?!\\d)`).test(s.title)) return;
    const block = [text(s)];
    for (const sub of secs.slice(i + 1)) {
      if (sub.level <= s.level) break;
      block.push(`${"#".repeat(sub.level - s.level)} ${sub.title}\n${text(sub)}`.trim());
    }
    own.push(`${s.title}\n${block.filter(Boolean).join("\n\n")}`.trim());
  });
  if (own.length) out.push([`Decision ${key}`, own.join("\n\n")]);
  const consequences = secs.find((s) => /^consequences\b/i.test(s.title));
  if (consequences && text(consequences)) out.push(["Consequences", text(consequences)]);
  return out;
}

function describeDecision(a, d) {
  const { ctx } = a;
  const list = (xs) => (xs.length ? xs.join(", ") : "-");
  const out = [`${d.id}  ${d.title}  [${d.state}${d.protected ? ", protected" : ""}]`, `  ADR:         ${d.file}`, `  Paths:       ${list(d.paths)}`];
  const scenarios = d.use_cases.flatMap((u) => [...ctx.scenarios.values()].filter((sc) => sc.useCase === u));
  out.push(`  Use cases:   ${list(d.use_cases)}`);
  for (const sc of scenarios) out.push(`    ${sc.id}  ${sc.title}  (${scenarioProgress(a, sc)})`);
  const amendedBy = [...ctx.decisions.values()].filter((o) => declares(o, d) && !o.supersedes.some((t) => t === d.id || t === adrOf(d.id))).map((o) => o.id);
  const supersededBy = [d.superseded_by, ...[...ctx.decisions.values()].filter((o) => o.supersedes.some((t) => t === d.id || t === adrOf(d.id))).map((o) => o.id)].filter(Boolean);
  if (d.amends.length) out.push(`  Amends:      ${list(d.amends)}`);
  if (amendedBy.length) out.push(`  Amended by:  ${list(amendedBy)}`);
  if (d.supersedes.length) out.push(`  Supersedes:  ${list(d.supersedes)}`);
  if (supersededBy.length) out.push(`  Superseded by: ${list([...new Set(supersededBy)])}`);
  if (d.research.length || d.external) out.push(`  Research:    ${list(d.research)}${d.external ? " (third party)" : ""}`);
  out.push(`  Code:        ${list(a.implementedIn.get(d.id) ?? [])}`, `  Tests:       ${list(a.testedBy.get(d.id) ?? [])}`);
  for (const [label, body] of rationaleFor(ctx, d)) out.push("", `  ${label}:`, ...body.split("\n").map((l) => `    ${l}`));
  return out.join("\n");
}

function describeScenario(a, sc) {
  const owners = acceptedFor(a.ctx, sc.useCase);
  const out = [`${sc.id}  ${sc.title}  [${scenarioProgress(a, sc)}]`, `  PRD:         ${sc.file}`, ...sc.steps.map((l) => `    ${l}`)];
  out.push(`  Tests:       ${a.scenarioTestedBy?.get(sc.id)?.join(", ") ?? "-"}`);
  return [out.join("\n"), ...owners.map((d) => describeDecision(a, d))].join("\n\n");
}

/** Exports in a source file that carry @adr tags, as [{ name, ids }]. */
function taggedExports(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes("@adr")) continue;
    const ids = lines[i].match(DECISION_ID);
    if (!ids) continue;
    let j = i + 1;
    while (j < lines.length && (/^\s*(\*|\/\*|\/\/|@[\w.]+|$)/.test(lines[j]) || lines[j].trim() === "*/")) j++;
    const decl = lines[j]?.trim() ?? "";
    const name = decl.match(/(?:function\*?|class|const|let|var|enum|namespace)\s+([A-Za-z_$][\w$]*)/)?.[1] ?? (decl ? decl.slice(0, 60) : "(file)");
    found.push({ name, ids });
  }
  return found;
}

/** Resolves a file path, a symbol (file#name), ADR id, decision id, use case or scenario into a plain-text answer. */
export function why(a, target, root) {
  const { ctx } = a;
  if (/^ADR-\d{4}\.D\d+$/.test(target)) {
    const d = ctx.decisions.get(target);
    return d ? describeDecision(a, d) : null;
  }
  if (/^ADR-\d{4}$/.test(target)) {
    const ds = [...ctx.decisions.values()].filter((d) => adrOf(d.id) === target);
    return ds.length ? ds.map((d) => describeDecision(a, d)).join("\n\n") : null;
  }
  if (ctx.scenarios.has(target)) return describeScenario(a, ctx.scenarios.get(target));
  if (ctx.useCases.has(target)) {
    const scs = [...ctx.scenarios.values()].filter((sc) => sc.useCase === target);
    const owners = acceptedFor(ctx, target);
    return [`${target}`, ...scs.map((sc) => `  ${sc.id}  ${sc.title}  (${scenarioProgress(a, sc)})`), ...owners.map((d) => `\n${describeDecision(a, d)}`)].join("\n");
  }
  const [file, symbol] = target.split("#");
  const rel = isAbsolute(file) ? relative(root, file) : file;
  if (!existsSync(join(root, rel))) return null;
  const tagged = taggedExports(readFileSync(join(root, rel), "utf8")).filter((t) => !symbol || t.name === symbol);
  const ids = new Set(tagged.flatMap((t) => t.ids));
  const covering = [...ctx.decisions.values()].filter((d) => d.state === "accepted" && coveredBy(d, rel)).map((d) => d.id);
  const head = [rel, ...tagged.map((t) => `  ${t.name}  ->  ${t.ids.join(", ")}`)];
  if (!tagged.length) {
    const what = symbol ? `no tagged export named '${symbol}'` : "no @adr tag found";
    head.push(covering.length ? `  ${what}; decisions governing this path: ${covering.join(", ")}` : `  ${what} and no accepted decision governs this path`);
  }
  for (const id of tagged.length ? ids : covering) if (ctx.decisions.has(id)) head.push("", describeDecision(a, ctx.decisions.get(id)));
  return head.join("\n");
}

// ---- commit message -----------------------------------------------------
/**
 * `kind` carries facts verified from git, never from the message: { merge: true } for a real merge
 * (several parents, or MERGE_HEAD present), { revert: true } for a verified revert.
 */
export function checkCommit(ctx, raw, files, addedTestText, kind = {}) {
  const { config } = ctx;
  const text = raw.split("\n").filter((l) => !l.startsWith("#")).join("\n").trim();
  const subject = text.split("\n")[0] ?? "";
  if (kind.merge) return [];
  if (kind.revert && /^Revert /.test(subject)) return [];
  if (/^(docs|chore)\(no-adr\): \S/.test(subject)) {
    const touched = files.filter((f) => isGoverned(config, f) || isProtectedFile(config, f));
    return touched.length ? [`a (no-adr) commit may not include governed or protected files (${touched.join(", ")}); cite a decision instead`] : [];
  }
  const head = subject.match(/^(\w+)\(([^)]*)\): \S/);
  if (!head || !config.commitTypes.includes(head[1]))
    return [`first line should look like 'type(ADR-NNNN.Dn): summary' with type one of ${config.commitTypes.join("|")}, or 'docs(no-adr): ...' / 'chore(no-adr): ...'; found '${subject}'`];
  const cited = head[2].split(/\s*,\s*/);
  const problems = [];
  for (const id of cited) {
    const d = ctx.decisions.get(id) ?? null;
    if (!d || !/^ADR-\d{4}\.D\d+$/.test(id)) problems.push(`${id} is not a decision defined in any ADR`);
    else if (d.state !== "accepted") problems.push(`${id} has state '${d.state}' and cannot be cited`);
  }
  if (head[1] === "fix") {
    for (const field of FIX_FIELDS)
      if (!new RegExp(`^${field}: \\S`, "im").test(text)) problems.push(`fix commits need a line starting '${field[0].toUpperCase() + field.slice(1)}:'`);
    const expected = text.match(/^expected: (.*)$/im)?.[1] ?? "";
    if (!cited.some((id) => expected.includes(id))) problems.push(`the Expected line must quote the restored decision (${cited.join(", ")})`);
    if (!cited.some((id) => addedTestText.includes(`[${id}]`))) problems.push(`a fix must add a test containing [${cited[0]}]`);
  }
  return problems;
}

function addedTestLines(config, diff) {
  let current = "";
  const added = [];
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) current = line.slice(4).replace(/^b\//, "");
    else if (line.startsWith("+") && isTest(config, current)) added.push(line);
  }
  return added.join("\n");
}

// ---- Claude gate --------------------------------------------------------
export function gate(ctx, file) {
  const { config, root } = ctx;
  const p = isAbsolute(file) ? relative(root, file) : file;
  const allow = { decision: "allow", reason: "" };
  if (!p || p.startsWith("..")) return allow;
  const rulesFile =
    p.startsWith(`${config.adrDir}/`) ||
    p === CONFIG_FILE ||
    p.startsWith(".decision-protocol/") ||
    p === ".github/workflows/decision-protocol.yml" ||
    config.rules.some((r) => posix.normalize(r) === p);
  if (rulesFile) return { decision: "ask", reason: `${p} is part of the decision rules; proceed only if the user asked for this change.` };
  if (!isProtectedFile(config, p)) return allow;
  const refuse = (why) => ({
    decision: "deny",
    reason: `${p} is in a protected path (${why}). Create .claude/intent.json with {"decision": "ADR-NNNN.Dn", "type": "${config.commitTypes.join("|")}"} (plus observed, expected, cause, impact for a fix) naming an accepted protected decision that covers this file; if there is none, propose an ADR and stop.`,
  });
  const intentFile = join(root, ".claude/intent.json");
  if (!existsSync(intentFile)) return refuse("no .claude/intent.json found");
  let intent;
  try {
    intent = JSON.parse(readFileSync(intentFile, "utf8"));
  } catch {
    return refuse("intent.json cannot be parsed as JSON");
  }
  const d = ctx.decisions.get(intent?.decision);
  if (!d || d.state !== "accepted" || !d.protected) return refuse(`${intent?.decision} is not an accepted protected decision`);
  if (!coveredBy(d, p)) return refuse(`${d.id} does not govern this file`);
  if (!config.commitTypes.includes(intent.type)) return refuse(`type must be one of ${config.commitTypes.join(", ")}`);
  if (intent.type === "fix") {
    const lacking = FIX_FIELDS.filter((k) => !String(intent[k] ?? "").trim());
    if (lacking.length) return refuse(`a fix intent also needs ${lacking.join(", ")}`);
  }
  return allow;
}

// ---- environment file guard ---------------------------------------------
export function envFiles(paths) {
  return paths.filter((f) => /^\.env(\..+)?$/.test(posix.basename(f)) && !ENV_ALLOWED.test(posix.basename(f)));
}

// ---- command line -------------------------------------------------------
const COMMANDS = ["check", "status", "why", "commit-msg", "gate", "run-tests", "guard-env"];

function die(messages, code = 1) {
  if (!messages.length) return;
  for (const m of messages) console.error(`decision-protocol: ${m}`);
  process.exit(Number(code));
}

const gitOut = (root, ...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout ?? "";
const gitOk = (root, ...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).status === 0;
const NO_RENAMES = ["--no-renames", "--no-color", "--no-ext-diff"];

/** Facts about the commit being checked, taken from git rather than from the message. */
function commitFacts(root, message, sha) {
  let merge;
  let pendingRevert = false;
  let files;
  let diff;
  if (sha) {
    merge = gitOut(root, "rev-list", "--parents", "-n", "1", sha).trim().split(/\s+/).length > 2;
    files = gitOut(root, "diff-tree", "--no-commit-id", "--name-only", "-r", ...NO_RENAMES, sha);
    diff = gitOut(root, "show", "-U0", "--format=", ...NO_RENAMES, sha);
  } else {
    const gitDir = resolve(root, gitOut(root, "rev-parse", "--git-dir").trim() || ".git");
    merge = existsSync(join(gitDir, "MERGE_HEAD"));
    pendingRevert = existsSync(join(gitDir, "REVERT_HEAD"));
    files = gitOut(root, "diff", "--cached", "--name-only", ...NO_RENAMES);
    diff = gitOut(root, "diff", "--cached", "-U0", ...NO_RENAMES);
  }
  const named = message.match(/^This reverts commit ([0-9a-f]{7,40})\b/m)?.[1];
  const revert = pendingRevert || Boolean(named && gitOk(root, "cat-file", "-e", `${named}^{commit}`));
  return { kind: { merge, revert }, files: files.split("\n").filter(Boolean), diff };
}

async function main() {
  const argv = process.argv.slice(2);
  let root;
  const flag = argv.indexOf("--root");
  if (flag >= 0) root = resolve(argv.splice(flag, 2)[1]);
  const [cmd, arg] = argv;
  if (cmd === "version") return console.log(VERSION);
  if (!COMMANDS.includes(cmd)) die([`usage: dp.mjs ${COMMANDS.join(" | ")} | version   (commit-msg <file> [--commit <sha>], check [--stdin])`], 64);
  root ??= gitOut(process.cwd(), "rev-parse", "--show-toplevel").trim() || process.cwd();

  let config;
  try {
    config = loadConfig(root);
  } catch (e) {
    return die([`${CONFIG_FILE} is invalid: ${e.message}`]);
  }
  if (!config) return die([`${CONFIG_FILE} is missing in ${root}; run the 'decision-protocol-init' skill first`]);

  switch (cmd) {
    case "guard-env": {
      const staged = gitOut(root, "diff", "--cached", "--name-only", "--diff-filter=ACMR", ...NO_RENAMES).split("\n").filter(Boolean);
      return die(envFiles(staged).map((f) => `${f} looks like an environment file that may hold secrets and cannot be committed. Unstage it ('git restore --staged ${f}') and ignore it; templates such as .env.example are fine`));
    }
    case "run-tests": {
      if (!config.testCommand.trim()) return console.log(`decision-protocol: ${CONFIG_FILE} has no "testCommand"; skipping tests`);
      return process.exit(spawnSync(config.testCommand, { cwd: root, shell: true, stdio: "inherit" }).status ?? 1);
    }
    case "status": {
      const a = await analyze(root, config);
      writeInside(root, config.statusFile, statusText(a));
      return console.log(`${config.statusFile} written`);
    }
    case "why": {
      if (!arg) return die(["usage: dp.mjs why <file[#symbol] | ADR-NNNN | ADR-NNNN.Dn | USE-CASE | USE-CASE.Sn>"], 64);
      const answer = why(await analyze(root, config), arg, root);
      return answer ? console.log(answer) : die([`nothing found for '${arg}'`]);
    }
    case "check": {
      if (argv.includes("--stdin")) {
        const target = JSON.parse(readFileSync(0, "utf8") || "{}")?.tool_input?.file_path ?? "";
        const p = target ? relative(root, resolve(root, target)) : "";
        if (!p || p.startsWith("..") || !(isGoverned(config, p) || isProtectedFile(config, p))) return;
        const one = await analyze(root, config, p);
        return die(one.ctx.problems, 2);
      }
      const a = await analyze(root, config);
      for (const g of gaps(a)) console.log(`open: ${g}`);
      for (const w of a.ctx.warnings) console.log(`warn: ${w}`);
      if (a.ctx.problems.length) return die(a.ctx.problems);
      return console.log("decision-protocol: all checks passed");
    }
    case "commit-msg": {
      const sha = argv[2] === "--commit" ? argv[3] : undefined;
      const message = readFileSync(arg, "utf8");
      const facts = commitFacts(root, message, sha);
      return die(checkCommit(load(root, config), message, facts.files, addedTestLines(config, facts.diff), facts.kind));
    }
    case "gate": {
      const input = JSON.parse(readFileSync(0, "utf8") || "{}");
      const verdict = gate(load(root, config), input?.tool_input?.file_path ?? "");
      if (verdict.decision === "deny") return die([verdict.reason], 2);
      if (verdict.decision === "ask")
        console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: verdict.reason } }));
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main();
