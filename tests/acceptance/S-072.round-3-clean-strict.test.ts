// Stricter acceptance test for S-072 AC1 (ADR 0008), written by a reviewer.
//
// `--dir` is a link whose own text goes through another link and back up with `..`. It leads to
// one project, and the same text read without following the inner link names another project
// with a story of the same name. Only the story that `spl move` read and checked may change.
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
  { form: "relative", dir: () => "current" },
  { form: "absolute", dir: (base: string) => `${base}/a/current` },
])(
  "S-072 AC1: a $form --dir that is a link to link/.. writes only the checked story",
  ({ dir }) => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-s072-strict-")));
    try {
      const near = join(base, "a/project");
      const linked = join(base, "b/linked");
      cpSync(FIXTURE, near, { recursive: true });
      cpSync(FIXTURE, linked, { recursive: true });
      appendFileSync(join(near, ".sprint/stories/S-002.md"), "Another project's story.\n");
      mkdirSync(join(linked, "inner"));
      symlinkSync(join(linked, "inner"), join(near, "link"));
      symlinkSync("project/link/..", join(base, "a/current"));
      const before = contents(join(near, ".sprint/stories"));

      const argv = [CLI, "move", "S-002", "verified", "--dir", dir(base)];
      const r = spawnSync(process.execPath, argv, { cwd: join(base, "a"), encoding: "utf8" });
      const out = r.stdout + r.stderr;

      expect(contents(join(near, ".sprint/stories")), out).toEqual(before);
      const story = readFileSync(join(linked, ".sprint/stories/S-002.md"), "utf8");
      expect(story, out).toContain(r.status === 0 ? "status: verified" : "status: in_progress");
      expect(readdirSync(join(linked, ".sprint/stories")).length).toBe(4);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  },
);
