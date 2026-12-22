// Stricter acceptance test for S-072 AC1 (ADR 0008), written by a reviewer.
//
// `--dir` goes through a link and back up with `..`, and the folder above the link's target holds
// a project with a story of the same name. Only the story that `spl move` checked may change.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const FIXTURE = "tests/fixtures/locked/S-072/board";
const CLI = resolve("dist/cli.js");

const contents = (folder: string) => ({
  files: readdirSync(folder).map((n) => [n, readFileSync(join(folder, n), "utf8")]),
  changed: statSync(folder, { bigint: true }).mtimeNs,
});

it.each([
  { form: "relative", dir: () => "link/.." },
  { form: "absolute", dir: (project: string) => `${project}/link/..` },
])("S-072 AC1: writes only the story it checked when a $form --dir is a link and ..", ({ dir }) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-s072-strict-")));
  try {
    const project = join(base, "a/project");
    const other = join(base, "b/other");
    cpSync(FIXTURE, project, { recursive: true });
    cpSync(FIXTURE, other, { recursive: true });
    appendFileSync(join(other, ".sprint/stories/S-002.md"), "Another project's story.\n");
    mkdirSync(join(other, "inner"));
    symlinkSync(join(other, "inner"), join(project, "link"));
    const before = contents(join(other, ".sprint/stories"));

    const argv = [CLI, "move", "S-002", "verified", "--dir", dir(project)];
    const r = spawnSync(process.execPath, argv, { cwd: project, encoding: "utf8" });
    const out = r.stdout + r.stderr;

    expect(contents(join(other, ".sprint/stories")), out).toEqual(before);
    const story = readFileSync(join(project, ".sprint/stories/S-002.md"), "utf8");
    expect(story, out).toContain(r.status === 0 ? "status: verified" : "status: in_progress");
    expect(readdirSync(join(project, ".sprint/stories")).length).toBe(4);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
