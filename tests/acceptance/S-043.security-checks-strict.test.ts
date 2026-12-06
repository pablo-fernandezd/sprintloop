// Reviewer-written acceptance tests for S-043 (ADR 0008): they assert only what the criteria
// already require, and kill mutants that the locked tests let through.
//
// AC1: an entry expires against today's date when --today is not given.
// AC2: no piece of a matched credential is printed, for every kind, on stdout, stderr or summary.
// AC3: a security severity of 10.0 fails; a high result in a SARIF file's second run fails.
// AC1, AC2, AC3, AC4 (the CI job): the job's run steps, run in order the way the runner would,
// against a real git repository whose pull request has two commits. The secret scan covers every
// commit from the merge base, the audit reads the head's lockfile and the head's allowlist, the
// dependency list compares the merge base with the head, a failing check fails its step, and
// CodeQL's source folder is the head's tree.
//
// No credential-shaped string is written in this file: each one is assembled at run time.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const CLI = resolve("dist/cli.js");
const FIX = resolve("tests/fixtures/locked/S-043");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s043s-")));
  dirs.push(dir);
  return dir;
}

type Run = { status: number | null; all: string };
function spl(...args: string[]): Run {
  const r = spawnSync(process.execPath, [CLI, "security", ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    timeout: 30_000,
  });
  return { status: r.status, all: `${r.stdout}\n${r.stderr}` };
}

const body = (chars: string, n: number) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);

// ---------------------------------------------------------------------------------------------
// AC1: expiry is judged against today when --today is not given
// ---------------------------------------------------------------------------------------------

