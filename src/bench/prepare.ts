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
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFrontMatter } from "../model/frontmatter.js";
import { packageVersion } from "../version.js";
import { type Dep, eachDep, head, kindMatches, remove } from "./checkout.js";
import {
  atAbort,
  type ContainerRun,
  containerName,
  containerUser,
  guardSignals,
  IMAGE_CLI,
  IMAGE_NODE,
  imageId,
  makeNetwork,
  removeNetwork,
  runApart,
  runOnce,
  settleSignals,
} from "./container.js";
import { ROWS, writeGovernance } from "./governance.js";
import { CONDITIONS, prepareSchema } from "./records.js";
import { absolutePath, blobId, git, isRemote } from "./tree.js";
import { validateBenchmark } from "./validate.js";

export interface PrepareOptions {
  condition: string;
  replica: string;
  /** The most review rounds of each story (S-031), under a condition that has them. */
  reviewRounds?: string;
  out: string;
  repo?: string;
  claude?: string;
  /** The agent's image (S-030): the setup runs in it, and its ID is recorded. */
  container?: string;
}

/** Why prepare stops; `list` holds the problems said below the message. */
class Refused extends Error {
  constructor(
    message: string,
    readonly list: string[] = [],
  ) {
    super(message);
  }
}

/** `text` with its control and format characters (or all that match `unsafe`) as escapes. */
const escaped = (text: string, unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu) =>
  text.replace(unsafe, (c) => {
    const code = (c.codePointAt(0) ?? 0).toString(16);
    return code.length > 2 ? `\\u{${code}}` : `\\x${code.padStart(2, "0")}`;
  });

/** The root commit's fixed identity and date: the same tree gives the same start commit. */
export const IDENTITY = {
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
  if (r.status !== 0)
    throw new Refused(
      `git ${args.join(" ")} failed: ${r.stderr.trim().replace(/\s*\n\s*/g, "; ")}`,
    );
  return r.stdout;
}

export const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/** Relative paths of the files and symlinks under `dir`, never following a link. */
export function walk(dir: string, skip: string[] = [], rel = ""): string[] {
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
export function hashTree(dir: string, skip: string[] = []): Record<string, string> {
  const map: Record<string, string> = {};
  for (const path of walk(dir, skip)) {
    const full = join(dir, path);
    map[path] = sha256(lstatSync(full).isSymbolicLink() ? readlinkSync(full) : readFileSync(full));
  }
  return map;
}

/**
 * Refuses an `out` inside the benchmark folder or the repository's source, or below a folder
 * that holds a `prepare.json` or a `.sprint/` (another replica, or a Sprintloop project).
 */
function checkOut(out: string, roots: string[]): void {
  const real = realpathSync(out);
  for (const root of roots) {
    if (isRemote(root) || !lstatSync(root, { throwIfNoEntry: false })) continue;
    const rel = relative(realpathSync(root), real);
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
      throw new Refused(`--out must not be inside ${root}`);
    }
  }
  for (let dir = dirname(real); ; dir = dirname(dir)) {
    for (const name of ["prepare.json", ".sprint"]) {
      if (lstatSync(join(dir, name), { throwIfNoEntry: false })) {
        throw new Refused(`--out must not be below ${dir}, which holds ${name}`);
      }
    }
    if (dirname(dir) === dir) break;
  }
}

/**
 * `dir` and every folder below it, parents first, never following a link. Refuses a name that is
 * not UTF-8: read as text, it would name another file, or none.
 */
function folders(dir: string): string[] {
  const found = [dir];
  for (const bytes of readdirSync(dir, { encoding: "buffer" })) {
    const path = join(dir, bytes.toString());
    if (!Buffer.from(bytes.toString()).equals(bytes)) {
      const shown = escaped(bytes.toString("latin1"), /[^ -~]/g);
      throw new Refused(`the pinned tree or the setup left a name that is not UTF-8: ${shown}`);
    }
    if (lstatSync(path).isDirectory()) found.push(...folders(path));
  }
  return found;
}

/** Removes what `dir` holds, whatever its names (read as bytes) and its folders' modes. */
function empty(dir: Buffer): void {
  const stat = lstatSync(dir);
  if (!stat.isDirectory()) throw new Error("it is not a folder"); // chmod would follow a link
  chmodSync(dir, stat.mode | 0o700);
  for (const e of readdirSync(dir, { withFileTypes: true, encoding: "buffer" })) {
    const path = Buffer.concat([dir, Buffer.from("/"), e.name]);
    if (e.isDirectory()) empty(path);
    rmSync(path, { recursive: true, force: true });
  }
}

