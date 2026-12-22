// Stricter acceptance tests for S-067, written by the clean-context reviewer of its pull request
// (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). Locked oracle: do not edit.
//
// They run the scripts of `spl-verdict`, and the step of `spl-gates` that copies the base's
// action, with the shell the runner picks for each: `bash -e` when the step names no shell, and
// `bash -eo pipefail` when it says `bash`. They kill a verdict step skipped on some event, a
// script whose failure a pipe hides, a filter that keeps the verdict from running, and a rule that
// says the opposite.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s067-r1-"));
  dirs.push(dir);
  return dir;
}

const text = (path: string) => readFileSync(resolve(path), "utf8");

type Defaults = { run?: { shell?: string } };
type Step = { run?: string; uses?: string; if?: unknown; shell?: string; env?: object };
type Job = { name?: string; steps?: Step[]; env?: object; defaults?: Defaults };
type Workflow = {
  on: { pull_request: Record<string, unknown> };
  jobs: Record<string, Job>;
  defaults?: Defaults;
};
const ci = () => parse(text(".github/workflows/ci.yml")) as Workflow;

function named(name: string): [string, Job] {
  const found = Object.entries(ci().jobs).filter(([id, job]) => (job.name ?? id) === name);
  expect(found.length, `jobs named ${name}`).toBe(1);
  return found[0] as [string, Job];
}

type Context = Record<string, string>;
type Value = string | boolean;

/** `||`, `&&`, `==`, `!=`, string literals, always() and the names in `ctx`; the rest throws. */
function evaluate(expr: string, ctx: Context): Value {
  const e = expr.trim();
  for (const op of ["||", "&&"]) {
    const at = e.indexOf(op);
    if (at < 0) continue;
    const left = evaluate(e.slice(0, at), ctx);
    const isTrue = left !== "" && left !== false;
    return isTrue === (op === "||") ? left : evaluate(e.slice(at + 2), ctx);
  }
  const sides = e.split(/([!=]=)/);
  if (sides.length === 3) {
    const [a, b] = [sides[0], sides[2]].map((s) => String(evaluate(String(s), ctx)).toLowerCase());
    return (a === b) === (sides[1] === "==");
  }
  if (/^'[^']*'$/.test(e)) return e.slice(1, -1);
  if (e === "always()" || e === "success()") return true;
  if (Object.hasOwn(ctx, e)) return ctx[e] as string;
  throw new Error(`unsupported expression: ${e}`);
}

const interpolate = (value: unknown, ctx: Context) =>
  String(value ?? "").replace(/\$\{\{([\s\S]*?)\}\}/g, (_, e: string) => String(evaluate(e, ctx)));

function runs(cond: unknown, ctx: Context): boolean {
  if (cond === undefined) return true;
  const s = String(cond).trim();
  const v = evaluate(/^\$\{\{([\s\S]*)\}\}$/.exec(s)?.[1] ?? s, ctx);
  return v !== "" && v !== false;
}

