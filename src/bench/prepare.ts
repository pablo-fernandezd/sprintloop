// `spl bench prepare` (S-027): one replica of one condition. A workspace that is a new git
// repository with one root commit, the harness's own git directory on the same commit, a copy of
// the dependencies the setup produced, the governance outside the workspace, and prepare.json.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFrontMatter } from "../model/frontmatter.js";
import { packageVersion } from "../version.js";
import { writeGovernance } from "./governance.js";
import { CONDITIONS, prepareSchema } from "./records.js";
import { blobId, git, isRemote } from "./tree.js";
import { validateBenchmark } from "./validate.js";

export interface PrepareOptions {
  condition: string;
  replica: string;
  out: string;
  repo?: string;
  claude: string;
}

class Refused extends Error {}

/** The root commit's fixed identity and date: the same tree gives the same start commit. */
const IDENTITY = {
  GIT_AUTHOR_NAME: "spl bench",
  GIT_AUTHOR_EMAIL: "bench@sprintloop.invalid",
  GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "spl bench",
  GIT_COMMITTER_EMAIL: "bench@sprintloop.invalid",
  GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
};

/** Runs git and returns its stdout, or throws with its stderr. */
function run(args: string[], env: Record<string, string> = {}): string {
  const r = git(["-c", "core.logAllRefUpdates=false", "-c", "commit.gpgSign=false", ...args], env);
  if (r.status !== 0) throw new Refused(`git ${args.join(" ")} failed: ${r.stderr.trim()}`);
  return r.stdout;
}

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/** Relative paths of the files and symlinks under `dir`, never following a link. */
function walk(dir: string, skip: string[] = [], rel = ""): string[] {
  const found: string[] = [];
  for (const name of readdirSync(join(dir, rel)).sort()) {
    const path = rel ? `${rel}/${name}` : name;
    if (!rel && skip.includes(name)) continue;
    const stat = lstatSync(join(dir, path));
    if (stat.isDirectory()) found.push(...walk(dir, [], path));
    else if (stat.isFile() || stat.isSymbolicLink()) found.push(path);
    else throw new Refused(`${join(dir, path)} is not a regular file, a folder or a symlink`);
  }
  return found;
}

/** The sha256 of every file under `dir`; a symlink counts as the sha256 of its target text. */
function hashTree(dir: string, skip: string[] = []): Record<string, string> {
  const map: Record<string, string> = {};
  for (const path of walk(dir, skip)) {
    const full = join(dir, path);
    map[path] = sha256(lstatSync(full).isSymbolicLink() ? readlinkSync(full) : readFileSync(full));
  }
  return map;
}

/** Claude Code's version from `<claude> --version`, or a refusal. */
function claudeVersion(claude: string): string {
  const r = spawnSync(claude, ["--version"], { encoding: "utf8", timeout: 30_000 });
  const first = (r.stdout ?? "").split("\n")[0] ?? "";
  const version = /^v?(\d+\.\d+\.\d+[\w.+-]*)(\s|$)/.exec(first.trim())?.[1];
  if (r.error || r.status !== 0 || version === undefined) {
    throw new Refused(`cannot read Claude Code's version from ${claude} --version`);
  }
  return version;
}