/**
 * After the setup, `out` holds only the workspace, which holds no `.git` or `.sprint` at any
 * depth (they are the harness's) and no symlink that is absolute or leaves the workspace.
 */
function checkWorkspace(out: string, ws: string): void {
  const entries = readdirSync(out);
  if (entries.length !== 1 || entries[0] !== "workspace") {
    throw new Refused(`the setup wrote outside the workspace: ${entries.join(", ")}`);
  }
  for (const dir of folders(ws)) {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const shown = relative(ws, path);
      if (name === ".git" || (name === ".sprint" && dir === ws)) {
        throw new Refused(`the pinned tree or the setup made ${shown} in the workspace`);
      }
      if (!lstatSync(path).isSymbolicLink()) continue;
      const target = readlinkSync(path);
      // The kernel's resolution: the JS realpathSync collapses "link/.." as text.
      let real = resolve(realpathSync.native(dir), target);
      try {
        real = realpathSync.native(path);
      } catch {} // a dangling link: its text, from the real folder
      const inside = relative(realpathSync.native(ws), real);
      const normal = normalize(target) === target; // so no "link/.." is judged as text (#118)
      if (isAbsolute(target) || !normal || inside.startsWith("..") || isAbsolute(inside)) {
        throw new Refused(`${shown} links outside the workspace (${target})`);
      }
    }
  }
}

/** The version that `<command> --version` prints first, or a refusal. */
function version(r: ReturnType<typeof spawnSync>, command: string): string {
  const first = String(r.stdout ?? "").split("\n")[0] ?? "";
  const found = /^v?(\d+\.\d+\.\d+[\w.+-]*)(\s|$)/.exec(first.trim())?.[1];
  if (r.error || r.status !== 0 || found === undefined) {
    throw new Refused(`cannot read the version from ${command} --version`);
  }
  return found;
}

type Image = { id: string; user: string };

/** A container of the image: no mount but `binds`, the passed variables by name. */
function inImage(image: Image, command: string[], more: Partial<ContainerRun> = {}): ContainerRun {
  const what = command[0] === "sh" ? "setup" : "version";
  return {
    ...{ name: containerName(what), user: image.user, binds: [], workdir: "/tmp" },
    network: { name: "none" }, // the version runs need no network; the setup gets its own
    ...{ env: { HOME: "/tmp", TMPDIR: "/tmp" }, byName: [], image: image.id, command },
    ...more,
  };
}

/**
 * Runs `use` with a network of the setup's own, open for the install and shared with no other
 * container (S-038 AC3), and removes it afterwards, on a failure and on a signal too.
 */
async function inNetwork(use: (n: { name: string }) => Promise<number | null>) {
  const name = `${containerName("setup")}-net`;
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    removeNetwork(name);
  };
  makeNetwork(name, false);
  atAbort(remove);
  let status: number | null;
  try {
    status = await use({ name });
  } catch (err) {
    try {
      remove();
    } catch {} // the first failure is the one to report
    throw err;
  }
  remove(); // throws, and prepare fails, when the network is left
  return { status, signal: null };
}

/** Sprintloop's and Claude Code's versions, from the image under --container. */
function versions(o: PrepareOptions, image: Image | undefined) {
  if (!image) {
    const claude = o.claude ?? "claude";
    const r = spawnSync(claude, ["--version"], { encoding: "utf8", timeout: 30_000 });
    return { sprintloop: packageVersion(), claude_code: version(r, claude) };
  }
  const of = (cmd: string) => version(runOnce(inImage(image, [cmd, "--version"]), true), cmd);
  return { sprintloop: of("spl"), claude_code: of("claude") };
}

