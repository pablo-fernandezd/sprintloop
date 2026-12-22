// Acceptance tests for S-072. Locked oracle: do not edit while S-072 is in progress.
//
// Every command runs this repository's built CLI on a copy of the fixture. fs-steps.mjs numbers
// its file calls, so that a test can replace the story's folder just before any one of them, or
// make one step fail. `spl sync pull` talks to a local HTTP stub; no test reaches GitHub.
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  linkSync,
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
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const FIXTURE = "tests/fixtures/locked/S-072/board";
const HOOK = pathToFileURL(resolve("tests/fixtures/locked/S-072/fs-steps.mjs")).href;
const CLI = resolve("dist/cli.js");
const STORIES = ["S-001.md", "S-002.md", "S-003.md", "S-004.md"];

let server: Server;
let url = "";

/** Issues #31 (S-003) and #41 (S-004), each closed by a commit of a merged pull request. */
beforeAll(async () => {
  const commit = (n: number) => String(n).padStart(40, "a");
  const issue = (n: number, id: string) => ({
    id: 900 + n,
    number: n,
    title: `${id}: Board story`,
    body: `<!-- spl:id ${id} -->\nMirrored from .sprint/.`,
    state: "closed",
    state_reason: "completed",
    labels: [],
    milestone: null,
    author_association: "OWNER",
  });
  const answers = new Map<string, unknown>([["/issues", [issue(31, "S-003"), issue(41, "S-004")]]]);
  for (const n of [31, 41]) {
    const merged_at = "2026-11-30T09:59:00Z";
    answers.set(`/issues/${n}/events`, [{ id: n, event: "closed", commit_id: commit(n) }]);
    answers.set(`/commits/${commit(n)}/pulls`, [{ number: n + 1, state: "closed", merged_at }]);
  }
  server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://stub").pathname.replace("/repos/acme/pier", "");
    const answer = req.method === "GET" ? answers.get(path) : undefined;
    res.writeHead(answer ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(answer ?? { message: "Not Found" }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((done) => server.close(() => done()));
});

interface Step {
  n: number;
  call: string;
  path?: string;
  parent?: string;
  toParent?: string;
  to?: string;
  ino?: string;
  flag?: string | number;
}

interface Command {
  name: string;
  /** The first story it writes. */
  id: string;
  from: string;
  to: string;
  /** `--dir`, and the folder below the test's own folder in which the command starts. */
  dir: (base: string) => string;
  cwd: string;
  args: string[];
}

const PULL = ["sync", "pull", "--repo", "acme/pier"];
const MOVE = { id: "S-002", from: "in_progress", to: "verified", args: ["move", "S-002"] };
const COMMANDS: Command[] = [
  {
    ...MOVE,
    name: "spl move with an absolute --dir",
    args: [...MOVE.args, "verified"],
    dir: (base) => join(base, "project"),
    cwd: "",
  },
  {
    ...MOVE,
    name: "spl move in the project's folder",
    args: [...MOVE.args, "verified"],
    dir: () => ".",
    cwd: "project",
  },
  {
    name: "spl sync pull with a relative --dir",
    id: "S-003",
    from: "in_review",
    to: "merged",
    args: [...PULL, "S-003"],
    dir: () => "project",
    cwd: "",
  },
];

interface Run {
  code: number | null;
  out: string;
  steps: Step[];
}

/** Runs `use` with a new folder that holds a copy of the board, and removes the folder. */
async function withBoard<T>(use: (base: string) => Promise<T>): Promise<T> {
  const base = mkdtempSync(join(tmpdir(), "spl-s072-"));
  try {
    cpSync(FIXTURE, join(base, "project"), { recursive: true });
    return await use(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

function spl(base: string, command: Command, env: Record<string, string> = {}): Promise<Run> {
  const log = `${base}.log`;
  const argv = ["--import", HOOK, CLI, ...command.args, "--dir", command.dir(base)];
  const child = spawn(process.execPath, argv, {
    cwd: join(base, command.cwd),
    env: {
      ...process.env,
      GITHUB_TOKEN: "ghs_boardStubToken0123456789abcdef",
      GITHUB_API_URL: url,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      S072_LOG: log,
      S072_FOLDER: join(base, "project/.sprint/stories"),
      ...env,
    },
  });
  let out = "";
  child.stdout.on("data", (chunk) => {
    out += chunk;
  });
  child.stderr.on("data", (chunk) => {
    out += chunk;
  });
  return new Promise((done) => {
    child.on("close", (code) => {
      const text = existsSync(log) ? readFileSync(log, "utf8") : "";
      rmSync(log, { force: true });
      const steps = text
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Step);
      done({ code, out, steps });
    });
  });
}

const exclusive = (s: Step) =>
  typeof s.flag === "number" ? (s.flag & 0o200) !== 0 : String(s.flag ?? "").includes("x");
const creates = (s: Step) => (s.call === "open" || s.call === "write") && exclusive(s);
const inode = (path: string) => String(statSync(path, { bigint: true }).ino);
const original = (id: string) => readFileSync(join(FIXTURE, ".sprint/stories", `${id}.md`), "utf8");
const moved = (c: Command) => original(c.id).replace(`status: ${c.from}`, `status: ${c.to}`);
const success = (c: Command) => `${c.id}: ${c.from} -> ${c.to}\n`;

/** The numbers of a plain run's calls that the tests aim at; the run is checked first. */
async function plainRun(command: Command) {
  return withBoard(async (base) => {
    const folder = join(base, "project/.sprint/stories");
    const r = await spl(base, command);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(success(command));
    expect(readFileSync(join(folder, `${command.id}.md`), "utf8")).toBe(moved(command));
    expect(readdirSync(folder).sort()).toEqual(STORIES);
    const file = `${command.id}.md`;
    const found = (what: string, list: Step[]) => {
      expect(list.length, `${what}\n${JSON.stringify(r.steps.slice(-40))}`).toBeGreaterThan(0);
      return list;
    };
    const create = found("create", r.steps.filter(creates))[0] as Step;
    const before = r.steps.filter((s) => s.n < create.n && s.path?.endsWith(`/${file}`));
    const read = found(
      "read",
      before.filter((s) => s.call === "readFileSync" || s.call === "open"),
    );
    const real = found(
      "realpath",
      before.filter((s) => s.call === "realpath"),
    );
    const rename = found(
      "rename",
      r.steps.filter((s) => s.call === "rename"),
    )[0] as Step;
    return {
      steps: r.steps,
      folderInode: inode(folder),
      fileInode: inode(join(folder, file)),
      create,
      rename,
      lastRead: read.at(-1) as Step,
      lastCheck: real.at(-1) as Step,
      last: r.steps.at(-1) as Step,
    };
  });
}

/** Names, bytes and time of the last change of a folder's entries. */
const contents = (folder: string) => ({
  names: readdirSync(folder).sort(),
  bytes: readdirSync(folder).map((n) => readFileSync(join(folder, n), "utf8")),
  changed: statSync(folder, { bigint: true }).mtimeNs,
});

/** Calls `use` on every item, four at a time. */
async function eachOf<T>(items: T[], use: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await use(item);
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

/** One run in which the story's folder is replaced just before call `at`. */
async function swapRun(command: Command, kind: "link" | "folder", at: number, env = {}) {
  return withBoard(async (base) => {
    const folder = join(base, "project/.sprint/stories");
    const other = kind === "link" ? join(base, "elsewhere") : `${folder}-next`;
    cpSync(folder, other, { recursive: true });
    const checked = inode(folder);
    const before = contents(other);
    const swap: Record<string, string> = { S072_SWAP_AT: String(at), ...env };
    if (kind === "link") swap.S072_LINK_TO = other;
    const r = await spl(base, command, swap);
    const where = `replaced by a ${kind} before call ${at}\n${r.out}`;
    // The replacement took place, and nothing in it changed, not even for a moment.
    expect(existsSync(`${folder}-was`), where).toBe(true);
    expect(lstatSync(folder).isSymbolicLink(), where).toBe(kind === "link");
    expect(contents(folder), where).toEqual(before);
    const changes = r.steps.filter(
      (s) => creates(s) || (["rename", "remove"].includes(s.call) && s.path?.includes("/stories")),
    );
    for (const s of changes) {
      expect(s.parent, `${where}${JSON.stringify(s)}`).toBe(checked);
      if (s.call === "rename") expect(s.toParent, where).toBe(checked);
    }
    return {
      ...r,
      where,
      names: readdirSync(`${folder}-was`).sort(),
      story: readFileSync(join(`${folder}-was`, `${command.id}.md`), "utf8"),
      shown: join(command.dir(base), ".sprint/stories"),
      base,
    };
  });
}

describe.each(COMMANDS)("S-072 AC1: $name, when the story's folder is replaced", (command) => {
  it.each(["link", "folder"] as const)(
    "by a %s: works only in the folder it checked",
    async (kind) => {
      const plain = await plainRun(command);
      // The last call that writes or flushes the new file: the check comes after it.
      const written = plain.steps
        .filter((s) => ["write", "flush"].includes(s.call) && s.ino === plain.fileInode)
        .at(-1) as Step;
      expect(written.n).toBeLessThan(plain.rename.n);
      // A link is refused by the check itself, so it may come before it. Another folder that
      // comes before the check is the one checked, so it comes after.
      const first = (kind === "link" ? plain.lastRead.n : plain.lastCheck.n) + 1;
      const points = Array.from({ length: plain.last.n - first + 1 }, (_, i) => first + i);
      expect(points.length).toBeGreaterThan(5);
      let refused = 0;
      let done = 0;
      await eachOf(points, async (at) => {
        const r = await swapRun(command, kind, at);
        expect(r.names, r.where).toEqual(STORIES);
        if (at <= written.n) expect(r.code, r.where).toBe(1);
        if (at > plain.rename.n) expect(r.code, r.where).toBe(0);
        if (r.code === 0) {
          done++;
          expect(r.story, r.where).toBe(moved(command));
        } else {
          refused++;
          expect(r.code, r.where).toBe(1);
          expect(r.story, r.where).toBe(original(command.id));
          expect(r.out, r.where).toContain(r.shown);
          expect(r.out, r.where).not.toContain(success(command));
        }
      });
      expect(refused).toBeGreaterThan(2);
      expect(done).toBeGreaterThan(0);
    },
    120_000,
  );
});

describe("S-072 AC1: the working folder of the command", () => {
  it("one spl sync pull with a relative --dir writes two stories", async () => {
    await withBoard(async (base) => {
      const command = { ...(COMMANDS[2] as Command), args: PULL, dir: () => ".", cwd: "project" };
      const r = await spl(base, command);
      expect(r.code, r.out).toBe(0);
      for (const id of ["S-003", "S-004"]) {
        const file = join(base, "project/.sprint/stories", `${id}.md`);
        expect(readFileSync(file, "utf8")).toBe(moved({ ...command, id }));
      }
      expect(readdirSync(join(base, "project/.sprint/stories")).sort()).toEqual(STORIES);
    });
  });
});

describe.each(COMMANDS)("S-072 AC2: $name, when a step fails after the create", (command) => {
  const failures = [
    { name: "the write", fail: "write", told: "step write stopped" },
    { name: "the write and then the close", fail: "write,close", told: "step write stopped" },
    { name: "the flush", fail: "flush", told: "step flush stopped" },
    { name: "the rename", fail: "rename", told: "step rename stopped" },
    { name: "the check before the rename", fail: "", told: "refusing " },
  ];
  /** What a run printed, without the parts that differ from run to run. */
  const printed = (r: { out: string; base: string }) =>
    r.out.replaceAll(r.base, "<base>").replace(/\.md\.[^\s:'"]+/g, ".md.<name>");

  it.each(failures)("$name: removes the new file and prints the first error", async (f) => {
    const plain = await plainRun(command);
    const run = async (fail: string) => {
      if (f.fail === "") {
        return swapRun(command, "link", plain.create.n + 1, { S072_FAIL: fail });
      }
      return withBoard(async (base) => {
        const folder = join(base, "project/.sprint/stories");
        const r = await spl(base, command, { S072_FAIL: `${f.fail},${fail}` });
        const story = readFileSync(join(folder, `${command.id}.md`), "utf8");
        return { ...r, base, names: readdirSync(folder).sort(), story };
      });
    };
    const removed = await run("");
    expect(removed.code, removed.out).toBe(1);
    expect(removed.steps.some(creates)).toBe(true);
    expect(removed.names).toEqual(STORIES);
    expect(removed.story).toBe(original(command.id));
    expect(removed.out).toContain(f.told);
    expect(removed.out).not.toContain(success(command));

    // The file cannot be removed: the same text first, and then why.
    const kept = await run("remove");
    expect(kept.code, kept.out).toBe(1);
    expect(kept.story).toBe(original(command.id));
    expect(kept.out).not.toContain(success(command));
    const at = kept.out.indexOf(f.told);
    expect(at, kept.out).toBeGreaterThanOrEqual(0);
    expect(kept.out.indexOf("step remove stopped"), kept.out).toBeGreaterThan(at);
    const text = printed(removed).slice(printed(removed).indexOf(f.told)).split("\n")[0] as string;
    expect(printed(kept)).toContain(text);
  });
});

describe.each(COMMANDS)("S-072 AC3: $name", (command) => {
  it("flushes the new file before the rename, and the story's folder after it", async () => {
    const { steps, create, rename, fileInode, folderInode } = await plainRun(command);
    const on = (call: string, ino: string) =>
      steps.filter((s) => s.n > create.n && s.call === call && s.ino === ino).map((s) => s.n);
    const writes = on("write", fileInode);
    expect(writes.length).toBeGreaterThan(0);
    const flushed = on("flush", fileInode).filter((n) => n < rename.n);
    expect(flushed.length).toBeGreaterThan(0);
    expect(Math.max(...flushed)).toBeGreaterThan(Math.max(...writes));
    expect(on("flush", folderInode).some((n) => n > rename.n)).toBe(true);
  });
});

describe.each(COMMANDS)("S-072 AC4: $name, twice with one process id and clock", (command) => {
  it("gives the new file another name each time", async () => {
    const names: string[] = [];
    for (let i = 0; i < 3; i++) {
      await withBoard(async (base) => {
        const r = await spl(base, command, { S072_FIXED: "1" });
        expect(r.code, r.out).toBe(0);
        const rename = r.steps.find((s) => s.call === "rename");
        expect(rename?.to).toMatch(new RegExp(`/${command.id}\\.md$`));
        names.push((rename?.path ?? "").split("/").at(-1) as string);
      });
    }
    expect(names.every((n) => n !== "" && n !== `${command.id}.md`)).toBe(true);
    expect(new Set(names).size).toBe(3);
  });
});

describe("S-072 AC5: a story that spl move refuses", () => {
  // S-001's move runs a command that writes a file, then fails a gate, which the ledger
  // records. S-002's runs the same command and passes.
  const moves = [
    { ...(COMMANDS[0] as Command), id: "S-001", args: ["move", "S-001", "specified"], code: 1 },
    { ...(COMMANDS[0] as Command), code: 0 },
  ];

  /** Every entry of the project, links not followed. */
  function snapshot(root: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (path: string) => {
      const st = lstatSync(path);
      if (st.isSymbolicLink()) out[path] = `link ${readlinkSync(path)}`;
      else if (st.isDirectory()) {
        out[path] = `folder ${st.mode} ${st.mtimeMs}`;
        for (const name of readdirSync(path)) walk(join(path, name));
      } else out[path] = `file ${st.mode} ${st.nlink} ${readFileSync(path, "utf8")}`;
    };
    walk(root);
    return out;
  }

  it.each(moves)("$id: without a link, the gates run", async (command) => {
    await withBoard(async (base) => {
      const r = await spl(base, command);
      expect(r.code, r.out).toBe(command.code);
      expect(existsSync(join(base, "project/noted.txt"))).toBe(true);
      expect(existsSync(join(base, "project/.sprint/ledger.jsonl"))).toBe(command.code === 1);
    });
  });

  const links: { name: string; make: (project: string, id: string) => void }[] = [
    {
      name: "its file is a link",
      make: (project, id) => {
        const file = join(project, ".sprint/stories", `${id}.md`);
        renameSync(file, join(project, "held.md"));
        symlinkSync("../../held.md", file);
      },
    },
    {
      name: "its folder is a link",
      make: (project) => {
        renameSync(join(project, ".sprint/stories"), join(project, ".sprint/held"));
        symlinkSync("held", join(project, ".sprint/stories"));
      },
    },
    {
      name: ".sprint is a link",
      make: (project) => {
        renameSync(join(project, ".sprint"), join(project, "held"));
        symlinkSync("held", join(project, ".sprint"));
      },
    },
    {
      name: "its file has a second hard link in the project",
      make: (project, id) => {
        linkSync(join(project, ".sprint/stories", `${id}.md`), join(project, "second.md"));
      },
    },
    {
      name: "its file has a second hard link outside the project",
      make: (project, id) => {
        mkdirSync(join(project, "../outside"));
        linkSync(join(project, ".sprint/stories", `${id}.md`), join(project, "../outside/x.md"));
      },
    },
  ];
  for (const l of links) {
    it.each(moves)(`$id: exits 1 and changes no file when ${l.name}`, async (command) => {
      await withBoard(async (base) => {
        l.make(join(base, "project"), command.id);
        const before = snapshot(base);
        const r = await spl(base, command);
        expect(r.code, r.out).toBe(1);
        expect(r.out).toContain(join(base, "project/.sprint/stories", `${command.id}.md`));
        expect(snapshot(base)).toEqual(before);
      });
    });
  }
});
