// Stricter acceptance tests for S-017, round 2 of the clean-context review of PR #75 (ADR 0008).
// They assert only what AC3 already says: a failed Definition of Ready in `spl move` changes no
// file, also when the transition runs the `dor` gate next to another gate that fails; and a gate
// other than the DoR that fails is still recorded when the DoR holds. The locked tests and the
// first strict file only run `dor` alone, so the round 1 code (which recorded the other gate when
// both failed) passed them.
// Every test copies the locked fixture project of S-017 to a temp dir (read-only use; no new
// fixture folder), edits the copy's workflow.yaml, and runs the built CLI.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const CLI = join(ROOT, "dist", "cli.js");
const PROJECT = join(ROOT, "tests", "fixtures", "locked", "S-017", "project");
const SCHEMA_FILE = join(ROOT, "src", "ledger", "ledger.schema.json");
const TIMEOUT = 60_000;

type Json = Record<string, unknown>;
type AjvClass = new (options: object) => { compile(schema: object): (value: unknown) => boolean };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function validator(): (line: unknown) => boolean {
  // ajv/dist/2020.js is CommonJS: its class is the default export or its `default` property.
  const mod = Ajv2020 as unknown as AjvClass & { default?: AjvClass };
  const Ajv = mod.default ?? mod;
  const ajv = new Ajv({ allErrors: true, allowUnionTypes: true, logger: false });
  const validate = ajv.compile(JSON.parse(readFileSync(SCHEMA_FILE, "utf8")) as Json);
  return (line: unknown) => validate(line) === true;
}

/** A temp copy of the locked fixture project whose `backlog -> refined` runs `gates`. */
function project(gates: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s017-strict2-")));
  dirs.push(dir);
  cpSync(PROJECT, dir, { recursive: true });
  const file = join(dir, ".sprint", "workflow.yaml");
  const text = readFileSync(file, "utf8");
  const next = text.replace(
    "{ from: backlog, to: refined, gates: [dor] }",
    `{ from: backlog, to: refined, gates: [${gates}] }`,
  );
  expect(next).not.toBe(text);
  writeFileSync(file, next);
  writeFileSync(join(dir, "trip-amber"), "");
  return dir;
}

function spl(dir: string, args: string[]): { code: number | null; stdout: string } {
  const r = spawnSync(process.execPath, [CLI, ...args, "--dir", dir], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
    timeout: TIMEOUT,
  });
  return { code: r.status, stdout: r.stdout };
}

/** Every file under `.sprint/` with its text. */
function sprintFiles(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (folder: string, prefix: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path, `${prefix}${entry.name}/`);
      else out[`${prefix}${entry.name}`] = readFileSync(path, "utf8");
    }
  };
  walk(join(dir, ".sprint"), "");
  return out;
}

const ledgerFile = (dir: string) => join(dir, ".sprint", "ledger.jsonl");

describe("S-017 strict-2 AC3: the DoR of spl move stays read-only next to other gates", () => {
  for (const gates of ["dor, amber", "amber, dor"]) {
    it(
      `a move whose dor fails with amber changes no file in .sprint/ (gates: ${gates})`,
      () => {
        for (const story of ["S-103", "S-104"]) {
          const dir = project(gates);
          const before = sprintFiles(dir);
          const r = spl(dir, ["move", story, "refined"]);
          expect(r.code, story).toBe(1);
          // Both gates ran and failed: the move did not stop before the other gate.
          expect(r.stdout, story).toMatch(/✗ dor/);
          expect(r.stdout, story).toMatch(/✗ amber/);
          expect(sprintFiles(dir), story).toEqual(before);
          expect(existsSync(ledgerFile(dir)), story).toBe(false);
        }
      },
      TIMEOUT,
    );

    it(
      `when the DoR holds, the other failed gate is recorded (gates: ${gates})`,
      () => {
        const valid = validator();
        for (const story of ["S-101", "S-102"]) {
          const dir = project(gates);
          const before = Date.now();
          const r = spl(dir, ["move", story, "refined"]);
          const after = Date.now();
          expect(r.code, story).toBe(1);
          expect(r.stdout, story).toMatch(/✓ dor/);
          const text = readFileSync(ledgerFile(dir), "utf8");
          expect(text.endsWith("\n")).toBe(true);
          const lines = text
            .slice(0, -1)
            .split("\n")
            .map((l) => JSON.parse(l) as Json);
          expect(lines, story).toHaveLength(1);
          const line = lines[0] as Json;
          expect(valid(line), JSON.stringify(line)).toBe(true);
          expect(line).toMatchObject({
            kind: "gate",
            gate: "amber",
            story,
            command: "spl move",
            from: "backlog",
            to: "refined",
            ok: false,
            manual: false,
          });
          const ms = Date.parse(line.at as string);
          expect(ms).toBeGreaterThanOrEqual(before - 1000);
          expect(ms).toBeLessThanOrEqual(after + 1000);
        }
      },
      TIMEOUT,
    );
  }
});
