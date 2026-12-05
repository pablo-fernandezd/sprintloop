// Acceptance tests for S-043: security checks on every pull request in CI.
// Locked oracle: do not edit after the spec commit.
//
// AC1, AC2 and AC4 run `spl security audit|secrets|deps` (dist/cli.js) over the fixtures in
// tests/fixtures/locked/S-043/ and over files written to a temp folder. AC3 runs
// `spl security sarif` over SARIF fixtures and parses the workflow. AC5 parses every workflow and
// action/action.yml, and runs the job's build step the way the runner would, in a temp workspace,
// with a stub `npm` on PATH. AC6 reads docs/security/secure-coding.md and the plugin's agents.
//
// No credential-shaped string is written in this file or in a fixture: each one is assembled at
// run time from pieces, so that the repository's own secret scan does not flag this file.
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
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s043-")));
  dirs.push(dir);
  return dir;
}

type Run = { status: number | null; stdout: string; stderr: string; all: string };

function spl(...args: string[]): Run {
  const r = spawnSync(process.execPath, [CLI, "security", ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    timeout: 30_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, all: `${r.stdout}\n${r.stderr}` };
}

/** The check itself failed with a message: not the command line parser, and not a crash. */
function failedClosed(r: Run) {
  expect(r.status, r.all).toBe(1);
  expect(r.all.trim()).not.toBe("");
  expect(r.all).not.toMatch(/unknown command|unknown option|required option|too many arguments/i);
  expect(r.all).not.toMatch(/\n\s+at .+:\d+:\d+\)?\n/);
}

// ---------------------------------------------------------------------------------------------
// AC1: npm audit report and allowlist
// ---------------------------------------------------------------------------------------------

const ALPHA = "GHSA-2c3f-4g5h-6j7m"; // pkg-alpha, high
const BETA = "GHSA-7m8p-9q2r-3v4w"; // pkg-beta, critical
const GAMMA = "GHSA-c4f5-g6h7-j8m9"; // pkg-gamma, moderate
const DELTA = "GHSA-p2q3-r4v5-w6x7"; // pkg-delta, low
const EPSILON = "GHSA-x2x3-x4x5-x6x7"; // pkg-epsilon, high

const report = (name: string) => join(FIX, "audit", name);

type Entry = Record<string, unknown>;
function entry(pkg: string, advisory: string, expires = "2027-03-31"): Entry {
  return {
    package: pkg,
    advisory,
    reason: "Not reachable from our code; upstream fix pending.",
    owner: "maintainer-one",
    expires,
  };
}

function allowlist(text: string): string {
  const file = join(temp(), "audit-allowlist.yaml");
  writeFileSync(file, text);
  return file;
}
const allow = (...entries: Entry[]) =>
  allowlist(`${JSON.stringify({ allow: entries }, null, 2)}\n`);

function audit(reportFile: string, allowFile: string, today = "2027-01-15"): Run {
  return spl("audit", "--report", reportFile, "--allowlist", allowFile, "--today", today);
}