/** Runs one step's script with the shell the runner would use. */
function script(job: Job, step: Step, ctx: Context, cwd: string) {
  expect(step.uses, "a step that is a script").toBeUndefined();
  const shell = step.shell ?? job.defaults?.run?.shell ?? ci().defaults?.run?.shell;
  const flags = { "": ["-e"], bash: ["--noprofile", "--norc", "-eo", "pipefail"] }[shell ?? ""];
  if (flags === undefined) throw new Error(`unsupported shell: ${shell}`);
  const file = join(temp(), "step.sh");
  writeFileSync(file, interpolate(step.run, ctx));
  const env: Record<string, string> = { PATH: "/usr/bin:/bin", HOME: cwd };
  for (const [k, v] of Object.entries({ ...job.env, ...step.env })) env[k] = interpolate(v, ctx);
  const r = spawnSync("bash", [...flags, file], { cwd, env, encoding: "utf8", timeout: 30_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const ACTIONS = ["opened", "synchronize", "reopened", "labeled", "unlabeled", "edited"];
const JUDGES = ["check", "spl-gates", "spl-security"];

/** A pull_request event of pull request 7, open or merged. */
const event = (action: string, merged: boolean): Context => ({
  "github.event_name": "pull_request",
  "github.event.action": action,
  "github.ref": merged ? "refs/heads/main" : "refs/pull/7/merge",
  "github.ref_name": merged ? "main" : "7/merge",
  "github.head_ref": "topic",
  "github.base_ref": "main",
  "github.event.pull_request.number": "7",
});
const EVENTS: [string, Context][] = [
  ...ACTIONS.map((a): [string, Context] => [`${a}, open`, event(a, false)]),
  ...ACTIONS.slice(3).map((a): [string, Context] => [`${a}, merged`, event(a, true)]),
];

/** The verdict job's exit code and output for these results of `JUDGES`. */
function verdict(ctx: Context, results: string[]) {
  const [, job] = named("spl-verdict");
  const all: Context = { ...ctx, [`needs.${named("spl-locked-tests")[0]}.result`]: "success" };
  JUDGES.forEach((name, i) => {
    all[`needs.${named(name)[0]}.result`] = results[i] as string;
  });
  let out = "";
  for (const step of job.steps ?? []) {
    if (!runs(step.if, all)) continue;
    const r = script(job, step, all, temp());
    out += r.out;
    if (r.code !== 0) return { code: r.code, out };
  }
  return { code: 0, out };
}

describe("S-067 AC2: spl-verdict judges every pull_request event, as the runner runs it", () => {
  for (const [what, ctx] of EVENTS) {
    it(`fails for each job that did not pass, and passes when all did: ${what}`, () => {
      const passed = verdict(ctx, ["success", "success", "success"]);
      expect(passed.code, passed.out).toBe(0);
      JUDGES.forEach((name, i) => {
        for (const result of ["failure", "cancelled", "skipped"]) {
          const results = JUDGES.map((_, j) => (j === i ? result : "success"));
          const { code, out } = verdict(ctx, results);
          expect(code, `${name} ${result}:\n${out}`).not.toBe(0);
          expect(out).toMatch(new RegExp(`^::error.*(?<![\\w-])${name}(?![\\w-]).*${result}`, "m"));
        }
      });
    });
  }

  it("has no branch or path filter that keeps it from running on a pull request", () => {
    expect(Object.keys(ci().on.pull_request)).toEqual(["types"]);
  });
});

describe("S-067 AC3: the copy step refuses a base without the report input, as the runner runs it", () => {
  /** Runs the copy step on a base whose action.yml is this repository's, changed by `edit`. */
  function copy(edit: (a: { inputs: Record<string, unknown> }) => void) {
    const [, job] = named("spl-gates");
    const steps = (job.steps ?? []).filter((s) => s.run?.includes("base/action"));
    expect(steps).toHaveLength(1);
    const cwd = temp();
    for (const dir of ["action", "base/action"]) mkdirSync(join(cwd, dir), { recursive: true });
    writeFileSync(join(cwd, "action/head.txt"), "the head's\n");
    const a = parse(text("action/action.yml"));
    edit(a);
    writeFileSync(join(cwd, "base/action/action.yml"), stringify(a));
    return { cwd, ...script(job, steps[0] as Step, event("synchronize", false), cwd) };
  }

  it("fails and says so when only the report input is missing", () => {
    const { code, out } = copy((a) => {
      delete a.inputs.report;
    });
    expect(code, out).not.toBe(0);
    expect(out).toMatch(/^::error.*\breport\b/m);
  });

  it("copies the base's action when it declares the input", () => {
    const { code, out, cwd } = copy(() => {});
    expect(code, out).toBe(0);
    expect(existsSync(join(cwd, "action/action.yml"))).toBe(true);
    expect(existsSync(join(cwd, "action/head.txt"))).toBe(false);
  });
});

describe("S-067 AC4: the rule and the owner's setting are stated, not denied", () => {
  const description = (path: string) => String(parse(text(path)).gates.ci_gates.description);
  const setting = () => {
    const items = text("docs/limitations.md").split("\n");
    return items.filter((l) => /^- .*branch protection/.test(l)).join("\n");
  };
  const TEXTS: [string, () => string][] = [
    [".sprint/workflow.yaml", () => description(".sprint/workflow.yaml")],
    ["templates/sprint/workflow.yaml", () => description("templates/sprint/workflow.yaml")],
    ["docs/limitations.md", setting],
  ];

  for (const [path, read] of TEXTS) {
    it(`requires spl-verdict without a negation in ${path}`, () => {
      const sentences = read()
        .replace(/\s+/g, " ")
        .split(/(?<=[.;:])\s/);
      const before = sentences.flatMap(
        (s) => /^(.*?)\brequires? (?:[\w ]* )?`spl-verdict`/.exec(s)?.slice(1, 2) ?? [],
      );
      expect(before.length).toBeGreaterThan(0);
      for (const s of before) expect(s).not.toMatch(/\b(?:no|not|never|nothing|cannot)\b|n't\b/i);
    });
  }
});
