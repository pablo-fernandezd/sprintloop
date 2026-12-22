// Stricter acceptance test for S-072 AC1 (ADR 0008), written by a reviewer.
//
// The story's folder, or `.sprint` above it, leads to another folder for every file call after
// the story was last read, except while a call that looks for links runs.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const FIXTURE = "tests/fixtures/locked/S-072/board";
const CLI = resolve("dist/cli.js");

const HOOK = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const { LEVEL: level, OTHER: other, NOTED: noted } = process.env;
const real = { ...fs };
const chdir = process.chdir.bind(process);
let armed = false;
let linked = false;
const lead = (on) => {
  if (!armed || on === linked) return;
  if (on) {
    real.renameSync(level, level + "-was");
    real.symlinkSync(other, level);
  } else {
    real.unlinkSync(level);
    real.renameSync(level + "-was", level);
  }
  linked = on;
};
const wrap = (name, on) => {
  const call = (...args) => {
    lead(on);
    return real[name](...args);
  };
  fs[name] = Object.assign(call, real[name]);
};
for (const name of ["openSync", "statSync", "renameSync", "rmSync", "unlinkSync"]) wrap(name, true);
for (const name of ["lstatSync", "realpathSync"]) wrap(name, false);
fs.readFileSync = (path, ...rest) => {
  lead(false);
  const text = real.readFileSync(path, ...rest);
  if (String(path).endsWith("S-002.md") && real.existsSync(noted)) armed = true;
  return text;
};
process.chdir = (path) => {
  lead(true);
  chdir(path);
};
syncBuiltinESMExports();
process.on("exit", () => lead(false));
`;

const contents = (folder: string) => ({
  files: readdirSync(folder).map((n) => [n, readFileSync(join(folder, n), "utf8")]),
  changed: statSync(folder, { bigint: true }).mtimeNs,
});

it.each([
  { level: ".sprint/stories", inside: "" },
  { level: ".sprint", inside: "stories" },
])(
  "S-072 AC1: writes nothing elsewhere when $level is a link only between the checks",
  ({ level, inside }) => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-s072-strict-")));
    try {
      const project = join(base, "project");
      cpSync(FIXTURE, project, { recursive: true });
      const other = join(base, "other");
      const target = join(other, inside);
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, "S-002.md"), "another project's story\n");
      const before = contents(target);
      const file = join(project, ".sprint/stories/S-002.md");
      const original = readFileSync(file, "utf8");
      const hook = `data:text/javascript,${encodeURIComponent(HOOK)}`;
      const argv = ["--import", hook, CLI, "move", "S-002", "verified", "--dir", project];
      const r = spawnSync(process.execPath, argv, {
        encoding: "utf8",
        env: {
          ...process.env,
          LEVEL: join(project, level),
          OTHER: other,
          NOTED: join(project, "noted.txt"),
        },
      });
      const out = r.stdout + r.stderr;
      expect(contents(target), out).toEqual(before);
      expect(r.status, out).toBe(1);
      expect(out).toContain(join(project, ".sprint/stories"));
      expect(readFileSync(file, "utf8")).toBe(original);
      expect(readdirSync(join(project, ".sprint/stories")).length).toBe(4);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  },
);
