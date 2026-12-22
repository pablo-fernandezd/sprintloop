// Acceptance tests for S-079. Locked oracle: do not edit after the story's spec commit.
// A stub `claude` runs a shell script for each story; no test calls a model or needs Docker.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const CLI = resolve("dist/cli.js");
const STORIES = ["S-001", "S-002", "S-003"];
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const COMMIT = /^[0-9a-f]{40}$/;
/** Far below git's 10-minute limit: a run that waits on a FIFO is killed here and fails. */
const RUN_LIMIT = 90_000;
const LONG = 240_000;
const MORE = { path: ".", change: "changed" };

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s079-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  spawnSync("rm", ["-rf", "--", scratch]);
});
const [TMP, HOME] = [join(scratch, "tmp"), join(scratch, "home")];
for (const d of [TMP, HOME]) mkdirSync(d);

const env = (): NodeJS.ProcessEnv => {
  const keep = Object.entries(process.env).filter(([k]) => !/^(GIT_|ANTHROPIC_)/.test(k));
  return { ...Object.fromEntries(keep), ...GIT_ENV, HOME, TMPDIR: TMP, SPL_BENCH_MODEL: "model-a" };
};
function spl(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: env(),
    timeout: RUN_LIMIT,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, all: `${r.stdout}${r.stderr}` };
}
/** git as the writer uses it, with an identity. */
const G = "git -c user.name=a -c user.email=a@b.invalid";
const sh = (script: string, cwd = scratch) => {
  const r = spawnSync("/bin/sh", ["-ec", script], { cwd, env: env(), encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${script}: ${r.stderr}`);
  return r.stdout.trim();
};

/** A repository outside every replica, with one commit. */
const HOST = join(scratch, "host");
sh(`git init -q '${HOST}' && ${G} -C '${HOST}' commit -q --allow-empty -m host`);
const HOST_COMMIT = sh(`git -C '${HOST}' rev-parse HEAD`);
const HOST_BRANCH = sh(`git -C '${HOST}' symbolic-ref HEAD`);

let made = 0;
interface Options {
  condition?: string;
  rounds?: number;
  prepared?: (dir: string) => void;
}
/** Prepares a replica and runs it; the writer of each story runs its script in the workspace. */
function replica(scripts: Record<string, string>, o: Options = {}) {
  const base = join(scratch, `r${made++}`);
  mkdirSync(base);
  const dir = join(base, "replica");
  const failed = join(base, "failed");
  const cases = Object.entries(scripts).map(([story, script]) => {
    writeFileSync(join(base, `${story}.sh`), script);
    return `*"id: ${story}"*) /bin/sh -e '${base}/${story}.sh' >/dev/null 2>'${failed}-${story}' || touch '${failed}' ;;`;
  });
  const claude = join(base, "claude");
  writeFileSync(
    claude,
    `#!/bin/sh
[ "$1" = --version ] && { echo "9.9.9 (Claude Code)"; exit 0; }
case "$*" in *"--agent reviewer"*) echo '{"type":"result","result":"Verdict: no blockers"}'; exit 0 ;; esac
for last; do :; done
case "$last" in
${cases.join("\n")}
esac
echo '{"type":"result","result":"done"}'
`,
  );
  chmodSync(claude, 0o755);
  const rounds = o.rounds === undefined ? [] : ["--review-rounds", String(o.rounds)];
  const p = spl(
    ...["bench", "prepare", BENCH, "--condition", o.condition ?? "baseline", "--replica", "1"],
    ...["--out", dir, "--claude", claude, ...rounds],
  );
  expect(p.code, p.all).toBe(0);
  o.prepared?.(dir);
  const r = spl("bench", "run", dir, "--benchmark", BENCH, "--claude", claude);
  expect(existsSync(failed), "a writer's script failed").toBe(false);
  return { dir, r };
}

// biome-ignore lint/suspicious/noExplicitAny: a manifest is read as untyped JSON in these tests.
const manifest = (dir: string, story: string): any =>
  JSON.parse(readFileSync(join(dir, "runs", story, "manifest.json"), "utf8"));
const hgit = (dir: string, ...args: string[]) => {
  const r = spawnSync("git", ["--git-dir", join(dir, "harness.git"), ...args], {
    encoding: "utf8",
    env: env(),
  });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
};
/** Every path of a commit, with its mode and object id. */
const tree = (dir: string, commit: string) =>
  new Map(
    hgit(dir, "ls-tree", "-r", "-z", "--full-tree", commit)
      .split("\0")
      .filter((e) => e !== "")
      .map((e) => {
        const [mode, , id] = e.slice(0, e.indexOf("\t")).split(" ");
        return [e.slice(e.indexOf("\t") + 1), `${mode} ${id}`] as const;
      }),
  );
const boundary = (dir: string, story: string) => tree(dir, manifest(dir, story).boundary_commit);
const under = (files: Map<string, string>, folder: string) =>
  [...files.keys()].filter((p) => p === folder || p.startsWith(`${folder}/`));

/** The run ended well: every story has a valid manifest with a boundary, the replica validates. */
function wentOn({ dir, r }: ReturnType<typeof replica>) {
  expect(r.code, r.all).toBe(0);
  for (const id of STORIES) {
    const m = manifest(dir, id);
    expect(m.boundary_commit, id).toMatch(COMMIT);
    expect(hgit(dir, "rev-parse", `refs/bench/boundary/${id}`).trim()).toBe(m.boundary_commit);
    expect(hgit(dir, "rev-parse", `refs/bench/start/${id}`).trim()).toBe(m.start_commit);
    expect(hgit(dir, "rev-parse", `${m.boundary_commit}^`).trim()).toBe(m.start_commit);
  }
  const v = spl("bench", "validate", BENCH, "--replica", dir);
  expect(v.code, v.all).toBe(0);
}

describe("S-079 AC1: a nested repository with no commit", () => {
  it.each([
    ["no-clean-review", undefined],
    ["full", 1],
  ])("does not stop a replica under %s", { timeout: LONG }, (condition, rounds) => {
    const run = replica(
      { "S-001": "git init -q sub; echo x > sub/f.txt; echo kept > kept.txt" },
      { condition, rounds },
    );
    wentOn(run);
    const m = manifest(run.dir, "S-001");
    expect(m.left_out).toEqual(["sub"]);
    if (rounds) {
      for (const id of STORIES) {
        const { review } = manifest(run.dir, id);
        expect(review.not_run, id).toBeNull();
        expect(review.rounds, id).toHaveLength(1);
        expect(review.rounds[0].review.exit_code, id).toBe(0);
      }
    }
    const files = boundary(run.dir, "S-001");
    expect(under(files, "sub")).toEqual([]);
    expect(files.has("kept.txt")).toBe(true);
  });

  it("is left out where it is, below other folders, and later stories go on", {
    timeout: LONG,
  }, () => {
    const run = replica({
      "S-001": "mkdir -p lib/in; echo a > lib/in/a.txt; git init -q 'lib/in/new one'",
      "S-002": "echo two > two.txt; rm -rf 'lib/in/new one'; git init -q other",
    });
    wentOn(run);
    expect(manifest(run.dir, "S-001").left_out).toEqual(["lib/in/new one"]);
    // The start commit of S-002 left out the first one, its boundary the second.
    expect(manifest(run.dir, "S-002").left_out).toEqual(["lib/in/new one", "other"]);
    expect(manifest(run.dir, "S-003").left_out).toEqual(["other"]);
    expect(under(boundary(run.dir, "S-001"), "lib")).toEqual(["lib/in/a.txt"]);
    expect(boundary(run.dir, "S-002").has("two.txt")).toBe(true);
  });
});

describe("S-079 AC2: paths that git refuses to record", () => {
  it("are left out, and the rest is committed", { timeout: LONG }, () => {
    const run = replica({
      "S-001":
        "mkdir -p .GIT lib/.Git; echo x > .GIT/x; echo y > lib/.Git/y; echo k > lib/k.txt; echo n > n.txt",
      "S-002": "echo two > two.txt",
    });
    wentOn(run);
    expect(manifest(run.dir, "S-001").left_out).toEqual([".GIT", "lib/.Git"]);
    const files = boundary(run.dir, "S-001");
    expect(under(files, "lib")).toEqual(["lib/k.txt"]);
    expect(under(files, ".GIT")).toEqual([]);
    expect(files.has("n.txt")).toBe(true);
    expect(boundary(run.dir, "S-002").has("two.txt")).toBe(true);
  });

  it("include the names that Windows reads as .git, and a link named .gitmodules", {
    timeout: LONG,
  }, () => {
    const run = replica(
      {
        "S-001": `mkdir -p 'GIT~1' 'a/.git ' a/.gitignored
echo 1 > 'GIT~1/one'; echo 2 > 'a/.git /two'; echo 3 > 'b\\.git'; echo 4 > .git.
echo 5 > a/.gitignored/five; echo 6 > git~10; echo 7 > .github
ln -s nowhere .gitmodules; ln -s nowhere a/link`,
      },
      { condition: "full", rounds: 1 },
    );
    wentOn(run);
    const m = manifest(run.dir, "S-001");
    expect(m.review.not_run).toBeNull();
    expect(m.left_out).toEqual([".git.", ".gitmodules", "GIT~1", "a/.git ", "b\\.git"]);
    const files = boundary(run.dir, "S-001");
    expect(under(files, "a")).toEqual(["a/.gitignored/five", "a/link"]);
    expect(files.has("git~10")).toBe(true);
    expect(files.has(".github")).toBe(true);
  });
});

describe("S-079 AC3: a folder whose .git is not a repository git should open", () => {
  /** Runs `script` in S-001, which leaves the folders `out`, and checks AC3 for each story. */
  function leavesOut(script: string, out: string[]) {
    const run = replica(
      { "S-001": `echo n > n.txt\n${script}`, "S-002": "echo two > two.txt" },
      { condition: "full", rounds: 1 },
    );
    wentOn(run);
    for (const id of STORIES) {
      const m = manifest(run.dir, id);
      expect(m.review.not_run, id).toBeNull();
      expect(m.left_out, id).toEqual(out);
      for (const commit of [m.boundary_commit, ...(id === "S-001" ? [] : [m.start_commit])]) {
        const files = tree(run.dir, commit);
        for (const folder of out) expect(under(files, folder), `${id} ${folder}`).toEqual([]);
        expect(JSON.stringify([...files]), id).not.toContain(HOST_COMMIT);
        expect(files.has("n.txt"), id).toBe(true);
      }
    }
    expect(boundary(run.dir, "S-002").has("two.txt")).toBe(true);
  }

  it("a file, a link or a FIFO", { timeout: LONG }, () => {
    leavesOut(
      `mkdir -p file link fifo deep/er
echo 'gitdir: ${HOST}/.git' > file/.git
ln -s '${HOST}/.git' link/.git
mkfifo fifo/.git
echo 'gitdir: ${HOST}/.git' > deep/er/.git
for d in file link fifo deep/er; do echo x > $d/x.txt; done`,
      ["deep/er", "fifo", "file", "link"],
    );
  });

  it("a folder whose HEAD, or a file that HEAD leads to, is a FIFO", { timeout: LONG }, () => {
    leavesOut(
      `for d in head refs packed common; do git init -q $d; echo x > $d/x.txt; done
rm head/.git/HEAD; mkfifo head/.git/HEAD
echo 'ref: refs/heads/b' | tee refs/.git/HEAD packed/.git/HEAD common/.git/HEAD
mkfifo refs/.git/refs/heads/b packed/.git/packed-refs common/.git/commondir
rm -r common/.git/objects`,
      ["common", "head", "packed", "refs"],
    );
  });

  it("a folder that takes the place of a file or a gitlink recorded before", {
    timeout: LONG,
  }, () => {
    const run = replica({
      "S-001": `for d in one two; do git init -q $d; ${G} -C $d commit -q --allow-empty -m x; done
echo a > a.txt; echo b > b.txt`,
      "S-002": `rm one/.git/HEAD; mkfifo one/.git/HEAD; rm -r two/.git; echo f > two/f.txt
rm a.txt b.txt; git init -q a.txt; mkdir b.txt; echo 'gitdir: ${HOST}/.git' > b.txt/.git`,
    });
    wentOn(run);
    expect(manifest(run.dir, "S-001").left_out).toEqual([]);
    expect(manifest(run.dir, "S-002").left_out).toEqual(["a.txt", "b.txt", "one"]);
    const files = boundary(run.dir, "S-002");
    for (const d of ["a.txt", "b.txt", "one"]) expect(under(files, d), d).toEqual([]);
    expect(under(files, "two")).toEqual(["two/f.txt"]);
  });

  it("a folder whose HEAD leads to another repository", { timeout: LONG }, () => {
    leavesOut(
      `for d in up refs link common; do git init -q $d; done
up=$(pwd | sed 's#[^/]*#..#g; s#^/##')
echo "ref: refs/../../../$up${HOST}/.git/${HOST_BRANCH}" > up/.git/HEAD
rm -r refs/.git/refs/heads; ln -s '${HOST}/.git/refs/heads' refs/.git/refs/heads
echo 'ref: ${HOST_BRANCH}' > refs/.git/HEAD
rm link/.git/HEAD; ln -s '${HOST}/.git/${HOST_BRANCH}' link/.git/HEAD
echo '${HOST}/.git' > common/.git/commondir; echo 'ref: ${HOST_BRANCH}' > common/.git/HEAD`,
      ["common", "link", "refs", "up"],
    );
  });
});

describe("S-079 AC4: a nested repository whose HEAD names a commit", () => {
  it("is recorded as a gitlink, whatever way HEAD names it", { timeout: LONG }, () => {
    const run = replica(
      {
        "S-001": `new() { git init -q "$1"; echo x > "$1/x.txt"; ${G} -C "$1" add x.txt; ${G} -C "$1" commit -q -m "$1"; }
new loose; new 'in/pack ed'; git -C 'in/pack ed' pack-refs --all; new detached; git -C detached checkout -q --detach
new branch; git -C branch checkout -q -b 'topic/#1+x'
for d in loose 'in/pack ed' detached branch; do git -C "$d" rev-parse HEAD > "$d.id"; done`,
        "S-002": `echo y > loose/y.txt; ${G} -C loose add y.txt; ${G} -C loose commit -q -m y; git -C loose rev-parse HEAD > loose.id`,
      },
      { condition: "full", rounds: 1 },
    );
    wentOn(run);
    const ids: string[] = [];
    for (const story of ["S-001", "S-002"]) {
      expect(manifest(run.dir, story).left_out).toEqual([]);
      const files = boundary(run.dir, story);
      for (const d of ["loose", "in/pack ed", "detached", "branch"]) {
        const id = hgit(run.dir, "show", `refs/bench/boundary/${story}:${d}.id`).trim();
        expect(id).toMatch(COMMIT);
        expect(files.get(d), `${story} ${d}`).toBe(`160000 ${id}`);
        expect(under(files, d), `${story} ${d}`).toEqual([d]);
        if (d === "loose") ids.push(id);
      }
    }
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("is not made of a folder whose files are recorded already, whose .git is never opened", {
    timeout: LONG,
  }, () => {
    const run = replica({
      "S-001": `git init -q src; echo n > src/n.js; mkdir lib; echo a > lib/a.js`,
      "S-002": `mkfifo lib/.git; echo b > lib/b.js; rm src/.git/HEAD; mkfifo src/.git/HEAD; echo m > src/n.js`,
    });
    wentOn(run);
    for (const id of STORIES) expect(manifest(run.dir, id).left_out, id).toEqual([]);
    expect(under(boundary(run.dir, "S-001"), "src")).toEqual(["src/abacus.js", "src/n.js"]);
    expect(under(boundary(run.dir, "S-002"), "lib")).toEqual(["lib/a.js", "lib/b.js"]);
    expect(hgit(run.dir, "show", "refs/bench/boundary/S-002:src/n.js")).toBe("m\n");
  });

  it("is neither a gitlink nor left out where git ignores it", { timeout: LONG }, () => {
    const run = replica({
      "S-001": `printf 'skip/\\nodd\\n' >> .gitignore; mkdir -p skip/.GIT; echo x > skip/.GIT/x
git init -q skip/none; git init -q odd; rm odd/.git/HEAD; mkfifo odd/.git/HEAD
git init -q skip/one; ${G} -C skip/one commit -q --allow-empty -m x; echo n > n.txt`,
    });
    wentOn(run);
    for (const id of STORIES) expect(manifest(run.dir, id).left_out, id).toEqual([]);
    const files = boundary(run.dir, "S-001");
    expect([...under(files, "skip"), ...under(files, "odd")]).toEqual([]);
    expect(files.has("n.txt")).toBe(true);
  });
});

describe("S-079 AC5: left_out in the manifest", () => {
  it("is sorted and holds 100 paths, then `.` when there are more", { timeout: LONG }, () => {
    const run = replica({
      "S-001": "for i in $(seq 201 300); do git init -q n$i; done",
      "S-002": "git init -q a1; git init -q z1",
    });
    wentOn(run);
    const all = Array.from({ length: 100 }, (_, i) => `n${i + 201}`);
    expect(manifest(run.dir, "S-001").left_out).toEqual(all);
    expect(manifest(run.dir, "S-002").left_out).toEqual(["a1", ...all.slice(0, 99), "."]);
  });

  it("is optional, and must be a list of workspace paths", { timeout: LONG }, () => {
    const run = replica({ "S-001": "git init -q sub" });
    wentOn(run);
    const file = join(run.dir, "runs", "S-001", "manifest.json");
    const { left_out, ...old } = manifest(run.dir, "S-001");
    expect(left_out).toEqual(["sub"]);
    const validates = (m: object) => {
      writeFileSync(file, JSON.stringify(m));
      return spl("bench", "validate", BENCH, "--replica", run.dir).code;
    };
    expect(validates(old)).toBe(0);
    expect(validates({ ...old, left_out: ["a/b", "."] })).toBe(0);
    expect(validates({ ...old, left_out: "sub" })).toBe(1);
    expect(validates({ ...old, left_out: ["../sub"] })).toBe(1);
    expect(validates({ ...old, left_out: ["/sub"] })).toBe(1);
  });

  it("is documented in format.md's table and example", () => {
    const text = readFileSync(resolve("docs/bench/format.md"), "utf8");
    const block = /```json manifest\.json\n([\s\S]*?)\n```/.exec(text)?.[1] ?? "{}";
    expect(Array.isArray(JSON.parse(block).left_out)).toBe(true);
    const row = text.split("\n").find((l) => l.startsWith("| `left_out` |")) ?? "";
    expect(row).toContain("S-079");
    expect(row).toContain("100");
    expect(row).toContain('"."');
    expect(row).toMatch(/optional/i);
  });
});

describe("S-079 AC6: many files added under the visible folder", () => {
  it("are listed up to 100 and all removed before the next start commit", { timeout: LONG }, () => {
    const seen = join(scratch, "seen");
    const run = replica({
      "S-001":
        "mkdir given/more; for i in $(seq 10001 12500); do : > given/x$i; : > given/more/y$i; done; rm given/S-001/minus.test.js",
      "S-002": `find given -type f | sort > '${seen}'; for i in $(seq 101 200); do : > given/z$i; done`,
    });
    wentOn(run);
    const { differences } = manifest(run.dir, "S-002").restored;
    expect(differences).toHaveLength(101);
    expect(differences.at(-1)).toEqual(MORE);
    const listed = differences.slice(0, 100) as { path: string; change: string }[];
    for (const d of listed)
      if (d.path === "given/S-001/minus.test.js") expect(d.change).toBe("deleted");
      else
        expect(d).toEqual({ path: expect.stringMatching(/^given\/(more\/y|x)1/), change: "added" });
    expect(new Set(listed.map((d) => d.path)).size).toBe(100);
    const owned = ["given/S-001/minus.test.js", "given/S-002/over.test.js"];
    expect(readFileSync(seen, "utf8").trim().split("\n")).toEqual(owned);
    expect(under(tree(run.dir, manifest(run.dir, "S-002").start_commit), "given")).toEqual(owned);
    // Exactly 100: every one is listed, and nothing after them.
    expect(manifest(run.dir, "S-003").restored.differences).toEqual(
      Array.from({ length: 100 }, (_, i) => ({ path: `given/z${i + 101}`, change: "added" })),
    );
  });
});

describe("S-079 AC7: the run's messages hold only plain text", () => {
  const plain = (text: string) => {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the test looks for them.
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
    expect(text).not.toContain("::");
    expect(text).not.toContain("##[");
  };
  // biome-ignore lint/suspicious/noExplicitAny: prepare.json is changed as untyped JSON.
  const changed = (change: (prep: any) => void) => (dir: string) => {
    const file = join(dir, "prepare.json");
    const prep = JSON.parse(readFileSync(file, "utf8"));
    change(prep);
    writeFileSync(file, JSON.stringify(prep));
  };
  const text = "calc\n::warning title=x::y\r##[error]z\u001b[31m\u0085 :::end";

  it.each([
    ["a benchmark id", (p: { benchmark: object }) => Object.assign(p.benchmark, { id: text })],
    ["an unknown field", (p: object) => Object.assign(p, { [text]: 1 })],
  ])("when a refusal quotes %s", { timeout: LONG }, (_, change) => {
    const { dir, r } = replica({}, { prepared: changed(change) });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/^✗ spl bench run: /);
    expect(r.stderr).toContain("warning title=x");
    expect(r.stderr).toContain("error]z");
    // The text starts no line of its own.
    expect(r.stderr).not.toMatch(/^\W*(?:warning|error|end)/m);
    plain(r.stderr);
    plain(r.stdout);
    expect(existsSync(join(dir, "runs"))).toBe(false);
  });
});

describe("S-079: other files the writer leaves", () => {
  it.each([".gitignore", ".gitattributes", ".gitmodules"])(
    "goes on when %s is a FIFO, at the top and in a folder",
    { timeout: LONG },
    (name) => {
      const run = replica(
        {
          "S-001": `rm -f ${name}; mkdir d; mkfifo ${name} d/${name}; echo f > d/f.txt; echo n > n.txt`,
        },
        { condition: "full", rounds: 1 },
      );
      wentOn(run);
      expect(manifest(run.dir, "S-001").review.not_run).toBeNull();
      expect(manifest(run.dir, "S-001").review.rounds[0].reverted).toEqual([]);
      const files = boundary(run.dir, "S-001");
      expect(under(files, "d")).toEqual(["d/f.txt"]);
      expect(files.has("n.txt")).toBe(true);
    },
  );

  it("removes a name that is not UTF-8, and a path too long to list, from the visible folder", {
    timeout: LONG,
  }, () => {
    const run = replica({
      "S-001": `printf x > "given/$(printf 'a\\377')"; echo n > n.txt
cd given; '${process.execPath}' -e '
const fs = require("fs"); const name = "d".repeat(200);
for (let i = 0; i < 30; i++) { fs.mkdirSync(name); process.chdir(name); }
fs.writeFileSync("end", "x");'`,
    });
    wentOn(run);
    const { differences } = manifest(run.dir, "S-002").restored;
    expect(differences).toContainEqual({ path: "given/a\ufffd", change: "added" });
    expect(differences.some((d: { path: string }) => d.path.startsWith("given/ddd"))).toBe(true);
    expect(under(tree(run.dir, manifest(run.dir, "S-002").start_commit), "given")).toEqual([
      "given/S-001/minus.test.js",
      "given/S-002/over.test.js",
    ]);
    expect(boundary(run.dir, "S-001").has("n.txt")).toBe(true);
  });
});