/** Builds the replica in `out`, which exists and is empty. Returns the start commit. */
async function build(folder: string, o: PrepareOptions, out: string, scratch: string) {
  const report = validateBenchmark(folder, o.repo);
  const b = report.benchmark;
  if (!b || report.problems.length > 0) {
    const shown = report.problems
      .slice(0, 5)
      .map((p) => `${p.file}: ${p.field ?? ""} ${p.message}`);
    throw new Refused("the benchmark does not validate:", shown);
  }
  let image: Image | undefined;
  if (o.container !== undefined) {
    if (o.claude !== undefined) throw new Refused("--claude does not apply with --container");
    image = { id: imageId(o.container), user: containerUser() };
    guardSignals();
  }
  const recorded = versions(o, image);
  const first = b.stories[0];
  const story = parseFrontMatter(readFileSync(join(folder, first?.file ?? ""), "utf8"));
  const epic = String((story.data as { epic: unknown }).epic);

  const url = b.repository.url;
  const source = o.repo ?? (isRemote(url) ? url : resolve(folder, url));
  checkOut(out, [folder, source]);

  // The pinned tree, checked out from a bare clone that never reaches the replica.
  const ws = join(out, "workspace");
  const harness = join(out, "harness.git");
  mkdirSync(ws);
  const clone = join(scratch, "pinned.git");
  run(["clone", "--bare", "--template=", "--quiet", "--", source, clone]);
  run(["--git-dir", clone, "--work-tree", ws, "read-tree", `${b.repository.commit}^{tree}`]);
  run(["--git-dir", clone, "--work-tree", ws, "checkout-index", "--all"]);
  const pinned = run(["--git-dir", clone, "ls-files", "-z"])
    .split("\0")
    .filter((p) => p !== "");
  rmSync(clone, { recursive: true, force: true }); // the setup must not read the history

  if (b.setup !== undefined) {
    // Third-party install scripts get only a few variables, never the host's tokens or keys,
    // and a temporary folder of their own.
    const proxy = ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"].flatMap((k) => [k, k.toLowerCase()]);
    const keep = ["PATH", "HOME", "LANG", "LC_ALL", ...proxy].filter((k) => process.env[k]);
    const tmp = join(scratch, "setup-tmp");
    mkdirSync(tmp);
    const env = {
      ...Object.fromEntries(keep.map((k) => [k, process.env[k] ?? ""])),
      TMPDIR: tmp,
      CI: "1",
    };
    // In the image, only the workspace is mounted; the network stays open for the install.
    const byName = keep.filter((k) => k !== "PATH" && k !== "HOME");
    const binds = [{ path: ws }];
    const more = { binds, workdir: ws, byName, env: { CI: "1", HOME: "/tmp", TMPDIR: "/tmp" } };
    // In a client of its own process group, which a signal to prepare kills (#130 R2-2).
    const setup = b.setup;
    const r = image
      ? await inNetwork((network) =>
          runApart(inImage(image, ["sh", "-c", setup], { ...more, network })),
        )
      : spawnSync("sh", ["-c", b.setup], { cwd: ws, env, stdio: ["ignore", 2, 2] });
    if (r.status !== 0)
      throw new Refused(`the setup command failed (exit ${r.status ?? r.signal})`);
  }
  // No setuid or setgid bit the setup left reaches the host's copies (GNU, follows no link).
  spawnSync("chmod", ["-R", "ug-s", "--", ws]);
  checkWorkspace(out, ws);

  // harness.git, with the workspace as its work tree, holds the single root commit.
  mkdirSync(harness);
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
  // Files of the pinned tree stay tracked even where an ignore rule matches them.
  // Only what is still not a folder: a pinned file turned into one must not pull its content in.
  const kept = pinned.filter((p) => {
    const stat = lstatSync(join(ws, p), { throwIfNoEntry: false });
    return stat !== undefined && !stat.isDirectory();
  });
  if (kept.length > 0) {
    const list = join(scratch, "pinned-paths");
    writeFileSync(list, kept.join("\0"), { flag: "wx" }); // never through a planted link
    const add = ["add", "--force", `--pathspec-from-file=${list}`, "--pathspec-file-nul"];
    run([...h, ...add], { GIT_LITERAL_PATHSPECS: "1" });
  }
  const message = "Pinned tree after the setup";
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
    const link = lstatSync(from).isSymbolicLink() ? readlinkSync(from) : undefined;
    if (link !== undefined) symlinkSync(link, to);
    else copyFileSync(from, to);
  }
  // Every link stays inside deps once copied, and no file could pass for one (S-051).
  const kinds: [string, Dep][] = [];
  eachDep(deps, (path, dep) => {
    if (dep !== "dir") kinds.push([path, head(dep)]);
  });
  const tops = new Set(kinds.map(([path]) => path.split("/")[0] ?? ""));
  for (const [path, dep] of kinds) {
    if (!kindMatches(deps, path, dep, tops))
      throw new Refused(
        `deps/${path} ${dep && "link" in dep ? `would link outside deps (${dep.link})` : "is not a regular file of the setup, or reads as a link inside deps"}`,
      );
  }

  const governance = join(out, "governance");
  mkdirSync(governance);
  writeGovernance(governance, {
    condition: o.condition,
    id: b.id,
    epic,
    visibleFolder: b.visible_folder,
    node: image ? IMAGE_NODE : process.execPath,
    cli: image ? IMAGE_CLI : realpathSync(fileURLToPath(new URL("../cli.js", import.meta.url))),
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
    chmodSync(join(governance, path), path.endsWith(".sh") ? 0o555 : 0o444);
  }
  for (const path of folders(governance).reverse()) chmodSync(path, 0o555);
  const record = {
    schema_version: 1,
    benchmark: { id: b.id, commit: b.repository.commit },
    condition: o.condition,
    replica: Number(o.replica),
    versions: recorded,
    start_commit: start,
    prepared_at: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    hashes: {
      workspace: hashTree(ws, [".git"]),
      deps: hashTree(deps),
      governance: hashTree(governance),
    },
    image_digest: image?.id ?? null,
    // Only when given: S-027's prepare.json has no such field, and reads as 0 (S-031).
    ...(o.reviewRounds === undefined ? {} : { review_rounds: Number(o.reviewRounds) }),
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
  stories: { holdout: string[]; reference?: string | undefined }[],
  out: string,
  gitDirs: string[],
  idLength: number,
) {
  const sums = new Map<string, string>();
  const ids = new Map<string, string>();
  for (const path of stories.flatMap((s) => [
    ...s.holdout,
    ...(s.reference ? [s.reference] : []),
  ])) {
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
export async function prepareCommand(folder: string, o: PrepareOptions): Promise<number> {
  const fail = (message: string, list: string[] = []) => {
    // One line for the message, whatever names it holds; the list keeps its line breaks, indented.
    const below = list.flatMap((p) => p.split("\n").map((line) => `  ${line}`));
    const lines = [message, ...below].map((line) => escaped(line));
    console.error(`✗ spl bench prepare: ${lines.join("\n")}`);
    return 1;
  };
  if (!CONDITIONS.includes(o.condition)) {
    return fail(`unknown condition "${o.condition}" (one of ${CONDITIONS.join(", ")})`);
  }
  if (!/^[1-9]\d*$/.test(o.replica))
    return fail(`--replica must be a whole number from 1, not ${o.replica}`);
  const rounds = o.reviewRounds ?? "0";
  if (!/^\d{1,3}$/.test(rounds) || Number(rounds) > 100)
    return fail(`--review-rounds must be a whole number from 0 to 100, not ${rounds}`);
  if (Number(rounds) > 0 && !ROWS[o.condition]?.review)
    return fail(`the condition ${o.condition} has no review rounds: --review-rounds must be 0`);
  // Relative PATH entries would find a program the setup left in the workspace (#130 R2-3).
  process.env.PATH = absolutePath(process.env.PATH);
  const out = resolve(o.out);
  const stat = lstatSync(out, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || readdirSync(out).length > 0)) {
    return fail(`${out} must not exist, or be an empty folder`);
  }
  let scratch: string;
  try {
    scratch = mkdtempSync(join(tmpdir(), "spl-prepare-"));
  } catch (err) {
    return fail(`cannot make a temporary folder: ${(err as Error).message}`);
  }
  let made: ReturnType<typeof lstatSync>;
  try {
    if (!stat) mkdirSync(out);
    chmodSync(out, 0o700); // other local users never reach what the agent leaves (#130 R2-4)
    made = lstatSync(out);
  } catch (err) {
    rmSync(scratch, { recursive: true, force: true });
    return fail(`cannot make ${out}: ${(err as Error).message}`);
  }
  const undo = () => {
    remove(scratch);
    const now = lstatSync(out, { throwIfNoEntry: false });
    if (now?.dev !== made.dev || now?.ino !== made.ino)
      throw new Error("it is no longer the folder that prepare made or found");
    empty(Buffer.from(out));
    if (!stat) rmdirSync(out);
  };
  atAbort(undo); // a signal under --container leaves nothing either
  try {
    const start = await build(resolve(folder), o, out, scratch);
    await settleSignals(); // a signal received during the last steps undoes the replica
    console.log(`Prepared ${out}: ${o.condition}, replica ${o.replica}, start commit ${start}`);
    return 0;
  } catch (err) {
    let message = err instanceof Refused ? err.message : `failed: ${(err as Error).message}`;
    try {
      undo();
    } catch (left) {
      message += ` (and ${out} cannot be emptied: ${(left as Error).message})`;
    }
    return fail(message, err instanceof Refused ? err.list : []);
  } finally {
    remove(scratch); // whatever the modes the setup left there
  }
}
