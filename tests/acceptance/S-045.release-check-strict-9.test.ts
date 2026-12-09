// Strict acceptance tests for S-045 (ADR 0008), round 9, written by the security reviewer of #156.
// They assert only what AC3 and the README already require. A keycap (`0` to `9` or `#`, then
// U+20E3) before a letter reads as a space, so a private id right after any keycap is a mention,
// and a keycap before a word is no mention. They kill mutants of the round 8 line in `fold` that
// drop a digit from the keycap's base (the files before this one try 0, 1, 2, 6 and 9 only),
// mutants that add `~` or a backtick to the base, which rescan a run of marks at every mark, and
// mutants that read any U+20E3 that starts a run of marks as a space, which lets
// `### Re` + U+20E3 + `production` through outside a public section (only the unit file caught it).
// The last block fails on 5ec2829 by design (ADR 0008 rule 5): `fold` runs NFKD on a run of
// combining marks of falling combining classes, which is sorted in quadratic time, so a body of
// such marks takes minutes. It passes once `fold` puts a combining grapheme joiner (U+034F, a
// mark of class 0 that `fold` drops later) after each mark before NFKD.
// Everything is offline: no network, no git, no GitHub API, no model call.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/** Builds characters from code points, so that this file holds no invisible character. */
const u = (...points: number[]) => String.fromCodePoint(...points);

const ROOT = resolve(".");
const CLI = resolve("dist/cli.js");
const WORKFLOW = join(ROOT, ".sprint", "workflow.yaml");
const MAX_BYTES = 1024 * 1024;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const FRONT = [
  "---",
  "version: 0.2.0",
  "sign_off: { by: Maintainer One, on: 2027-01-20, in: https://example.org/thread/msg-4711 }",
  "findings:",
  "  - { id: P-001, title: T, severity: low, status: fixed, surface: cli, fixed_in: https://github.com/o/r/pull/3 }",
  "  - id: P-006",
  "    severity: medium",
  "    status: open",
  "    exploitable: true",
  "---",
  "",
].join("\n");

type Run = { status: number | null; all: string; ms: number };

function release(report: string, timeout = 30_000): Run {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict9-")));
  dirs.push(root);
  mkdirSync(join(root, ".sprint"));
  copyFileSync(WORKFLOW, join(root, ".sprint", "workflow.yaml"));
  const folder = join(root, "docs", "security", "pentests");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "0.2.0.md"), report);
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [CLI, "check", "release", "0.2.0", "--dir", root], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    timeout,
  });
  return { status: r.status, all: `${r.stdout}\n${r.stderr}`, ms: Date.now() - t0 };
}

const STACK = /\n\s+at .+:\d+:\d+\)?\n/;

/** A keycap emoji: the sign, U+FE0F, U+20E3. */
const kc = (sign: string) => `${sign}${u(0xfe0f, 0x20e3)}`;
const SIGNS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "#"];

describe("S-045 strict 9, AC3: a private id after any keycap is a mention", () => {
  for (const sign of SIGNS) {
    it(`fails when the private id follows the keycap ${sign}`, () => {
      const r = release(`${FRONT}See ${kc(sign)}P-006 here.\n`);
      expect(r.status, r.all).toBe(1);
      expect(r.all).toMatch(/must stay private/);
      expect(r.all).not.toMatch(STACK);
    });
  }

  it("passes every keycap before a word (control)", () => {
    const body = SIGNS.map((sign) => `${kc(sign)}Install ${kc(sign)} then 1${kc(sign)}0`);
    const r = release(`${FRONT}${body.join("\n\n")}\n`);
    expect(r.status, r.all).toBe(0);
  });

  it("fails on a reproduction heading with a keycap mark inside the word, outside a public section", () => {
    const r = release(`${FRONT}### Re${u(0x20e3)}production\n\nSteps.\n`);
    expect(r.status, r.all).toBe(1);
    expect(r.all).toMatch(/reproduction outside the section of a public finding/);
    expect(r.all).not.toMatch(STACK);
  });
});

/** A report whose body is `unit` repeated to fill 1 MB, then `tail`. */
function fill(unit: string, tail: string, head = ""): string {
  const room = MAX_BYTES - Buffer.byteLength(FRONT + head + tail) - 16;
  return `${FRONT}${head}${unit.repeat(Math.floor(room / Buffer.byteLength(unit)))}${tail}`;
}

/** A report whose body is `a`, then `hi` repeated, then `lo` as often, filling 1 MB. */
function halves(hi: string, lo: string): string {
  const room = MAX_BYTES - Buffer.byteLength(FRONT) - 16;
  const k = Math.floor(room / (Buffer.byteLength(hi) + Buffer.byteLength(lo)));
  return `${FRONT}a${hi.repeat(k)}${lo.repeat(k)}\n`;
}

function quick(text: string): void {
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_BYTES);
  const r = release(text, 20_000);
  expect(r.status, `${r.ms} ms ${r.all}`).toBe(0);
  expect(r.ms).toBeLessThan(10_000);
}

describe("S-045 strict 9, AC3: keycap marks after markup are judged quickly", () => {
  it.each([
    ["keycap marks each after a tilde", `~${u(0x20e3)}`],
    ["keycap marks each after a backtick", `\`${u(0x20e3)}`],
    ["keycap marks each after a tilde and an acute accent", `~${u(0x20e3, 0x301)}`],
  ])(
    "judges 1 MB of %s on one line in under 10 s",
    (_name, unit) => quick(fill(unit, "1\n")),
    60_000,
  );
});

describe("S-045 strict 9, AC3: a run of combining marks is judged quickly (fails on 5ec2829)", () => {
  it.each([
    ["acute accents, then as many graves below", u(0x301), u(0x316)],
    [
      "acute accents, then as many graves below, each after a backslash",
      `\\${u(0x301)}`,
      `\\${u(0x316)}`,
    ],
  ])("judges 1 MB of %s in under 10 s", (_name, hi, lo) => quick(halves(hi, lo)), 60_000);

  it("judges 1 MB of half-width voiced sound marks, each before an acute accent, in under 10 s", () => {
    quick(fill(u(0xff9e, 0x301), "\n", "a"));
  }, 60_000);
});
