// Acceptance tests for S-060. Locked oracle: do not edit while S-060 is in progress.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const FIXTURE = "tests/fixtures/locked/S-060/basic";
const HOOK = pathToFileURL(resolve("tests/fixtures/locked/S-060/fs-log.mjs")).href;
const CLI = resolve("dist/cli.js");

// S-001 moves refined -> specified through a gate; S-002 moves backlog -> refined with none.
const MOVES = [
  { id: "S-001", from: "status: refined", to: "specified" },
  { id: "S-002", from: "status: backlog", to: "refined" },
] as const;

let base = "";
let dir = "";
let outside = "";

const storyPath = (id: string, root = dir) => join(root, ".sprint/stories", `${id}.md`);
const fixtureStory = (id: string) => readFileSync(storyPath(id, FIXTURE), "utf8");

interface Run {
  code: number | null;
  out: string;
}

function spl(args: string[], env: Record<string, string> = {}, wrap?: string): Run {
  const argv = [...args, "--dir", dir];
  const r = wrap
    ? spawnSync("/bin/sh", ["-c", wrap, process.execPath, CLI, ...argv], {
        encoding: "utf8",
        env: { ...process.env, ...env },
      })
    : spawnSync(process.execPath, [CLI, ...argv], {
        encoding: "utf8",
        env: { ...process.env, ...env },
      });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

interface Call {
  call: string;
  path?: string;
  to?: string;
  flag?: string | number;
}

function splLogged(args: string[], env: Record<string, string> = {}): Run & { calls: Call[] } {
  const log = join(base, `fs-${Math.random().toString(36).slice(2)}.log`);
  const r = spawnSync(process.execPath, ["--import", HOOK, CLI, ...args, "--dir", dir], {
    encoding: "utf8",
    env: { ...process.env, ...env, S060_FS_LOG: log },
  });
  const calls = existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Call)
    : [];
  rmSync(log, { force: true });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, calls };
}