describe("S-043 AC1: the audit check fails on high and critical advisories unless allowed", () => {
  it("fails and names each high or critical advisory with its package", () => {
    const r = audit(report("report-a.json"), allow());
    expect(r.status).toBe(1);
    expect(r.all).toContain("pkg-alpha");
    expect(r.all).toContain(ALPHA);
    expect(r.all).toContain("pkg-beta");
    expect(r.all).toContain(BETA);
  });

  it("does not report a moderate or a low advisory", () => {
    const r = audit(report("report-a.json"), allow());
    expect(r.all).not.toContain(GAMMA);
    expect(r.all).not.toContain(DELTA);
    expect(r.all).not.toContain("pkg-gamma");
    expect(r.all).not.toContain("pkg-delta");
  });

  it("passes a report with only moderate and low advisories, and an empty report", () => {
    expect(audit(report("report-b.json"), allow()).status).toBe(0);
    expect(audit(report("report-c.json"), allow()).status).toBe(0);
  });

  it("fails on a second report with one high advisory among a moderate one of the same package", () => {
    const r = audit(report("report-d.json"), allow());
    expect(r.status).toBe(1);
    expect(r.all).toContain("pkg-epsilon");
    expect(r.all).toContain(EPSILON);
  });

  it("passes when every high and critical advisory has an entry", () => {
    const r = audit(
      report("report-a.json"),
      allow(entry("pkg-alpha", ALPHA), entry("pkg-beta", BETA)),
    );
    expect(r.status).toBe(0);
    expect(audit(report("report-d.json"), allow(entry("pkg-epsilon", EPSILON))).status).toBe(0);
  });

  it("an entry allows its own advisory only: one entry of two still fails, and names the other", () => {
    const onlyAlpha = audit(report("report-a.json"), allow(entry("pkg-alpha", ALPHA)));
    expect(onlyAlpha.status).toBe(1);
    expect(onlyAlpha.all).toContain(BETA);
    const onlyBeta = audit(report("report-a.json"), allow(entry("pkg-beta", BETA)));
    expect(onlyBeta.status).toBe(1);
    expect(onlyBeta.all).toContain(ALPHA);
  });

  it("an entry must name the advisory's own package: swapped pairs do not allow", () => {
    const r = audit(
      report("report-a.json"),
      allow(entry("pkg-alpha", BETA), entry("pkg-beta", ALPHA)),
    );
    expect(r.status).toBe(1);
  });

  it("an entry allows through its expiry date, and fails the day after, naming the advisory", () => {
    const list = allow(entry("pkg-epsilon", EPSILON, "2027-02-10"));
    expect(audit(report("report-d.json"), list, "2027-02-10").status).toBe(0);
    const late = audit(report("report-d.json"), list, "2027-02-11");
    expect(late.status).toBe(1);
    expect(late.all).toContain(EPSILON);
    expect(late.all.toLowerCase()).toContain("expire");
  });

  it("an expired entry fails even when the report has nothing for it", () => {
    const list = allow(entry("pkg-omega", "GHSA-m2m3-m4m5-m6m7", "2026-12-31"));
    expect(audit(report("report-c.json"), list, "2027-01-01").status).toBe(1);
    expect(audit(report("report-c.json"), list, "2026-12-31").status).toBe(0);
  });

  const malformed: [string, () => string][] = [
    ["an entry without a reason", () => allow({ ...entry("pkg-alpha", ALPHA), reason: undefined })],
    ["an entry without an owner", () => allow({ ...entry("pkg-alpha", ALPHA), owner: undefined })],
    ["an entry with an empty owner", () => allow({ ...entry("pkg-alpha", ALPHA), owner: "  " })],
    [
      "an entry without an expiry date",
      () => allow({ ...entry("pkg-alpha", ALPHA), expires: undefined }),
    ],
    ["an expiry date that does not exist", () => allow(entry("pkg-alpha", ALPHA, "2027-02-30"))],
    ["an expiry date in another format", () => allow(entry("pkg-alpha", ALPHA, "31/03/2027"))],
    ["an advisory that is not a GHSA id", () => allow(entry("pkg-alpha", "CVE-2026-0001"))],
    ["an unknown key", () => allow({ ...entry("pkg-alpha", ALPHA), approved: true })],
    ["the same entry twice", () => allow(entry("pkg-alpha", ALPHA), entry("pkg-alpha", ALPHA))],
    ["allow that is not a list", () => allowlist("allow: pkg-alpha\n")],
    ["an unknown top-level key", () => allowlist("allow: []\nignore: [pkg-alpha]\n")],
    ["YAML that does not parse", () => allowlist("allow: [\n  - {package: pkg-alpha\n")],
    ["an empty file", () => allowlist("")],
    ["a missing file", () => join(temp(), "absent.yaml")],
  ];
  for (const [label, make] of malformed) {
    it(`fails closed on ${label}`, () => {
      // report-c has no advisory at all, so only the allowlist can fail the check.
      const r = audit(report("report-c.json"), make());
      failedClosed(r);
    });
  }

  const badReports: [string, () => string][] = [
    ["a missing report", () => join(temp(), "absent.json")],
    [
      "an empty report",
      () => {
        const f = join(temp(), "empty.json");
        writeFileSync(f, "");
        return f;
      },
    ],
    [
      "a report that is not JSON",
      () => {
        const f = join(temp(), "text.json");
        writeFileSync(f, "npm ERR! network request failed\n");
        return f;
      },
    ],
    ["an npm error report", () => report("report-g.json")],
    ["a report in another format", () => report("report-h.json")],
    ["a high vulnerability whose advisory is missing", () => report("report-e.json")],
    ["a critical advisory with no GHSA id", () => report("report-f.json")],
  ];
  for (const [label, make] of badReports) {
    it(`fails closed on ${label}`, () => {
      const r = audit(make(), allow());
      failedClosed(r);
    });
  }

  it("the repository's own allowlist is valid", () => {
    expect(existsSync(join(ROOT, "docs/security/audit-allowlist.yaml"))).toBe(true);
    const r = spl(
      "audit",
      "--report",
      report("report-c.json"),
      "--allowlist",
      join(ROOT, "docs/security/audit-allowlist.yaml"),
    );
    expect(r.status).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// AC2: secrets in a diff
// ---------------------------------------------------------------------------------------------

/** Credential-shaped strings, assembled from pieces at run time; none is a real credential. */
const body = (chars: string, n: number) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
const SECRETS: Record<string, { kind: string; value: string }> = {
  privateKey: { kind: "private key", value: `${"-----BEGIN"} RSA ${"PRIVATE KEY"}-----` },
  opensshKey: { kind: "private key", value: `${"-----BEGIN"} OPENSSH ${"PRIVATE KEY"}-----` },
  githubClassic: { kind: "github", value: `${"gh"}p_${body("Zq7Rw2Lk", 36)}` },
  githubFine: { kind: "github", value: `${"github"}_pat_${body("Hy4Tn8Vb_", 82)}` },
  npm: { kind: "npm", value: `${"np"}m_${body("Pk3Ws9Dx", 36)}` },
  slack: {
    kind: "slack",
    value: `${"xo"}xb-${body("4815", 12)}-${body("1623", 12)}-${body("Qa1Zs2", 24)}`,
  },
  aws: { kind: "aws", value: `${"AK"}IA${body("Q7W3E9R2T5Y8U4I6", 16)}` },
  anthropic: { kind: "anthropic", value: `${"sk-"}ant-api03-${body("Mn5Bv7Cx_-", 90)}` },
  google: { kind: "google", value: `${"AI"}za${body("Sy3Df6Gh9-", 35)}` },
};
const S = (k: string) => (SECRETS[k] as { value: string }).value;

function diffFile(text: string): string {
  const file = join(temp(), "pr.diff");
  writeFileSync(file, text);
  return file;
}

function newFile(path: string, lines: string[]): string {
  return [
    `diff --git a/${path} b/${path}`,
    "new file mode 100644",
    "index 0000000..1234567",
    "--- /dev/null",
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((l) => `+${l}`),
    "",
  ].join("\n");
}

/** Two files: a GitHub token on line 11 and line 51 of src/one.ts, an AWS key on line 3 of the env file. */
function mixedDiff(): string {
  return [
    "diff --git a/src/one.ts b/src/one.ts",
    "index 1111111..2222222 100644",
    "--- a/src/one.ts",
    "+++ b/src/one.ts",
    "@@ -10,3 +10,4 @@ export function one() {",
    " const a = 1;",
    `-const old = "${S("npm")}";`,
    `+const b = "${S("githubClassic")}";`,
    `+const c = 3;`,
    " const d = 4;",
    "@@ -40,0 +50,2 @@",
    "+const e = 5;",
    `+const f = "${S("githubFine")}";`,
    "diff --git a/config/two.env b/config/two.env",
    "index 3333333..4444444 100644",
    "--- a/config/two.env",
    "+++ b/config/two.env",
    "@@ -1,2 +1,3 @@",
    " HOST=localhost",
    " PORT=8080",
    `+KEY_ID=${S("aws")}`,
    "",
  ].join("\n");
}

describe("S-043 AC2: the secret check names file, line and kind, never the value", () => {
  it("fails on a diff that adds credential-shaped strings and names each file and line", () => {
    const summary = join(temp(), "summary.md");
    const r = spl("secrets", "--diff", diffFile(mixedDiff()), "--summary", summary);
    expect(r.status).toBe(1);
    expect(r.all).toContain("src/one.ts:11");
    expect(r.all).toContain("src/one.ts:51");
    expect(r.all).toContain("config/two.env:3");
    expect(r.all.toLowerCase()).toContain("github");
    expect(r.all.toLowerCase()).toContain("aws");
    const text = readFileSync(summary, "utf8");
    expect(text).toContain("src/one.ts:11");
    expect(text).toContain("config/two.env:3");
  });

  it("never prints the matched text, or a piece of it, on stdout, stderr or in the summary", () => {
    const summary = join(temp(), "summary.md");
    const r = spl("secrets", "--diff", diffFile(mixedDiff()), "--summary", summary);
    const out = `${r.all}\n${readFileSync(summary, "utf8")}`;
    for (const k of ["githubClassic", "githubFine", "aws", "npm"]) {
      const v = S(k);
      expect(out).not.toContain(v);
      // the part after the issuer's prefix, in 12-character windows
      for (let i = 4; i + 12 <= v.length; i += 6) expect(out).not.toContain(v.slice(i, i + 12));
    }
  });

  it("does not report a removed line: the token on a removed line is not named", () => {
    const r = spl("secrets", "--diff", diffFile(mixedDiff()));
    expect(r.all.toLowerCase()).not.toContain("npm");
    expect(r.all).not.toContain("src/one.ts:10");
    expect(r.all).not.toContain("src/one.ts:12");
  });

  for (const [name, { kind }] of Object.entries(SECRETS)) {
    it(`finds a ${name} string and names its kind (${kind})`, () => {
      const r = spl(
        "secrets",
        "--diff",
        diffFile(newFile("notes/a b.txt", ["first", `x ${S(name)} y`])),
      );
      expect(r.status).toBe(1);
      expect(r.all).toContain("notes/a b.txt:2");
      expect(r.all.toLowerCase()).toContain(kind);
      expect(r.all).not.toContain(S(name).slice(8));
    });
  }

  it("passes a diff whose credential-shaped strings are only on removed and context lines", () => {
    const text = [
      "diff --git a/src/k.ts b/src/k.ts",
      "index 1111111..2222222 100644",
      "--- a/src/k.ts",
      "+++ b/src/k.ts",
      "@@ -1,3 +1,3 @@",
      ` const keep = "${S("google")}";`,
      `-const gone = "${S("slack")}";`,
      "+const gone = process.env.TOKEN;",
      " export {};",
      "",
    ].join("\n");
    expect(spl("secrets", "--diff", diffFile(text)).status).toBe(0);
  });

  it("passes a deleted file that held a credential-shaped string", () => {
    const text = [
      "diff --git a/old.pem b/old.pem",
      "deleted file mode 100644",
      "index 1234567..0000000",
      "--- a/old.pem",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      `-${S("privateKey")}`,
      "-AAAA",
      "",
    ].join("\n");
    expect(spl("secrets", "--diff", diffFile(text)).status).toBe(0);
  });

  it("passes near misses: prefixes too short to be a credential", () => {
    const text = newFile("src/near.ts", [
      `const a = "${"gh"}p_short";`,
      `const b = "${"AK"}IA1234";`,
      `const c = "${"np"}m_install";`,
      'const d = "-----BEGIN PUBLIC KEY-----";',
    ]);
    expect(spl("secrets", "--diff", diffFile(text)).status).toBe(0);
  });

  const bad: [string, string | null][] = [
    ["a missing diff", null],
    ["an empty diff", ""],
    ["text that is not a diff", "hello world\nthis is not a diff\n"],
    [
      "a binary patch",
      [
        "diff --git a/k.bin b/k.bin",
        "new file mode 100644",
        "index 0000000..1234567",
        "Binary files /dev/null and b/k.bin differ",
        "",
      ].join("\n"),
    ],
    [
      "a git binary patch",
      [
        "diff --git a/k.bin b/k.bin",
        "new file mode 100644",
        "index 0000000..1234567",
        "GIT binary patch",
        "literal 4",
        "LcmZQzWMT#Y01f~L",
        "",
        "",
      ].join("\n"),
    ],
  ];
  for (const [label, text] of bad) {
    it(`fails closed on ${label}`, () => {
      const file = text === null ? join(temp(), "absent.diff") : diffFile(text);
      const r = spl("secrets", "--diff", file);
      failedClosed(r);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// AC3: SARIF from static analysis
// ---------------------------------------------------------------------------------------------

describe("S-043 AC3: the SARIF check fails on a high or critical finding", () => {
  it("fails and names each rule at 7.0 or more with its file and line, in output and summary", () => {
    const summary = join(temp(), "summary.md");
    const r = spl("sarif", "--sarif", join(FIX, "sarif/one"), "--summary", summary);
    expect(r.status).toBe(1);
    expect(r.all).toContain("js/rule-one");
    expect(r.all).toContain("src/b.ts:3");
    expect(r.all).toContain("js/rule-two");
    expect(r.all).toContain("src/a.ts:12");
    const text = readFileSync(summary, "utf8");
    expect(text).toContain("js/rule-one");
    expect(text).toContain("js/rule-two");
  });

  it("does not report findings below 7.0 or without a security severity", () => {
    const r = spl("sarif", "--sarif", join(FIX, "sarif/one"));
    for (const s of ["js/rule-three", "js/rule-four", "src/c.ts", "src/d.ts"]) {
      expect(r.all).not.toContain(s);
    }
    expect(spl("sarif", "--sarif", join(FIX, "sarif/two")).status).toBe(0);
  });

  it("fails at exactly 7.0", () => {
    const r = spl("sarif", "--sarif", join(FIX, "sarif/three"));
    expect(r.status).toBe(1);
    expect(r.all).toContain("js/rule-six");
    expect(r.all).toContain("src/f.ts:21");
  });

  it("reads every SARIF file in the folder", () => {
    const r = spl("sarif", "--sarif", join(FIX, "sarif/four"));
    expect(r.status).toBe(1);
    expect(r.all).toContain("js/rule-seven");
    expect(r.all).toContain("lib/g.ts:33");
  });

  it("fails closed on a result whose rule cannot be found", () => {
    const r = spl("sarif", "--sarif", join(FIX, "sarif/five"));
    expect(r.status).toBe(1);
    expect(r.all).toContain("js/rule-eight");
  });

  const bad: [string, () => string][] = [
    ["a missing folder", () => join(temp(), "absent")],
    ["a folder with no SARIF file", () => temp()],
    [
      "a SARIF file that does not parse",
      () => {
        const d = temp();
        writeFileSync(join(d, "javascript.sarif"), "{ not json");
        return d;
      },
    ],
    [
      "a SARIF file with no runs",
      () => {
        const d = temp();
        writeFileSync(join(d, "javascript.sarif"), JSON.stringify({ version: "2.1.0" }));
        return d;
      },
    ],
  ];
  for (const [label, make] of bad) {
    it(`fails closed on ${label}`, () => {
      const r = spl("sarif", "--sarif", make());
      failedClosed(r);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// AC4: runtime dependencies
// ---------------------------------------------------------------------------------------------

/** The lines of `text` that name `name` as a whole word. */
function linesOf(text: string, name: string): string[] {
  const re = new RegExp(`(^|[^\\w-])${name.replace(/[-/]/g, "\\$&")}([^\\w-]|$)`);
  return text.split("\n").filter((l) => re.test(l));
}
/** Some line names `name` and matches `re`. */
const listed = (text: string, name: string, re: RegExp) =>
  linesOf(text, name).some((l) => re.test(l));
const unlisted = (text: string, name: string) => linesOf(text, name).length === 0;

describe("S-043 AC4: the dependency check lists runtime dependency changes", () => {
  it("lists added, removed and changed runtime packages with their versions", () => {
    const summary = join(temp(), "summary.md");
    const r = spl(
      "deps",
      "--base",
      join(FIX, "deps/base"),
      "--head",
      join(FIX, "deps/one"),
      "--summary",
      summary,
    );
    expect(r.status).toBe(0);
    expect(listed(r.stdout, "alpha", /1\.0\.0.*1\.2\.0/)).toBe(true);
    expect(listed(r.stdout, "fresh", /3\.1\.4/)).toBe(true);
    expect(listed(r.stdout, "inner", /0\.5\.0/)).toBe(true);
    expect(listed(r.stdout, "gone", /0\.1\.0/)).toBe(true);
    const text = readFileSync(summary, "utf8");
    for (const name of ["alpha", "fresh", "inner", "gone"])
      expect(unlisted(text, name)).toBe(false);
    expect(listed(text, "fresh", /3\.1\.4/)).toBe(true);
  });

  it("lists the changes to package.json's dependencies with their ranges", () => {
    const r = spl("deps", "--base", join(FIX, "deps/base"), "--head", join(FIX, "deps/one"));
    expect(r.stdout).toContain("^1.2.0");
    expect(r.stdout).toContain("^3.1.0");
  });

  it("does not list unchanged runtime packages or dev-only changes", () => {
    const r = spl("deps", "--base", join(FIX, "deps/base"), "--head", join(FIX, "deps/one"));
    for (const name of ["beta", "tool-x", "tool-y", "tool-z", "fixture-app"]) {
      expect(unlisted(r.stdout, name)).toBe(true);
    }
  });

  it("lists nothing for a pull request that only changes dev dependencies", () => {
    const summary = join(temp(), "summary.md");
    const r = spl(
      "deps",
      "--base",
      join(FIX, "deps/base"),
      "--head",
      join(FIX, "deps/two"),
      "--summary",
      summary,
    );
    expect(r.status).toBe(0);
    for (const name of ["alpha", "beta", "gone", "tool-x", "tool-y", "tool-z"]) {
      expect(unlisted(r.stdout, name)).toBe(true);
      expect(unlisted(readFileSync(summary, "utf8"), name)).toBe(true);
    }
  });

  it("lists a dev package that becomes a runtime one", () => {
    const r = spl("deps", "--base", join(FIX, "deps/base"), "--head", join(FIX, "deps/three"));
    expect(r.status).toBe(0);
    expect(listed(r.stdout, "tool-y", /1\.0\.0/)).toBe(true);
    expect(unlisted(r.stdout, "tool-x")).toBe(true);
    expect(unlisted(r.stdout, "alpha")).toBe(true);
  });

  function headWith(change: (dir: string) => void): string {
    const dir = temp();
    for (const f of ["package.json", "package-lock.json"]) {
      writeFileSync(join(dir, f), readFileSync(join(FIX, "deps/one", f)));
    }
    change(dir);
    return dir;
  }
  const bad: [string, () => string][] = [
    ["a missing lockfile", () => headWith((d) => rmSync(join(d, "package-lock.json")))],
    ["a missing package.json", () => headWith((d) => rmSync(join(d, "package.json")))],
    [
      "a lockfile that does not parse",
      () => headWith((d) => writeFileSync(join(d, "package-lock.json"), "{")),
    ],
    [
      "a lockfile without packages",
      () =>
        headWith((d) =>
          writeFileSync(
            join(d, "package-lock.json"),
            JSON.stringify({ lockfileVersion: 1, dependencies: {} }),
          ),
        ),
    ],
    ["a missing folder", () => join(temp(), "absent")],
  ];
  for (const [label, make] of bad) {
    it(`fails closed on ${label}`, () => {
      const r = spl("deps", "--base", join(FIX, "deps/base"), "--head", make());
      failedClosed(r);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// AC3 and AC5: the workflow, parsed
// ---------------------------------------------------------------------------------------------

type Step = {
  id?: string;
  name?: string;
  uses?: string;
  run?: string;
  if?: unknown;
  shell?: string;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
  "working-directory"?: string;
  "continue-on-error"?: unknown;
};
type Job = {
  name?: string;
  if?: unknown;
  uses?: string;
  permissions?: unknown;
  env?: Record<string, unknown>;
  steps?: Step[];
  "continue-on-error"?: unknown;
};

const WORKFLOWS = join(ROOT, ".github/workflows");
const workflowFiles = () =>
  readdirSync(WORKFLOWS)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => join(WORKFLOWS, f));

function ci(): { on: Record<string, unknown>; permissions?: unknown; jobs: Record<string, Job> } {
  return parse(readFileSync(join(WORKFLOWS, "ci.yml"), "utf8"));
}

/** The one job in any workflow that runs CodeQL's analyze step: this story's job. */
function securityJob(): { job: Job; file: string } {
  const found: { job: Job; file: string }[] = [];
  for (const file of workflowFiles()) {
    const wf = parse(readFileSync(file, "utf8"));
    for (const job of Object.values((wf.jobs ?? {}) as Record<string, Job>)) {
      if ((job.steps ?? []).some((s) => s.uses?.startsWith("github/codeql-action/analyze@"))) {
        found.push({ job, file });
      }
    }
  }
  expect(found.length).toBe(1);
  return found[0] as { job: Job; file: string };
}
const steps = () => securityJob().job.steps ?? [];
const runSteps = () => steps().filter((s) => typeof s.run === "string");
const stepRunning = (re: RegExp) => {
  const found = runSteps().filter((s) => re.test(s.run ?? ""));
  expect(found.length, `one step runs ${re}`).toBe(1);
  return found[0] as Step;
};
const buildStep = () => stepRunning(/SPL_CLI=/);

const PR_ONLY = "github.event_name == 'pull_request'";
const norm = (v: unknown) =>
  String(v)
    .replace(/^\s*\$\{\{\s*|\s*\}\}\s*$/g, "")
    .replace(/"/g, "'")
    .trim();

describe("S-043 AC3: CodeQL runs on every pull request without uploading", () => {
  it("runs on pull_request events, in ci.yml or another workflow, never pull_request_target", () => {
    const { job, file } = securityJob();
    const wf = parse(readFileSync(file, "utf8"));
    const on = typeof wf.on === "string" ? { [wf.on]: null } : (wf.on as Record<string, unknown>);
    expect(Object.keys(on)).toContain("pull_request");
    expect(Object.keys(on)).not.toContain("pull_request_target");
    if (Object.keys(on).some((e) => e !== "pull_request")) expect(norm(job.if)).toBe(PR_ONLY);
    else if (job.if !== undefined) expect(norm(job.if)).toBe(PR_ONLY);
  });

  it("initialises CodeQL for JavaScript and TypeScript, then analyses without uploading", () => {
    const all = steps();
    const init = all.findIndex((s) => s.uses?.startsWith("github/codeql-action/init@"));
    const analyze = all.findIndex((s) => s.uses?.startsWith("github/codeql-action/analyze@"));
    expect(init).toBeGreaterThanOrEqual(0);
    expect(analyze).toBeGreaterThan(init);
    const languages = String(all[init]?.with?.languages ?? "")
      .split(",")
      .map((l) => l.trim());
    expect(languages).toContain("javascript-typescript");
    expect(String(all[analyze]?.with?.upload)).toBe("never");
    expect(String(all[analyze]?.with?.output ?? "").trim()).not.toBe("");
  });

  it("judges the SARIF that analyze writes with spl security sarif, after analyze", () => {
    const all = steps();
    const analyze = all.findIndex((s) => s.uses?.startsWith("github/codeql-action/analyze@"));
    const output = String(all[analyze]?.with?.output).trim();
    const sarif = stepRunning(/\bsecurity\s+sarif\b/);
    expect(all.findIndex((s) => s.run === sarif.run)).toBeGreaterThan(analyze);
    expect(sarif.run).toMatch(/--sarif\b/);
    expect(JSON.stringify([sarif.run, sarif.env ?? {}])).toContain(output);
  });
});

describe("S-043 AC5: pins, permissions and no code of the head", () => {
  it("pins every remote action in every workflow and in action.yml by full SHA, with its version", () => {
    const files = [...workflowFiles(), join(ROOT, "action/action.yml")];
    let count = 0;
    for (const file of files) {
      const lines = readFileSync(file, "utf8").split("\n");
      for (const line of lines) {
        const m = /^\s*(?:-\s*)?uses:\s*(\S+)(.*)$/.exec(line);
        if (!m) continue;
        const target = (m[1] as string).replace(/^["']|["']$/g, "");
        if (target.startsWith("./")) continue;
        count++;
        expect(target, `${file}: ${line.trim()}`).toMatch(
          /^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/,
        );
        expect(m[2], `${file}: ${line.trim()}`).toMatch(/#\s*v\d+(\.\d+)*/);
      }
    }
    expect(count).toBeGreaterThanOrEqual(12);
  });

  it("pins the check job's checkout and setup-node by SHA too", () => {
    const check = ci().jobs.check as Job;
    const uses = (check.steps ?? []).map((s) => s.uses).filter((u): u is string => !!u);
    expect(uses.some((u) => /^actions\/checkout@[0-9a-f]{40}$/.test(u))).toBe(true);
    expect(uses.some((u) => /^actions\/setup-node@[0-9a-f]{40}$/.test(u))).toBe(true);
  });

  it("has read-only permissions, no secrets and no token, and never asks for security-events", () => {
    const { job, file } = securityJob();
    const text = readFileSync(file, "utf8");
    const wf = parse(text);
    expect(wf.permissions).toEqual({ contents: "read" });
    if (job.permissions !== undefined) expect(job.permissions).toEqual({ contents: "read" });
    expect(text).not.toMatch(/secrets\./);
    expect(text).not.toMatch(/github\.token|GITHUB_TOKEN/i);
    expect(text).not.toMatch(/security-events|write-all|:\s*write\b/);
    expect(job["continue-on-error"] ?? false).toBe(false);
    for (const s of steps()) {
      expect(s["continue-on-error"] ?? false).toBe(false);
      expect(s.with?.token).toBeUndefined();
    }
  });

  it("checks out the head with full history and the base, both without persisted credentials", () => {
    const checkouts = steps().filter((s) => s.uses?.startsWith("actions/checkout@"));
    const head = checkouts.filter((s) =>
      /github\.event\.pull_request\.head\.sha/.test(String(s.with?.ref)),
    );
    const base = checkouts.filter((s) =>
      /github\.event\.pull_request\.base\.sha/.test(String(s.with?.ref)),
    );
    expect(head.length).toBe(1);
    expect(base.length).toBe(1);
    expect(head[0]?.with?.["fetch-depth"]).toBe(0);
    for (const c of checkouts) expect(c.with?.["persist-credentials"]).toBe(false);
  });

  it("keeps event text out of its shell commands", () => {
    for (const s of runSteps()) {
      expect(s.run).not.toMatch(/\$\{\{\s*github\.event/);
      expect(s.run).not.toMatch(/\$\{\{\s*github\.head_ref/);
    }
  });

  it("runs no install, build, script or test outside the build step, and spl only as $SPL_CLI", () => {
    const build = buildStep();
    for (const s of runSteps()) {
      expect(s["working-directory"] ?? "").not.toMatch(/head/);
      if (s.run === build.run) continue;
      expect(s.run).not.toMatch(
        /\b(npm\s+(ci|install|i|run|exec|test|rebuild|start)|npx|yarn|pnpm|tsc|vitest)\b/,
      );
      for (const m of (s.run ?? "").matchAll(/(^|[\s;|&(])node\s+(\S+)/g)) {
        expect(m[2]).toBe('"$SPL_CLI"');
      }
    }
  });

  it("runs each check even when an earlier check failed, and every check fails the job", () => {
    for (const re of [
      /\bsecurity\s+audit\b/,
      /\bsecurity\s+secrets\b/,
      /\bsecurity\s+deps\b/,
      /\bsecurity\s+sarif\b/,
    ]) {
      const s = stepRunning(re);
      expect(String(s.if ?? "")).toMatch(/!\s*cancelled\(\)|always\(\)/);
      expect(s.run).not.toMatch(/\|\|\s*(true|:)\s*$|set\s+\+e/m);
    }
  });

  it("audits copies of the head's package files read with git show, and the head's allowlist", () => {
    const s = stepRunning(/\bsecurity\s+audit\b/);
    expect(s.run).toMatch(/npm\s+audit\b[^\n]*--json/);
    expect(s.run).toMatch(/npm\s+audit\b[^\n]*--package-lock-only/);
    expect(s.run).toMatch(/git\b[^\n]*\bshow\b[^\n]*package-lock\.json/);
    expect(s.run).toMatch(/git\b[^\n]*\bshow\b[^\n]*package\.json/);
    expect(s.run).toContain("docs/security/audit-allowlist.yaml");
    expect(s.run).not.toMatch(/(^|\s)cd\s+["']?head\b/m);
  });

  it("makes the diff with git's text conversion and external diff off, from isolated config", () => {
    const { job } = securityJob();
    const s = stepRunning(/\bsecurity\s+secrets\b/);
    expect(s.run).toMatch(/--summary\b/);
    const diff = runSteps().filter((x) => /\bgit\b[^\n]*\bdiff\b/.test(x.run ?? ""));
    expect(diff.length).toBeGreaterThan(0);
    for (const d of diff) {
      for (const flag of ["--text", "--no-textconv", "--no-ext-diff"])
        expect(d.run).toContain(flag);
    }
    for (const x of runSteps().filter((r) => /(^|[\s;|&(])git\s/m.test(r.run ?? ""))) {
      const env = { ...(job.env ?? {}), ...(x.env ?? {}) };
      expect(String(env.GIT_CONFIG_NOSYSTEM)).toBe("1");
      expect(String(env.GIT_CONFIG_GLOBAL)).toBe("/dev/null");
    }
  });

  it("writes the dependency list to the job summary", () => {
    const s = stepRunning(/\bsecurity\s+deps\b/);
    expect(s.run).toContain("GITHUB_STEP_SUMMARY");
    expect(s.run).toMatch(/--summary\b/);
  });
});

// ---------------------------------------------------------------------------------------------
// AC5: the build step, run like the runner would
// ---------------------------------------------------------------------------------------------

function shellCommand(shell: string | undefined, script: string): string[] {
  if (shell === undefined) return ["bash", "-e", script];
  if (shell === "bash") return ["bash", "--noprofile", "--norc", "-eo", "pipefail", script];
  if (shell === "sh") return ["sh", "-e", script];
  throw new Error(`shell ${shell} is not one this test runs`);
}

type BuildRun = {
  status: number | null;
  out: string;
  cli: string | null;
  npm: string[];
  temp: string;
};

/** Runs the build step in a workspace with `base/` and `head/` folders made by `setup`. */
function runBuild(setup: (ws: string) => void): BuildRun {
  const root = temp();
  const ws = join(root, "workspace");
  const runnerTemp = join(root, "runner-temp");
  const stubs = join(root, "stubs");
  for (const d of [ws, runnerTemp, stubs]) mkdirSync(d);
  const log = join(root, "npm.log");
  writeFileSync(log, "");
  // npm: logs its folder and arguments; `run build` writes dist/cli.js.
  writeFileSync(
    join(stubs, "npm"),
    `#!/bin/sh\necho "$(pwd -P)|$*" >> "${log}"\nif [ "$1" = run ] && [ "$2" = build ]; then mkdir -p dist && echo 'console.log("built")' > dist/cli.js; fi\nexit 0\n`,
  );
  chmodSync(join(stubs, "npm"), 0o755);
  setup(ws);
  const step = buildStep();
  const script = join(root, "step.sh");
  writeFileSync(script, step.run ?? "");
  const envFile = join(root, "github_env");
  writeFileSync(envFile, "");
  const [cmd, ...args] = shellCommand(step.shell, script);
  const env: Record<string, string> = {
    PATH: `${stubs}:${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: root,
    RUNNER_TEMP: runnerTemp,
    GITHUB_WORKSPACE: ws,
    GITHUB_ENV: envFile,
    GITHUB_STEP_SUMMARY: join(root, "summary.md"),
  };
  for (const [k, v] of Object.entries(step.env ?? {})) env[k] = String(v);
  const r = spawnSync(cmd as string, args, { cwd: ws, encoding: "utf8", env, timeout: 30_000 });
  const line = readFileSync(envFile, "utf8")
    .split("\n")
    .find((l) => l.startsWith("SPL_CLI="));
  return {
    status: r.status,
    out: `${r.stdout}\n${r.stderr}`,
    cli: line ? line.slice("SPL_CLI=".length) : null,
    npm: readFileSync(log, "utf8").split("\n").filter(Boolean),
    temp: realpathSync(runnerTemp),
  };
}

function tree(dir: string, marker: string, withSecurity: boolean) {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "spl", scripts: { build: "tsc" } }),
  );
  writeFileSync(join(dir, "package-lock.json"), "{}");
  writeFileSync(join(dir, "marker.txt"), marker);
  if (withSecurity) {
    mkdirSync(join(dir, "src/security"));
    writeFileSync(join(dir, "src/security/audit.ts"), "export {};\n");
  }
}

const markerOf = (cli: string) => readFileSync(join(dirname(dirname(cli)), "marker.txt"), "utf8");
const inside = (path: string, dir: string) => path === dir || path.startsWith(dir + sep);

describe("S-043 AC5: the job builds spl from the base, outside the workspace", () => {
  it("builds the base's spl in $RUNNER_TEMP with scripts off, and exports it as SPL_CLI", () => {
    const r = runBuild((ws) => {
      tree(join(ws, "base"), "base-tree", true);
      tree(join(ws, "head"), "head-tree", true);
    });
    expect(r.status, r.out).toBe(0);
    expect(r.cli).not.toBeNull();
    const cli = realpathSync(r.cli as string);
    expect(inside(cli, r.temp)).toBe(true);
    expect(markerOf(cli)).toBe("base-tree");
    expect(r.npm.length).toBeGreaterThan(0);
    for (const call of r.npm) {
      const [cwd] = call.split("|");
      expect(inside(cwd as string, r.temp), call).toBe(true);
    }
    const ci = r.npm.find((c) => /\|ci\b/.test(c));
    expect(ci).toMatch(/--ignore-scripts/);
    expect(r.out).not.toMatch(/::warning/);
  });

  it("on a base without src/security, builds a copy of the head's, with a warning", () => {
    const r = runBuild((ws) => {
      tree(join(ws, "base"), "base-tree", false);
      tree(join(ws, "head"), "head-tree", true);
    });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/::warning/);
    const cli = realpathSync(r.cli as string);
    expect(inside(cli, r.temp)).toBe(true);
    expect(markerOf(cli)).toBe("head-tree");
    for (const call of r.npm) expect(inside(call.split("|")[0] as string, r.temp), call).toBe(true);
  });

  it("fails when the base folder is a link or is missing, and exports nothing", () => {
    const linked = runBuild((ws) => {
      tree(join(ws, "head"), "head-tree", true);
      symlinkSync(join(ws, "head"), join(ws, "base"));
    });
    expect(linked.status).not.toBe(0);
    expect(linked.cli).toBeNull();
    const missing = runBuild((ws) => tree(join(ws, "head"), "head-tree", true));
    expect(missing.status).not.toBe(0);
    expect(missing.cli).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// AC6: the secure-coding page and the agents
// ---------------------------------------------------------------------------------------------

describe("S-043 AC6: the secure-coding rules, and the agents that point at them", () => {
  const PAGE = join(ROOT, "docs/security/secure-coding.md");
  const sections = () =>
    readFileSync(PAGE, "utf8")
      .split(/\n(?=##\s)/)
      .slice(1);

  const RULES: [string, RegExp[]][] = [
    ["fail closed", [/fail(s)? closed/i]],
    ["no shell strings built from input", [/shell/i, /input/i]],
    ["isolated git configuration", [/git/i, /config/i, /isolat/i]],
    ["refuse symlinks and hard links", [/symlink|symbolic link/i, /hard link/i]],
    ["least privilege, actions pinned by SHA", [/least privilege/i, /SHA/]],
    ["no secrets in logs, fixtures or transcripts", [/secret/i, /log/i, /fixture/i, /transcript/i]],
  ];
  for (const [rule, patterns] of RULES) {
    it(`states the rule "${rule}" in its own section, with a pull request that showed it`, () => {
      const found = sections().filter((s) => patterns.every((p) => p.test(s)));
      expect(found.length, rule).toBeGreaterThan(0);
      expect(
        found.some((s) => /#\d+/.test(s)),
        rule,
      ).toBe(true);
    });
  }

  it("has a section per rule", () => {
    expect(sections().length).toBeGreaterThanOrEqual(6);
  });

  for (const agent of ["implementer", "reviewer"]) {
    it(`the ${agent} agent points at the page`, () => {
      const text = readFileSync(join(ROOT, "plugin/agents", `${agent}.md`), "utf8");
      const bodyText = text.replace(/^---\n[\s\S]*?\n---\n/, "");
      expect(bodyText).toContain("docs/security/secure-coding.md");
    });
  }
});