describe("S-043 AC1 (strict): without --today, an entry expires against today's date", () => {
  const list = (expires: string) => {
    const file = join(temp(), "allow.yaml");
    const e = {
      package: "pkg-omega",
      advisory: "GHSA-m2m3-m4m5-m6m7",
      reason: "Not reachable.",
      owner: "maintainer-one",
      expires,
    };
    writeFileSync(file, `${JSON.stringify({ allow: [e] })}\n`);
    return file;
  };
  const report = join(FIX, "audit/report-c.json");

  it("fails on an entry that expired years ago, and passes one that expires far ahead", () => {
    const old = spl("audit", "--report", report, "--allowlist", list("2020-01-01"));
    expect(old.status, old.all).toBe(1);
    expect(old.all.toLowerCase()).toContain("expire");
    const ahead = spl("audit", "--report", report, "--allowlist", list("2999-12-31"));
    expect(ahead.status, ahead.all).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// AC2: no piece of the matched text, for every kind
// ---------------------------------------------------------------------------------------------

/** Each credential-shaped string and the issuer's fixed prefix, which is not secret. */
const SECRETS: Record<string, { prefix: string; value: string }> = {
  githubClassic: { prefix: "ghp_", value: `${"gh"}p_${body("Zq7Rw2Lk", 36)}` },
  githubFine: { prefix: "github_pat_", value: `${"github"}_pat_${body("Hy4Tn8Vb_", 82)}` },
  npm: { prefix: "npm_", value: `${"np"}m_${body("Pk3Ws9Dx", 36)}` },
  slack: {
    prefix: "xoxb-",
    value: `${"xo"}xb-${body("4815", 12)}-${body("1623", 12)}-${body("Qa1Zs2", 24)}`,
  },
  aws: { prefix: "AKIA", value: `${"AK"}IA${body("Q7W3E9R2T5Y8U4I6", 16)}` },
  anthropic: { prefix: "sk-ant-api03-", value: `${"sk-"}ant-api03-${body("Mn5Bv7Cx_-", 90)}` },
  google: { prefix: "AIza", value: `${"AI"}za${body("Sy3Df6Gh9-", 35)}` },
};

/** No 8 characters in a row of the part after the prefix appear in `out`. */
function noPiece(out: string, prefix: string, value: string) {
  const secret = value.slice(prefix.length);
  for (let i = 0; i + 8 <= secret.length; i++) {
    expect(out, `piece ${i} of a ${prefix} string`).not.toContain(secret.slice(i, i + 8));
  }
}

describe("S-043 AC2 (strict): never the matched text, nor a piece of it, for every kind", () => {
  for (const [name, { prefix, value }] of Object.entries(SECRETS)) {
    it(`prints no piece of a ${name} string on stdout, stderr or in the summary`, () => {
      const dir = temp();
      const diff = join(dir, "pr.diff");
      const summary = join(dir, "summary.md");
      writeFileSync(
        diff,
        [
          "diff --git a/src/k.ts b/src/k.ts",
          "new file mode 100644",
          "index 0000000..1234567",
          "--- /dev/null",
          "+++ b/src/k.ts",
          "@@ -0,0 +1,2 @@",
          "+const a = 1;",
          `+const k = "${value}";`,
          "",
        ].join("\n"),
      );
      const r = spl("secrets", "--diff", diff, "--summary", summary);
      expect(r.status, r.all).toBe(1);
      expect(r.all).toContain("src/k.ts:2");
      noPiece(`${r.all}\n${readFileSync(summary, "utf8")}`, prefix, value);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// AC3: severities read as numbers, every run of a file
// ---------------------------------------------------------------------------------------------

type Rule = { id: string; severity?: string };
type Result = { rule: string; uri: string; line: number };
/** A run in the shape CodeQL writes: query rules in an extension, results point at them. */
function codeqlRun(rules: Rule[], results: Result[]) {
  return {
    tool: {
      driver: { name: "CodeQL", semanticVersion: "2.27.6", rules: [] },
      extensions: [
        {
          name: "codeql/javascript-queries",
          rules: rules.map((r) => ({
            id: r.id,
            name: r.id,
            properties:
              r.severity === undefined
                ? { tags: ["security"] }
                : { "security-severity": r.severity },
          })),
        },
      ],
    },
    results: results.map((x) => ({
      ruleId: x.rule,
      rule: {
        id: x.rule,
        index: rules.findIndex((r) => r.id === x.rule),
        toolComponent: { index: 0 },
      },
      message: { text: "finding" },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: x.uri, uriBaseId: "%SRCROOT%", index: 0 },
            region: { startLine: x.line },
          },
        },
      ],
    })),
  };
}
function sarifDir(runs: unknown[]): string {
  const dir = temp();
  writeFileSync(join(dir, "javascript.sarif"), JSON.stringify({ version: "2.1.0", runs }));
  return dir;
}

describe("S-043 AC3 (strict): every severity of 7.0 or more fails, in every run", () => {
  it("fails on a rule at 10.0, as a number and not as text", () => {
    const dir = sarifDir([
      codeqlRun(
        [
          { id: "js/rule-ten", severity: "10.0" },
          { id: "js/rule-low", severity: "6.9" },
        ],
        [
          { rule: "js/rule-ten", uri: "src/ten.ts", line: 10 },
          { rule: "js/rule-low", uri: "src/low.ts", line: 3 },
        ],
      ),
    ]);
    const r = spl("sarif", "--sarif", dir);
    expect(r.status, r.all).toBe(1);
    expect(r.all).toContain("js/rule-ten");
    expect(r.all).toContain("src/ten.ts:10");
    expect(r.all).not.toContain("js/rule-low");
  });

  it("fails on a high result in the second run of a file", () => {
    const dir = sarifDir([
      codeqlRun(
        [{ id: "js/rule-a", severity: "5.0" }],
        [{ rule: "js/rule-a", uri: "src/a.ts", line: 1 }],
      ),
      codeqlRun(
        [{ id: "js/rule-b", severity: "8.8" }],
        [{ rule: "js/rule-b", uri: "src/b.ts", line: 2 }],
      ),
    ]);
    const r = spl("sarif", "--sarif", dir);
    expect(r.status, r.all).toBe(1);
    expect(r.all).toContain("js/rule-b");
    expect(r.all).toContain("src/b.ts:2");
  });
});

// ---------------------------------------------------------------------------------------------
// AC1 to AC4 in CI: the job's run steps against a real repository
// ---------------------------------------------------------------------------------------------

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  shell?: string;
  env?: object;
  with?: object;
};
function securitySteps(): Step[] {
  const found: Step[][] = [];
  for (const f of readdirSync(join(ROOT, ".github/workflows")).filter((x) => /\.ya?ml$/.test(x))) {
    const wf = parse(readFileSync(join(ROOT, ".github/workflows", f), "utf8"));
    for (const job of Object.values((wf.jobs ?? {}) as Record<string, { steps?: Step[] }>)) {
      const s = job.steps ?? [];
      if (s.some((x) => x.uses?.startsWith("github/codeql-action/analyze@"))) found.push(s);
    }
  }
  expect(found.length).toBe(1);
  return found[0] as Step[];
}

const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, ...GIT_ENV },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function put(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}
function commit(dir: string, message: string): string {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

const ADVISORY = "GHSA-2c3f-4g5h-6j7m";
const KEY = `${"AK"}IA${body("Z9Y8X7W6V5U4T3S2", 16)}`;
const manifest = (deps: Record<string, string>) =>
  `${JSON.stringify({ name: "app", version: "1.0.0", dependencies: deps }, null, 2)}\n`;
function lockfile(pkgs: Record<string, string>): string {
  const packages: Record<string, unknown> = { "": { name: "app", version: "1.0.0" } };
  for (const [n, v] of Object.entries(pkgs)) packages[`node_modules/${n}`] = { version: v };
  return `${JSON.stringify({ name: "app", lockfileVersion: 3, requires: true, packages }, null, 2)}\n`;
}
const ALLOW_NONE = "allow: []\n";
const ALLOW_ALPHA = `allow:\n  - package: pkg-alpha\n    advisory: ${ADVISORY}\n    reason: Not reachable.\n    owner: maintainer-one\n    expires: "2999-12-31"\n`;

type Scenario = { secretFirst: boolean; headAllow: string };
type JobRun = {
  status: Record<string, number | null>;
  summary: string;
  out: string;
  sourceRoot: string;
};

/**
 * A repository whose main advanced after the pull request branched. The pull request's first
 * commit adds pkg-alpha 2.0.0 as a runtime dependency (and, with `secretFirst`, a credential on
 * line 2 of config/app.env); its second commit adds src/only-in-head.ts and the head's allowlist.
 */
function runJob(s: Scenario): JobRun {
  const root = temp();
  const origin = join(root, "origin");
  const ws = join(root, "workspace");
  const runnerTemp = join(root, "runner-temp");
  const stubs = join(root, "stubs");
  for (const d of [origin, ws, runnerTemp, stubs]) mkdirSync(d);
  git(origin, "init", "-q", "--template=", "-b", "main");
  put(origin, {
    "package.json": manifest({ "left-pad": "^1.3.0" }),
    "package-lock.json": lockfile({ "left-pad": "1.3.0" }),
    "docs/security/audit-allowlist.yaml": ALLOW_NONE,
    "src/index.ts": "export const one = 1;\n",
    "src/security/audit.ts": "export {};\n",
    "tests/unit/a.test.ts": "export {};\n",
  });
  commit(origin, "base");
  git(origin, "checkout", "-q", "-b", "pr");
  put(origin, {
    "package.json": manifest({ "left-pad": "^1.3.0", "pkg-alpha": "^2.0.0" }),
    "package-lock.json": lockfile({ "left-pad": "1.3.0", "pkg-alpha": "2.0.0" }),
    "config/app.env": `HOST=localhost\n${s.secretFirst ? `KEY_ID=${KEY}` : "KEY_ID=from-env"}\n`,
  });
  commit(origin, "pr one");
  put(origin, {
    "src/only-in-head.ts": "export const head = 1;\n",
    "docs/security/audit-allowlist.yaml": s.headAllow,
  });
  const headSha = commit(origin, "pr two");
  git(origin, "checkout", "-q", "main");
  put(origin, { "src/only-in-base.ts": "export const base = 1;\n" });
  const baseSha = commit(origin, "main moves on");

  git(ws, "clone", "-q", "--template=", "--no-local", origin, "head");
  git(join(ws, "head"), "checkout", "-q", "--detach", headSha);
  git(ws, "clone", "-q", "--template=", "--no-local", origin, "base");
  git(join(ws, "base"), "checkout", "-q", "--detach", baseSha);

  // npm: install does nothing, build writes a dist/cli.js that runs the CLI under test, and
  // audit reports a high advisory when the lockfile in its folder holds pkg-alpha.
  const vulnerable = join(root, "vulnerable.json");
  const clean = join(root, "clean.json");
  writeFileSync(
    vulnerable,
    JSON.stringify({
      auditReportVersion: 2,
      vulnerabilities: {
        "pkg-alpha": {
          name: "pkg-alpha",
          severity: "high",
          isDirect: true,
          via: [
            {
              source: 1,
              name: "pkg-alpha",
              dependency: "pkg-alpha",
              title: "Prototype pollution",
              url: `https://github.com/advisories/${ADVISORY}`,
              severity: "high",
              cwe: [],
              cvss: { score: 7.5, vectorString: null },
              range: "<2.0.1",
            },
          ],
          effects: [],
          range: "<2.0.1",
          nodes: ["node_modules/pkg-alpha"],
          fixAvailable: true,
        },
      },
      metadata: { vulnerabilities: { high: 1, total: 1 } },
    }),
  );
  writeFileSync(clean, readFileSync(join(FIX, "audit/report-c.json")));
  const cliUrl = pathToFileURL(CLI).href;
  writeFileSync(
    join(stubs, "npm"),
    [
      "#!/bin/sh",
      'case "$1" in',
      `  run) if [ "$2" = build ]; then mkdir -p dist && printf '%s\\n' 'await import("${cliUrl}");' > dist/cli.js; fi ;;`,
      `  audit) if grep -q '"node_modules/pkg-alpha"' package-lock.json; then cat '${vulnerable}'; exit 1; fi; cat '${clean}' ;;`,
      "esac",
      "exit 0",
      "",
    ].join("\n"),
  );
  chmodSync(join(stubs, "npm"), 0o755);

  const expressions: Record<string, string> = {
    "github.event.pull_request.base.sha": baseSha,
    "github.event.pull_request.head.sha": headSha,
    "runner.temp": runnerTemp,
    "github.workspace": ws,
  };
  const expand = (v: unknown) =>
    String(v).replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_, e: string) => {
      if (!(e in expressions)) throw new Error(`no value for ${e}`);
      return expressions[e] as string;
    });
  const envFile = join(root, "github_env");
  const summary = join(root, "summary.md");
  writeFileSync(envFile, "");
  writeFileSync(summary, "");
  const status: Record<string, number | null> = {};
  let out = "";
  let sourceRoot = ws;
  for (const [i, step] of securitySteps().entries()) {
    if (step.uses?.startsWith("github/codeql-action/init@")) {
      const sr = (step.with as Record<string, unknown> | undefined)?.["source-root"];
      if (sr !== undefined) sourceRoot = resolve(ws, expand(sr));
    }
    if (typeof step.run !== "string") continue;
    const script = join(root, `step-${i}.sh`);
    writeFileSync(script, step.run);
    const shell =
      step.shell === "bash"
        ? ["bash", "--noprofile", "--norc", "-eo", "pipefail", script]
        : step.shell === undefined
          ? ["bash", "-e", script]
          : null;
    if (shell === null) throw new Error(`shell ${step.shell} is not one this test runs`);
    const env: Record<string, string> = {
      PATH: `${stubs}:${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: root,
      RUNNER_TEMP: runnerTemp,
      GITHUB_WORKSPACE: ws,
      GITHUB_ENV: envFile,
      GITHUB_STEP_SUMMARY: summary,
    };
    for (const line of readFileSync(envFile, "utf8").split("\n")) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
      if (m) env[m[1] as string] = m[2] as string;
    }
    for (const [k, v] of Object.entries(step.env ?? {})) env[k] = expand(v);
    const [cmd, ...args] = shell;
    const r = spawnSync(cmd as string, args, { cwd: ws, encoding: "utf8", env, timeout: 60_000 });
    status[step.run] = r.status;
    out += `${r.stdout}\n${r.stderr}\n`;
  }
  return { status, summary: readFileSync(summary, "utf8"), out, sourceRoot };
}

const stepOf = (re: RegExp) => {
  const found = securitySteps().filter((s) => typeof s.run === "string" && re.test(s.run));
  expect(found.length).toBe(1);
  return (found[0] as Step).run as string;
};

/** The names of the files below `dir`, outside .git folders. */
function namesBelow(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".git") continue;
    if (e.isDirectory()) out.push(...namesBelow(join(dir, e.name)));
    else out.push(e.name);
  }
  return out;
}

describe("S-043 AC1-AC4 (strict): the job's checks judge the whole pull request, from the head", () => {
  it("fails the secret scan on a credential added by the pull request's first commit, from the merge base", () => {
    const job = runJob({ secretFirst: true, headAllow: ALLOW_NONE });
    expect(job.status[stepOf(/\bsecurity\s+secrets\b/)], job.out).not.toBe(0);
    expect(job.summary).toContain("config/app.env:2");
    expect(`${job.out}${job.summary}`).not.toContain(KEY.slice(4, 12));
  });

  it("audits the head's lockfile: a high advisory of a package the pull request adds fails the step", () => {
    const job = runJob({ secretFirst: false, headAllow: ALLOW_NONE });
    expect(job.status[stepOf(/\bsecurity\s+audit\b/)], job.out).not.toBe(0);
    expect(job.summary).toContain("pkg-alpha");
    expect(job.summary).toContain(ADVISORY);
    expect(job.status[stepOf(/\bsecurity\s+secrets\b/)], job.out).toBe(0);
  });

  it("uses the head's allowlist: an entry the pull request adds allows that advisory", () => {
    const job = runJob({ secretFirst: false, headAllow: ALLOW_ALPHA });
    expect(job.status[stepOf(/\bsecurity\s+audit\b/)], job.out).toBe(0);
  });

  it("lists the runtime dependency the pull request adds, from the merge base to the head", () => {
    const job = runJob({ secretFirst: false, headAllow: ALLOW_NONE });
    expect(job.status[stepOf(/\bsecurity\s+deps\b/)], job.out).toBe(0);
    const lines = job.summary.split("\n").filter((l) => /\bpkg-alpha\b/.test(l));
    expect(
      lines.some((l) => /2\.0\.0/.test(l)),
      job.summary,
    ).toBe(true);
    expect(job.summary).not.toMatch(/\bleft-pad\b/);
  });

  it("gives CodeQL the head's tree, not the base's, and fails when CodeQL wrote no SARIF", () => {
    const job = runJob({ secretFirst: false, headAllow: ALLOW_NONE });
    const names = namesBelow(job.sourceRoot);
    expect(names).toContain("only-in-head.ts");
    expect(names).not.toContain("only-in-base.ts");
    expect(job.status[stepOf(/\bsecurity\s+sarif\b/)], job.out).not.toBe(0);
  });
});