/** Every entry under `root`, links not followed: type, mode, bytes or link target. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (path: string, rel: string) => {
    const st = lstatSync(path);
    const mode = (st.mode & 0o7777).toString(8);
    if (st.isSymbolicLink()) out[rel] = `link ${readlinkSync(path)}`;
    else if (st.isDirectory()) {
      out[rel] = `dir ${mode}`;
      for (const name of readdirSync(path).sort()) walk(join(path, name), `${rel}/${name}`);
    } else out[rel] = `file ${mode} ${readFileSync(path).toString("base64")}`;
  };
  walk(root, ".");
  return out;
}

const writeFlag = (c: Call) =>
  c.call === "writeFile" ||
  c.call === "appendFile" ||
  c.call === "copyFile" ||
  c.call === "truncate" ||
  (c.call === "open" &&
    (typeof c.flag === "number" ? (c.flag & 3) !== 0 : /[wa+]/.test(String(c.flag ?? "r"))));
const exclusive = (c: Call) =>
  typeof c.flag === "number"
    ? (c.flag & constants.O_EXCL) !== 0
    : String(c.flag ?? "").includes("x");

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "spl-s060-"));
  dir = join(base, "project");
  outside = join(base, "outside");
  cpSync(FIXTURE, dir, { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, "kept.txt"), "outside bytes\n");
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("S-060 AC1: the new status goes through a file the move creates itself", () => {
  it.each(MOVES)("$id: leaves every other entry of the story's folder as it was", (m) => {
    const file = storyPath(m.id);
    const folder = dirname(file);
    symlinkSync(join(outside, "kept.txt"), `${file}.spl-move`);
    writeFileSync(`${file}.spl-sync`, "a file with its own bytes\n");
    chmodSync(`${file}.spl-sync`, 0o640);
    mkdirSync(`${file}.new`);
    writeFileSync(join(`${file}.new`, "inner.txt"), "inner bytes\n");
    symlinkSync(join(outside, "absent.txt"), `${file}.tmp`);
    symlinkSync(join(outside, "kept.txt"), join(folder, `.${m.id}.md.swp`));
    const before = snapshot(base);

    const r = spl(["move", m.id, m.to]);

    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(fixtureStory(m.id).replace(m.from, `status: ${m.to}`));
    const after = snapshot(base);
    const changed = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
    expect(changed).toEqual([`./project/.sprint/stories/${m.id}.md`]);
    expect(existsSync(join(outside, "absent.txt"))).toBe(false);
  });

  it.each(MOVES)("$id: a regular file or a folder at <story>.spl-move stays as it was", (m) => {
    const file = storyPath(m.id);
    for (const make of [
      () => writeFileSync(`${file}.spl-move`, "existing bytes\n"),
      () => mkdirSync(`${file}.spl-move`),
    ]) {
      rmSync(dir, { recursive: true, force: true });
      cpSync(FIXTURE, dir, { recursive: true });
      make();
      const before = snapshot(join(dir, ".sprint/stories"));
      const r = spl(["move", m.id, m.to]);
      expect(r.code).toBe(0);
      const after = snapshot(join(dir, ".sprint/stories"));
      const changed = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
      expect(changed).toEqual([`./${m.id}.md`]);
    }
  });

  it.each(MOVES)(
    "$id: creates one new file exclusively, under a new random name in the story's folder, and renames it over the story",
    (m) => {
      const file = resolve(storyPath(m.id));
      const folder = dirname(file);
      const names: string[] = [];
      for (let i = 0; i < 2; i++) {
        rmSync(dir, { recursive: true, force: true });
        cpSync(FIXTURE, dir, { recursive: true });
        const r = splLogged(["move", m.id, m.to]);
        expect(r.code).toBe(0);
        const renames = r.calls.filter((c) => c.call === "rename");
        expect(renames).toHaveLength(1);
        const source = renames[0]?.path ?? "";
        expect(renames[0]?.to).toBe(file);
        expect(dirname(source)).toBe(folder);
        expect(source).not.toBe(`${file}.spl-move`);
        expect(source).not.toBe(file);
        // Every write under .sprint/ is one exclusive create of that new file, before the rename.
        const writes = r.calls.filter(
          (c) => writeFlag(c) && c.path?.startsWith(join(resolve(dir), ".sprint")),
        );
        expect(writes.length).toBeGreaterThan(0);
        for (const w of writes) {
          expect(w.path).toBe(source);
          expect(exclusive(w)).toBe(true);
        }
        expect(r.calls.indexOf(writes[0] as Call)).toBeLessThan(
          r.calls.indexOf(renames[0] as Call),
        );
        expect(readdirSync(folder).sort()).toEqual(["S-001.md", "S-002.md"]);
        names.push(source);
      }
      expect(names[0]).not.toBe(names[1]);
    },
  );
});

describe("S-060 AC2: a story file or a folder on its way that is a link", () => {
  const cases: { name: string; make: (id: string) => void }[] = [
    {
      name: "the story file links to a copy outside the project",
      make: (id) => {
        cpSync(storyPath(id), join(outside, `${id}.md`));
        rmSync(storyPath(id));
        symlinkSync(join(outside, `${id}.md`), storyPath(id));
      },
    },
    {
      name: "the story file links to a copy elsewhere in the project",
      make: (id) => {
        mkdirSync(join(dir, "archive"));
        cpSync(storyPath(id), join(dir, "archive", `${id}.md`));
        rmSync(storyPath(id));
        symlinkSync(join("..", "..", "archive", `${id}.md`), storyPath(id));
      },
    },
    {
      name: "the stories folder links to a folder inside .sprint",
      make: () => {
        renameSync(join(dir, ".sprint/stories"), join(dir, ".sprint/held"));
        symlinkSync("held", join(dir, ".sprint/stories"));
      },
    },
    {
      name: "the stories folder links to a folder outside the project",
      make: () => {
        cpSync(join(dir, ".sprint/stories"), join(outside, "stories"), { recursive: true });
        rmSync(join(dir, ".sprint/stories"), { recursive: true });
        symlinkSync(join(outside, "stories"), join(dir, ".sprint/stories"));
      },
    },
    {
      name: ".sprint links to a folder outside the project",
      make: () => {
        cpSync(join(dir, ".sprint"), join(outside, "sprint"), { recursive: true });
        rmSync(join(dir, ".sprint"), { recursive: true });
        symlinkSync(join(outside, "sprint"), join(dir, ".sprint"));
      },
    },
  ];

  for (const c of cases) {
    it.each(MOVES)(`$id: exits 1, names the path and changes nothing when ${c.name}`, (m) => {
      c.make(m.id);
      const before = snapshot(base);
      const r = spl(["move", m.id, m.to]);
      expect(r.code).toBe(1);
      expect(r.out).toContain(storyPath(m.id));
      expect(r.out).not.toContain(`${m.id}: ${m.from.slice(8)} -> ${m.to}`);
      expect(snapshot(base)).toEqual(before);
    });
  }

  it.each(MOVES)(
    "$id: checks again just before the rename, and leaves the folder as it was when it has become a link",
    (m) => {
      const r = splLogged(["move", m.id, m.to], { S060_FS_SWAP: "1" });
      const moved = join(dir, ".sprint/stories-moved");
      // The folder was replaced by a link after the new file was created.
      expect(lstatSync(join(dir, ".sprint/stories")).isSymbolicLink()).toBe(true);
      expect(r.code).toBe(1);
      expect(r.out).toContain(storyPath(m.id));
      expect(readdirSync(moved).sort()).toEqual(["S-001.md", "S-002.md"]);
      expect(readFileSync(join(moved, `${m.id}.md`), "utf8")).toBe(fixtureStory(m.id));
      expect(r.calls.some((c) => c.call === "rename" && c.to?.endsWith(`${m.id}.md`))).toBe(false);
    },
  );
});

describe("S-060 AC3: a write that fails", () => {
  // The file size limit stops the write as a full disk would, for root as well; the shell
  // ignores SIGXFSZ so that the write returns an error instead of ending the process.
  const limits = [
    { name: "no byte can be written", wrap: 'trap "" XFSZ; ulimit -f 0; exec "$0" "$@"', pad: 0 },
    {
      name: "the write stops part way",
      wrap: 'trap "" XFSZ; ulimit -f 1; exec "$0" "$@"',
      pad: 4096,
    },
  ];
  for (const l of limits) {
    it.each(MOVES)(`$id: keeps the story's bytes and leaves no new file when ${l.name}`, (m) => {
      const file = storyPath(m.id);
      const padded = `${readFileSync(file, "utf8")}\n${"Padding line for the size limit.\n".repeat(Math.ceil(l.pad / 33))}`;
      if (l.pad > 0) writeFileSync(file, padded);
      const before = snapshot(base);
      const r = spl(["move", m.id, m.to], {}, l.wrap);
      expect(r.code).toBe(1);
      expect(r.out).toContain(file);
      expect(snapshot(base)).toEqual(before);
    });
  }
});

describe("S-060 AC4: a successful move keeps the mode and every other byte", () => {
  for (const mode of [0o600, 0o640, 0o444]) {
    it.each(MOVES)(`$id: a story file with mode ${mode.toString(8)} keeps it`, (m) => {
      const file = storyPath(m.id);
      chmodSync(file, mode);
      const r = spl(["move", m.id, m.to]);
      expect(r.code).toBe(0);
      expect(statSync(file).mode & 0o7777).toBe(mode);
      expect(readFileSync(file, "utf8")).toBe(
        fixtureStory(m.id).replace(m.from, `status: ${m.to}`),
      );
    });
  }

  it("keeps CRLF line ends, comments and a missing final line break", () => {
    const r = spl(["move", "S-002", "refined"]);
    expect(r.code).toBe(0);
    const after = readFileSync(storyPath("S-002"), "utf8");
    expect(after).toBe(fixtureStory("S-002").replace("status: backlog\r\n", "status: refined\r\n"));
    expect(after).toContain("# a comment that stays\r\n");
    expect(after.endsWith("Then the workflow decides.")).toBe(true);
  });
});
