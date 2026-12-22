// Acceptance tests for S-067: one merge check that covers every CI job, and main's own runs.
// Locked oracle: do not edit after the spec commit.
//
// They parse `.github/workflows/ci.yml` and evaluate its expressions for made-up events, with a
// small evaluator that throws on anything it does not know. The steps of `spl-verdict`, and the
// step of `spl-gates` that copies the base's action, run in bash in a temp folder, offline.
// Jobs are found by their check name, never by their id.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s067-"));
  dirs.push(dir);
  return dir;
}

const text = (path: string) => readFileSync(resolve(path), "utf8");

// ---------------------------------------------------------------------------------------------
// The workflow and its expressions
// ---------------------------------------------------------------------------------------------

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  if?: unknown;
  shell?: string;
  env?: Record<string, unknown>;
  "continue-on-error"?: unknown;
};
type Job = {
  name?: string;
  if?: unknown;
  needs?: string | string[];
  env?: Record<string, unknown>;
  steps?: Step[];
  concurrency?: unknown;
  "continue-on-error"?: unknown;
};
type Workflow = {
  on: Record<string, { types?: string[]; branches?: string[] }>;
  concurrency: Record<string, unknown>;
  jobs: Record<string, Job>;
};

const ci = () => parse(text(".github/workflows/ci.yml")) as Workflow;

/** The one job with this check name, and its id. */
function named(name: string): [string, Job] {
  const found = Object.entries(ci().jobs).filter(([id, job]) => (job.name ?? id) === name);
  expect(found.length, `jobs named ${name}`).toBe(1);
  return found[0] as [string, Job];
}

type Value = string | boolean;
type Context = Record<string, string>;

function splitTop(e: string, op: string): string[] {
  const out: string[] = [];
  let quote = false;
  let start = 0;
  for (let i = 0; i < e.length; i++) {
    if (e[i] === "'") quote = !quote;
    else if (!quote && e.startsWith(op, i)) {
      out.push(e.slice(start, i));
      start = i + op.length;
      i += op.length - 1;
    }
  }
  out.push(e.slice(start));
  return out;
}

const truthy = (v: Value) => v !== "" && v !== false;

/** `||`, `&&`, `==`, `!=`, string literals, always() and the names in `ctx`; the rest throws. */
function evaluate(expr: string, ctx: Context): Value {
  const e = expr.trim();
  for (const op of ["||", "&&"]) {
    const parts = splitTop(e, op);
    if (parts.length === 1) continue;
    let v: Value = "";
    for (const part of parts) {
      v = evaluate(part, ctx);
      if (truthy(v) === (op === "||")) return v;
    }
    return v;
  }
  for (const op of ["!=", "=="]) {
    const sides = splitTop(e, op);
    if (sides.length !== 2) continue;
    // GitHub compares strings without regard to case.
    const [a, b] = sides.map((s) => String(evaluate(s, ctx)).toLowerCase());
    return (a === b) === (op === "==");
  }
  if (/^'[^']*'$/.test(e)) return e.slice(1, -1);
  if (e === "always()") return true;
  if (Object.hasOwn(ctx, e)) return ctx[e] as string;
  throw new Error(`unsupported expression: ${e}`);
}

const interpolate = (value: unknown, ctx: Context) =>
  String(value ?? "").replace(/\$\{\{([\s\S]*?)\}\}/g, (_, e: string) => String(evaluate(e, ctx)));

function condition(cond: unknown, ctx: Context): boolean {
  if (cond === undefined) return true;
  const s = String(cond).trim();
  return truthy(evaluate(/^\$\{\{([\s\S]*)\}\}$/.exec(s)?.[1] ?? s, ctx));
}

const SHA_ONE = "1".repeat(39).concat("a");
const SHA_TWO = "2".repeat(39).concat("b");

/** A push of `sha` to main. */
const push = (sha: string): Context => ({
  "github.event_name": "push",
  "github.event.action": "",
  "github.ref": "refs/heads/main",
  "github.ref_name": "main",
  "github.head_ref": "",
  "github.base_ref": "",
  "github.sha": sha,
  "github.workflow": "CI",
  "github.event.number": "",
  "github.event.pull_request.number": "",
  "github.event.pull_request.head.sha": "",
  "github.event.pull_request.head.ref": "",
});

/** A pull_request event. Every pull request here has the same branch name, as two forks may. */
const pull = (number: number, action: string, merged: false | string = false): Context => ({
  "github.event_name": "pull_request",
  "github.event.action": action,
  "github.ref": merged === false ? `refs/pull/${number}/merge` : "refs/heads/main",
  "github.ref_name": merged === false ? `${number}/merge` : "main",
  "github.head_ref": "topic",
  "github.base_ref": "main",
  // Another merge commit for each event while it is open; main's own once it merged.
  "github.sha": merged === false ? `${number}${action}`.padEnd(40, "0") : merged,
  "github.workflow": "CI",
  "github.event.number": String(number),
  "github.event.pull_request.number": String(number),
  "github.event.pull_request.head.sha": `${action}${number}`.padEnd(40, "0"),
  "github.event.pull_request.head.ref": "topic",
});