/** Builds the replica in `out`, which exists and is empty. Returns the start commit. */
function build(folder: string, o: PrepareOptions, out: string, scratch: string): string {
  const report = validateBenchmark(folder, o.repo);
  const b = report.benchmark;
  if (!b || report.problems.length > 0) {
    const shown = report.problems
      .slice(0, 5)
      .map((p) => `${p.file}: ${p.field ?? ""} ${p.message}`);
    throw new Refused(`the benchmark does not validate:\n  ${shown.join("\n  ")}`);
  }
  const versions = { sprintloop: packageVersion(), claude_code: claudeVersion(o.claude) };
  const first = b.stories[0];
  const story = parseFrontMatter(readFileSync(join(folder, first?.file ?? ""), "utf8"));
  const epic = String((story.data as { epic: unknown }).epic);

  // The pinned tree, checked out from a bare clone that never reaches the replica.
  const ws = join(out, "workspace");
  const harness = join(out, "harness.git");
  mkdirSync(ws);
  const url = b.repository.url;
  const source = o.repo ?? (isRemote(url) ? url : resolve(folder, url));
  const clone = join(scratch, "pinned.git");
  run(["clone", "--bare", "--quiet", "--", source, clone]);
  run(["--git-dir", clone, "--work-tree", ws, "read-tree", `${b.repository.commit}^{tree}`]);
  run(["--git-dir", clone, "--work-tree", ws, "checkout-index", "--all"]);

  if (b.setup !== undefined) {
    // Third-party install scripts get only a few variables, never the host's tokens or keys.
    const keep = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL"].filter((k) => process.env[k]);
    const env = { ...Object.fromEntries(keep.map((k) => [k, process.env[k] ?? ""])), CI: "1" };
    const r = spawnSync("sh", ["-c", b.setup], { cwd: ws, env, stdio: ["ignore", 2, 2] });
    if (r.status !== 0)
      throw new Refused(`the setup command failed (exit ${r.status ?? r.signal})`);
  }
  // The workspace's .git and .sprint/ are the harness's: the tree or the setup must not hold them.
  for (const name of [".git", ".sprint"]) {
    if (lstatSync(join(ws, name), { throwIfNoEntry: false })) {
      throw new Refused(`the pinned tree or the setup made ${name} in the workspace`);
    }
  }

  // harness.git, with the workspace as its work tree, holds the single root commit.
  run(["init", "--quiet", "--bare", "--template=", "--initial-branch=main", harness]);
  for (const [key, value] of [
    ["core.bare", "false"],
    ["core.worktree", ws],
    ["core.logAllRefUpdates", "false"],
  ] as const) {
    run(["--git-dir", harness, "config", key, value]);
  }
  const h = ["--git-dir", harness, "--work-tree", ws];
  run([...h, "add", "--all"]);
  const message = `Pinned tree of ${b.id} at ${b.repository.commit} after the setup`;
  run([...h, "commit", "--quiet", "--no-verify", "-m", message], IDENTITY);
  const start = run([...h, "rev-parse", "HEAD"]).trim();

  // The files git ignores (the dependencies) stay in the workspace, and a copy goes to deps.
  const deps = join(out, "deps");
  mkdirSync(deps);
  const ignored = run([...h, "ls-files", "-z", "--others", "--ignored", "--exclude-standard"]);
  for (const path of ignored.split("\0").filter((p) => p !== "")) {
    const from = join(ws, path);
    const to = join(deps, path);
    mkdirSync(dirname(to), { recursive: true });
    if (lstatSync(from).isSymbolicLink()) symlinkSync(readlinkSync(from), to);
    else copyFileSync(from, to);
  }

  const governance = join(out, "governance");
  writeGovernance(governance, {
    condition: o.condition,
    id: b.id,
    epic,
    visibleFolder: b.visible_folder,
    node: process.execPath,
    cli: realpathSync(fileURLToPath(new URL("../cli.js", import.meta.url))),
  });
  if (o.condition !== "baseline")
    cpSync(join(governance, "sprint"), join(ws, ".sprint"), { recursive: true });

  // The workspace's own .git holds only the objects reachable from the root commit.
  run(["init", "--quiet", "--template=", "--initial-branch=main", ws]);
  const w = ["--git-dir", join(ws, ".git"), "--work-tree", ws];
  run([...w, "config", "core.logAllRefUpdates", "false"]);
  run([...w, "fetch", "--quiet", "--no-tags", "--update-head-ok", harness, "main:refs/heads/main"]);
  rmSync(join(ws, ".git", "FETCH_HEAD"), { force: true });
  run([...w, "read-tree", "HEAD"]);

  refuseHoldouts(folder, b.stories, out, [join(ws, ".git"), harness], start.length);
  for (const path of walk(governance)) {
    const full = join(governance, path);
    chmodSync(full, path.endsWith(".sh") ? 0o555 : 0o444);
  }
  const record = {
    schema_version: 1,
    benchmark: { id: b.id, commit: b.repository.commit },
    condition: o.condition,
    replica: Number(o.replica),
    versions,
    start_commit: start,
    prepared_at: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    hashes: {
      workspace: hashTree(ws, [".git"]),
      deps: hashTree(deps),
      governance: hashTree(governance),
    },
    image_digest: null,
  };
  const checked = prepareSchema.safeParse(record);
  if (!checked.success)
    throw new Refused(`prepare.json does not validate: ${checked.error.message}`);
  writeFileSync(join(out, "prepare.json"), `${JSON.stringify(record, null, 2)}\n`);
  return start;
}

/** Refuses a replica where a holdout file's bytes are a file or a git object. */
function refuseHoldouts(
  folder: string,
  stories: { holdout: string[] }[],
  out: string,
  gitDirs: string[],
  idLength: number,
) {
  const sums = new Map<string, string>();
  const ids = new Map<string, string>();
  for (const path of stories.flatMap((s) => s.holdout)) {
    const bytes = readFileSync(join(folder, path));
    sums.set(sha256(bytes), path);
    ids.set(blobId(bytes, idLength), path);
  }
  for (const part of ["workspace", "deps", "governance"]) {
    const hashes = hashTree(join(out, part), part === "workspace" ? [".git"] : []);
    for (const [path, sum] of Object.entries(hashes)) {
      const holdout = sums.get(sum);
      if (holdout)
        throw new Refused(`${part}/${path} has the bytes of the holdout file ${holdout}`);
    }
  }
  for (const dir of gitDirs) {
    const all = run([
      "--git-dir",
      dir,
      "cat-file",
      "--batch-all-objects",
      "--batch-check=%(objectname)",
    ]);
    for (const id of all.split("\n")) {
      const holdout = ids.get(id);
      if (holdout) throw new Refused(`${dir} holds the bytes of the holdout file ${holdout}`);
    }
  }
}

/** Prepares one replica; on any failure, removes everything it made and returns 1. */
export function prepareCommand(folder: string, o: PrepareOptions): number {
  const fail = (message: string) => {
    console.error(`✗ spl bench prepare: ${message}`);
    return 1;
  };
  if (!CONDITIONS.includes(o.condition)) {
    return fail(`unknown condition "${o.condition}" (one of ${CONDITIONS.join(", ")})`);
  }
  if (!/^[1-9]\d*$/.test(o.replica))
    return fail(`--replica must be a whole number from 1, not ${o.replica}`);
  const out = resolve(o.out);
  const stat = lstatSync(out, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || readdirSync(out).length > 0)) {
    return fail(`${out} must not exist, or be an empty folder`);
  }
  if (!stat) mkdirSync(out);
  const scratch = mkdtempSync(join(tmpdir(), "spl-prepare-"));
  try {
    const start = build(resolve(folder), o, out, scratch);
    console.log(`Prepared ${out}: ${o.condition}, replica ${o.replica}, start commit ${start}`);
    return 0;
  } catch (err) {
    if (!stat) rmSync(out, { recursive: true, force: true });
    else
      for (const name of readdirSync(out))
        rmSync(join(out, name), { recursive: true, force: true });
    return fail(err instanceof Refused ? err.message : `failed: ${(err as Error).message}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