const ACTIONS = ["opened", "synchronize", "reopened", "labeled", "unlabeled", "edited"];

// ---------------------------------------------------------------------------------------------
// AC1
// ---------------------------------------------------------------------------------------------

describe("S-067 AC1: pull request events never share the group of a push to main", () => {
  // GitHub compares group names without regard to case.
  const group = (ctx: Context) => interpolate(ci().concurrency.group, ctx).toLowerCase();
  const seven = () => [
    ...ACTIONS.map((a) => pull(7, a)),
    ...["labeled", "unlabeled", "edited"].map((a) => pull(7, a, SHA_ONE)),
  ];

  it("gives every event of pull request 7, open or merged, one group, which no push has", () => {
    const groups = new Set(seven().map(group));
    expect([...groups]).toHaveLength(1);
    expect(groups.has(group(push(SHA_ONE)))).toBe(false);
    expect(groups.has(group(push(SHA_TWO)))).toBe(false);
  });

  it("gives another pull request another group, open or merged", () => {
    const groups = new Set(seven().map(group));
    for (const other of [pull(8, "opened"), pull(8, "labeled", SHA_TWO)]) {
      expect(groups.has(group(other))).toBe(false);
      expect(group(other)).not.toBe(group(push(SHA_TWO)));
    }
  });

  it("gives each merge commit pushed to main a group of its own, so each run finishes", () => {
    expect(group(push(SHA_ONE))).not.toBe(group(push(SHA_TWO)));
  });

  it("still cancels the run in progress of the same group, and no job adds its own group", () => {
    expect(ci().concurrency["cancel-in-progress"]).toBe(true);
    for (const [id, job] of Object.entries(ci().jobs)) expect(job.concurrency, id).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// AC2
// ---------------------------------------------------------------------------------------------

const JUDGES = ["check", "spl-gates", "spl-security"];
const RESULTS = ["success", "failure", "cancelled", "skipped"];

/** Runs one step's script as the runner does. */
function bash(step: Step, cwd: string, env: Record<string, string>) {
  expect(step.uses, "a step that is a script").toBeUndefined();
  expect(step.shell ?? "bash").toBe("bash");
  const script = join(temp(), "step.sh");
  writeFileSync(script, String(step.run));
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", script], {
    cwd,
    env: { PATH: "/usr/bin:/bin", HOME: cwd, ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Runs the verdict job for these results of `JUDGES`. */
function verdict(results: string[]) {
  const [, job] = named("spl-verdict");
  const ctx = pull(7, "synchronize");
  ctx[`needs.${named("spl-locked-tests")[0]}.result`] = "success";
  JUDGES.forEach((name, i) => {
    ctx[`needs.${named(name)[0]}.result`] = results[i] as string;
  });
  const cwd = temp();
  let out = "";
  for (const step of job.steps ?? []) {
    if (!condition(step.if, ctx)) continue;
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...job.env, ...step.env })) env[k] = interpolate(v, ctx);
    const r = bash({ ...step, run: interpolate(step.run, ctx) }, cwd, env);
    out += r.out;
    if (r.code !== 0) return { code: r.code, out };
  }
  return { code: 0, out };
}

/** The first result that follows each mention of the job `name` on a line of `out`. */
function reported(out: string, name: string): string[] {
  const found: string[] = [];
  for (const line of out.split("\n"))
    for (const m of line.matchAll(new RegExp(`(?<![\\w-])${name}(?![\\w-])(.*)`, "g")))
      found.push(/\b(success|failure|cancelled|skipped)\b/.exec(m[1] as string)?.[1] ?? "none");
  return found;
}

describe("S-067 AC2: spl-verdict passes only when check, spl-gates and spl-security passed", () => {
  for (const check of RESULTS) {
    it(`judges the 16 combinations with check ${check}`, () => {
      for (const gates of RESULTS) {
        for (const security of RESULTS) {
          const results = [check, gates, security];
          const { code, out } = verdict(results);
          const about = `${results.join(", ")}:\n${out}`;
          if (results.every((r) => r === "success")) {
            expect(code, about).toBe(0);
            expect(out, about).not.toMatch(/::error/);
            continue;
          }
          expect(code, about).not.toBe(0);
          expect(out, about).toMatch(/^::error/m);
          JUDGES.forEach((name, i) => {
            const said = new Set(reported(out, name));
            if (results[i] === "success") said.delete("success");
            expect([...said], `${name} in ${about}`).toEqual(
              results[i] === "success" ? [] : [results[i]],
            );
          });
        }
      }
    });
  }

  it("needs the three jobs and spl-locked-tests", () => {
    const needs = [named("spl-verdict")[1].needs ?? []].flat();
    for (const name of [...JUDGES, "spl-locked-tests"]) expect(needs).toContain(named(name)[0]);
  });

  it("runs under always() on every pull_request event", () => {
    const [, job] = named("spl-verdict");
    expect(String(job.if)).toMatch(/\balways\(\)/);
    for (const action of ACTIONS) expect(condition(job.if, pull(7, action)), action).toBe(true);
    expect(condition(job.if, pull(7, "labeled", SHA_ONE))).toBe(true);
  });

  it("has no continue-on-error, and neither has a job whose result it reads", () => {
    for (const name of ["spl-verdict", ...JUDGES]) {
      const [, job] = named(name);
      for (const part of [job, ...(job.steps ?? [])])
        expect(part["continue-on-error"], name).toBeUndefined();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC3
// ---------------------------------------------------------------------------------------------

/** The step of spl-gates that copies the base's action over ./action. */
function copyStep(): Step {
  const steps = named("spl-gates")[1].steps ?? [];
  const found = steps.filter((s) => s.run?.includes("base/action"));
  expect(found.length, "one step reads base/action").toBe(1);
  expect(steps.indexOf(found[0] as Step)).toBeLessThan(
    steps.findIndex((s) => s.uses === "./action"),
  );
  return found[0] as Step;
}

/** Runs the copy step with `action` as the base's action.yml (undefined: no such file). */
function copy(action: string | undefined) {
  const cwd = temp();
  const files: Record<string, string> = {
    "action/action.yml": "name: other\n",
    "action/left-over.txt": "x\n",
    "base/action/tool.sh": "#!/bin/sh\n",
    "base/action/nested/data.jq": ".\n",
  };
  if (action !== undefined) files["base/action/action.yml"] = action;
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  }
  chmodSync(join(cwd, "base/action/tool.sh"), 0o755);
  const step = copyStep();
  expect(step.if).toBeUndefined();
  expect(step["continue-on-error"]).toBeUndefined();
  return { cwd, ...bash(step, cwd, {}) };
}

/** An action.yml from its top-level parts, with a step that names everything the gate runs. */
const RUNS = [
  "runs:",
  "  using: composite",
  "  steps:",
  "    - shell: bash",
  "      run: node dist/cli.js check pr && spl check tests",
];
const action = (...lines: string[]) => `${["name: gates", ...lines].join("\n")}\n`;

/** This repository's action, changed by `edit`. */
function ours(edit: (a: { inputs: Record<string, unknown> }) => void): string {
  const a = parse(text("action/action.yml"));
  edit(a);
  return stringify(a);
}

const WITHOUT: Record<string, string | undefined> = {
  "this repository's action with only the report input taken out": ours((a) => {
    delete a.inputs.report;
  }),
  "an action from before the locked tests were judged": action(
    "inputs:",
    "  dir: { required: false, default: '.' }",
    "runs:",
    "  using: composite",
    "  steps:",
    "    - shell: bash",
    "      run: node dist/cli.js check pr",
  ),
  "a description that spells the input out": action(
    "description: |",
    "  With report, spl check tests judges it.",
    "  inputs:",
    "    report:",
    "  report:",
    "inputs:",
    "  dir:",
    "    required: false",
    ...RUNS,
  ),
  "another input's description that spells it out": action(
    "inputs:",
    "  dir:",
    "    description: |",
    "      The folder. See also:",
    "      report:",
    "    required: false",
    "  source:",
    "    report: spl check tests",
    ...RUNS,
  ),
  "a comment in its place": action(
    "inputs:",
    "  dir:",
    "    required: false",
    "  # report:",
    "  #   required: false",
    "#  report:",
    ...RUNS,
  ),
  "inputs whose names only hold the word": action(
    "inputs:",
    "  report-dir:",
    "    required: false",
    "  old-report:",
    "    required: false",
    "  report_file: { required: false }",
    ...RUNS,
  ),
  "a report output, not an input": action(
    "inputs:",
    "  dir:",
    "    required: false",
    "outputs:",
    "  report:",
    "    value: spl check tests",
    ...RUNS,
  ),
  "no inputs at all": action("description: spl check tests reads report", ...RUNS),
  "no action.yml": undefined,
};

const WITH: Record<string, string> = {
  "this repository's action": text("action/action.yml"),
  "this repository's action, written by a YAML library": ours(() => {}),
  "an input on one line": action(
    "inputs:",
    "  dir: { required: false, default: '.' }",
    "  report: { required: false, default: '' }",
    ...RUNS,
  ),
  "the input first, four spaces deep, after runs and a comment": action(
    ...RUNS,
    "inputs: # what it reads",
    "",
    "    # The report.",
    "    report:",
    "        required: false",
    "    dir:",
    "        required: false",
  ),
};

describe("S-067 AC3: spl-gates refuses a base whose action declares no report input", () => {
  for (const [what, yml] of Object.entries(WITHOUT)) {
    it(`fails and says so: ${what}`, () => {
      if (yml !== undefined) expect(parse(yml).inputs?.report).toBeUndefined();
      const { code, out } = copy(yml);
      expect(code, out).not.toBe(0);
      const errors = out.split("\n").filter((l) => l.startsWith("::error"));
      expect(errors.join("\n")).toMatch(/\breport\b.*\binput\b|\binput\b.*\breport\b/);
    });
  }

  for (const [what, yml] of Object.entries(WITH)) {
    it(`copies the base's action as it is: ${what}`, () => {
      expect(parse(yml).inputs.report).toBeDefined();
      const { code, out, cwd } = copy(yml);
      expect(code, out).toBe(0);
      expect(out).not.toMatch(/::error/);
      expect(readdirSync(join(cwd, "action")).sort()).toEqual(["action.yml", "nested", "tool.sh"]);
      expect(readFileSync(join(cwd, "action/action.yml"), "utf8")).toBe(yml);
      expect(readFileSync(join(cwd, "action/nested/data.jq"), "utf8")).toBe(".\n");
      expect(statSync(join(cwd, "action/tool.sh")).mode & 0o111).not.toBe(0);
      expect(existsSync(join(cwd, "base/action/action.yml"))).toBe(true);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// AC4
// ---------------------------------------------------------------------------------------------

/** The sentences of a text, on one line each. */
const sentences = (s: string) =>
  s
    .replace(/\s+/g, " ")
    .split(/(?<=[.;:])\s/)
    .map((x) => x.trim());

/** Fails unless `s` states the merge rule. */
function statesTheRule(s: string) {
  const all = sentences(s);
  expect(
    all.some((x) => /\brequires? (?:[\w ]* )?`spl-verdict`/.test(x)),
    `requires spl-verdict: ${s}`,
  ).toBe(true);
  expect(
    all.some(
      (x) => /\bpasses only when\b/.test(x) && JUDGES.every((name) => x.includes(`\`${name}\``)),
    ),
    `passes only when the three passed: ${s}`,
  ).toBe(true);
  expect(s.replace(/\s+/g, " ")).toMatch(
    /\b(?:skipped or cancelled|cancelled or skipped) job is not a pass\b/,
  );
}

describe("S-067 AC4: the merge rule and the owner's settings name spl-verdict", () => {
  const COPIES = [".sprint/workflow.yaml", "templates/sprint/workflow.yaml"];
  const description = (path: string) => String(parse(text(path)).gates.ci_gates.description);

  it("has the same description in both copies", () => {
    expect(description(COPIES[1] as string)).toBe(description(COPIES[0] as string));
  });

  for (const path of COPIES) {
    it(`states the merge rule and the labels in ${path}`, () => {
      statesTheRule(description(path));
      for (const label of ["oracle-change-approved", "no-story", "judge-change-approved"])
        expect(description(path)).toContain(label);
    });
  }

  it("asks the owner to require spl-verdict in docs/limitations.md", () => {
    const items = text("docs/limitations.md")
      .split("\n")
      .filter((l) => /^- .*branch protection/.test(l));
    expect(items).toHaveLength(1);
    statesTheRule(items[0] as string);
  });
});

// ---------------------------------------------------------------------------------------------
// AC5
// ---------------------------------------------------------------------------------------------

describe("S-067 AC5: each event starts the jobs it started before", () => {
  const PULL_ONLY = ["spl-locked-tests", "spl-gates", "spl-security", "spl-verdict"];

  it("runs on pushes to main and on the same pull_request events", () => {
    expect(ci().on.push).toEqual({ branches: ["main"] });
    expect([...(ci().on.pull_request?.types ?? [])].sort()).toEqual([...ACTIONS].sort());
  });

  it("runs check, and skips the four pull request jobs, on a push to main", () => {
    const [, check] = named("check");
    expect(check.if).toBeUndefined();
    expect(check.needs).toBeUndefined();
    for (const name of PULL_ONLY)
      expect(condition(named(name)[1].if, push(SHA_ONE)), name).toBe(false);
  });

  it("runs all five on every pull_request event", () => {
    for (const name of PULL_ONLY)
      for (const event of [...ACTIONS.map((a) => pull(7, a)), pull(7, "labeled", SHA_ONE)])
        expect(condition(named(name)[1].if, event), name).toBe(true);
  });
});
