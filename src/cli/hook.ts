import { existsSync, lstatSync, readdirSync, type Stats, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { benchStopProblem } from "../bench/expect.js";
import { branchLockedCheck } from "../gates/dod/branch.js";
import { parseHookInput, readHookInput } from "../hooks/input.js";
import {
  appendLedgerLine,
  type LedgerLine,
  summarizeSubagents,
  summarizeTranscript,
} from "../hooks/ledger/ledger.js";
import { readRoles, roleOf } from "../hooks/model-route/route.js";
import { escaped, launchRoot, ownedProject, quoted, shown, shownEnds } from "../hooks/owner.js";
import { canonical, isProtected, projects, sprintRoots } from "../hooks/protect-oracle/policy.js";
import { type Elsewhere, elsewhere, startFolder, wayBack } from "../hooks/session-checkout.js";
import { type Agent, parseLedgerLine } from "../ledger/schema.js";
import { loadProject } from "../model/load.js";
import type { Roles } from "../model/schema.js";
import { say, warn } from "../security/common.js";
import { checkDod } from "./check.js";

/**
 * The Stop hook's own deadline, well under its 1,800 s hook timeout: Claude Code ignores
 * `onFailure` on Stop, so a hook that times out would let the agent stop. Every DoD command and
 * oracle git call ends by then, and running out of time blocks the stop. Story files that are
 * not regular files are refused; a file swapped for a FIFO between that check and the read can
 * still hang the hook (see Known limits in S-014).
 */
export const STOP_DEADLINE_S = 1700;

/** When a Stop hook that started at `startedMs` must have finished every check. */
export function stopDeadlineMs(startedMs: number): number {
  return startedMs + STOP_DEADLINE_S * 1000;
}

/** The hook's stdin, which must be a JSON object. */
const readInput = async () => parseHookInput(await readHookInput());

/** The input's `cwd`, else the working directory. */
const cwdOf = (input: Record<string, unknown>): string =>
  typeof input.cwd === "string" && input.cwd !== "" ? input.cwd : process.cwd();

/**
 * The projects the hooks share (S-053): the nearest folder holding `.sprint/` at or above the
 * input's `cwd` (else the working directory), then the one at or above `$CLAUDE_PROJECT_DIR`
 * (`anchor`, chosen as before S-053), without repeats and without the fixture projects of the
 * session's own project. The `cwd`'s project is also never one under another project's protected
 * paths, which are read only when every project at and above it belongs to the user (`uid`).
 * `anchor`, which the ownership check exempts, is that project only when it is the root the
 * launcher checked (`SPRINTLOOP_PROJECT_ROOT`, S-063).
 */
export function projectRoots(
  input: Record<string, unknown>,
  uid = process.getuid?.(),
  deadlineMs = stopDeadlineMs(Date.now()),
): { roots: string[]; anchor?: string } {
  const cwd = canonical(cwdOf(input));
  // As before S-053: the anchor is the project found walking up the launch folder as given
  // (canonicalised once found); with none there, there is no anchor and the cwd's project goes
  // through the ownership check.
  const found = givenRoot(input);
  const anchorDir = found === undefined ? cwd : canonical(found);
  const own = sprintRoots(anchorDir)[0];
  if (own !== undefined) requireRegularWorkflow(own, deadlineMs);
  const all = projects(cwd, anchorDir, [], false);
  const given =
    found === undefined ? undefined : sprintRoots(anchorDir).find((r) => all.includes(r));
  const anchor = given !== undefined && given === launchRoot(canonical) ? given : undefined;
  const trusted = (r: string) => sprintRoots(r).every((p) => !foreignProject(p, uid));
  const screened = (r: string) => {
    if (!trusted(r)) return true;
    for (const p of sprintRoots(r)) requireRegularWorkflow(p, deadlineMs);
    try {
      return !isProtected(r);
    } catch (err) {
      throw new Error(unreadable((err as Error).message, r, deadlineMs));
    }
  };
  const near = sprintRoots(cwd).find((r) => all.includes(r) && screened(r));
  const roots = [...new Set([near, given])].filter((r) => r !== undefined);
  return anchor === undefined ? { roots } : { roots, anchor };
}

/** The project at or above `$CLAUDE_PROJECT_DIR` (else the input's `cwd`) as given, unresolved. */
function givenRoot(input: Record<string, unknown>): string | undefined {
  return sprintRoots(resolve(process.env.CLAUDE_PROJECT_DIR || cwdOf(input)))[0];
}

/**
 * Throws when `.sprint/workflow.yaml` exists and is not a regular file, a link followed (a FIFO
 * would hang).
 */
function requireRegularWorkflow(root: string, deadlineMs: number): void {
  const file = join(root, ".sprint", "workflow.yaml");
  const st = statSync(file, { throwIfNoEntry: false });
  if (st === undefined || st.isFile()) return;
  throw new Error(unreadable(`${shown(file)} is not a regular file`, root, deadlineMs));
}

/**
 * Why the Stop hook must not run the commands of `root`: it, or its `.sprint/` (a link and where
 * it leads), belongs to another user than `uid` or is writable by others.
 */
export function foreignProject(root: string, uid = process.getuid?.()): string | undefined {
  if (uid === undefined) return undefined;
  const sprint = join(root, ".sprint");
  for (const [dir, st] of [
    [root, statSync(root)],
    [sprint, lstatSync(sprint)],
    [sprint, statSync(sprint)],
  ] as const) {
    if (st.uid !== uid) return `${shown(dir)} does not belong to the current user`;
    if (st.isDirectory() && st.mode & 0o002) return `${shown(dir)} is writable by other users`;
  }
  return undefined;
}

/**
 * The project at the top of the git checkout that holds `start` (S-085): the first folder at or
 * above it with a `.git` file or folder, when that folder holds an owned `.sprint/`. A folder or a
 * `.git` (a link and where it leads) that neither the user nor root owns is skipped, as in S-063's
 * walks. Git itself is not asked: its answer depends on configuration in the checkout.
 */
function checkoutProject(start: string, uid = process.getuid?.()): string | undefined {
  const ours = (st: Stats) => uid === undefined || st.uid === uid || st.uid === 0;
  const isTop = (dir: string) => {
    const git = join(dir, ".git");
    try {
      const target = statSync(git);
      const kind = target.isFile() || target.isDirectory();
      return kind && [statSync(dir), lstatSync(git), target].every(ours);
    } catch {
      return false; // no `.git`, or one that cannot be followed
    }
  };
  let dir = start;
  while (!isTop(dir)) {
    if (dirname(dir) === dir) return undefined;
    dir = dirname(dir);
  }
  return ownedProject(dir, uid) ? dir : undefined;
}

/** `message`, with the folder of the project at the top of the checkout that it is about. */
const aboutTop = (message: string, top: string) =>
  `${message} (in the project at the top of the cwd's git checkout: ${shown(top)})`;

/**
 * The end of a message about a project where no command may run (S-091): its folder, the two ways
 * out, the agent's and the person's, and the reason, in this order, so that a cut keeps the first.
 */
function waysOut({ folder, reason }: Elsewhere): string {
  const [start, back] = [startFolder(), wayBack()];
  const gone = back === start ? "" : " (the folder where this session started is gone)";
  return (
    `${quoted(shownEnds(folder))}, where the Stop hook runs no command. ` +
    `Go back to ${quoted(escaped(back))}${gone} before you end the turn. Or, if that checkout ` +
    "is the person's own, the person (never the agent) can name its folder in " +
    "SPRINTLOOP_CHECKOUTS, in their own Claude Code settings. " +
    `Reason: ${shownEnds(reason)}.`
  );
}

/** `message`, about a file of the project at `root`, with the ways out when it needs them. */
function unreadable(message: string, root: string, deadlineMs: number): string {
  const other = elsewhere(root, deadlineMs);
  return other === undefined ? message : `${shownEnds(message)}; that is in ${waysOut(other)}`;
}

/**
 * The projects of a Stop hook input and their stories in progress; throws to block the stop.
 * `top` is the project at the top of the `cwd`'s git checkout when it is neither of the others.
 * `blocked` says why the stop is blocked when a story is in progress where no command may run.
 */
export function stopProjects(
  input: Record<string, unknown>,
  uid = process.getuid?.(),
  deadlineMs = stopDeadlineMs(Date.now()),
): { roots: string[]; work: [string, string[]][]; top?: string; blocked?: string } {
  const { roots, anchor } = projectRoots(input, uid, deadlineMs);
  const found = checkoutProject(canonical(cwdOf(input)), uid);
  const top = found === undefined || roots.includes(found) ? undefined : found;
  if (top !== undefined) roots.push(top);
  const work: [string, string[]][] = [];
  let blocked: string | undefined;
  for (const root of roots) {
    // The Definition of Done runs the project's commands: only the user's own beyond the anchor.
    const foreign = root === anchor ? undefined : foreignProject(root, uid);
    const where = root === top ? "the top of the cwd's git checkout" : "the cwd";
    if (foreign) throw new Error(`not running the checks of the project at ${where}: ${foreign}`);
    let stories: string[];
    try {
      stories = storiesInProgress(root);
    } catch (err) {
      const own = (err as Error).message;
      const message = unreadable(own, root, deadlineMs);
      throw new Error(root === top && message === own ? aboutTop(own, root) : message);
    }
    work.push([root, stories]);
    const other = stories.length > 0 ? elsewhere(root, deadlineMs) : undefined;
    if (other !== undefined) blocked ??= `✗ A story is in progress in ${waysOut(other)}`;
  }
  return { roots, work, ...(top && { top }), ...(blocked && { blocked }) };
}

/**
 * Throws unless `.sprint/workflow.yaml` (if present) and every `.md` in `.sprint/stories/` and
 * `.sprint/epics/` is a regular file: opening a FIFO there would hang the hook.
 */
function requireRegularFiles(root: string): void {
  const sprint = join(root, ".sprint");
  const files = [join(sprint, "workflow.yaml")];
  for (const folder of ["stories", "epics", "exceptions"]) {
    const dir = join(sprint, folder);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) if (name.endsWith(".md")) files.push(join(dir, name));
  }
  for (const file of files) {
    if (existsSync(file) && !statSync(file).isFile()) {
      throw new Error(`${shown(file)} is not a regular file`);
    }
  }
}

/** Ids of the stories in progress; throws if a story file cannot be read, since it may be one. */
function storiesInProgress(root: string): string[] {
  requireRegularFiles(root);
  const project = loadProject(root);
  if (project.brokenIds.size > 0) {
    throw new Error(`unreadable story files: ${[...project.brokenIds].map(shown).join(", ")}`);
  }
  return project.stories.filter((s) => s.status === "in_progress").map((s) => s.id);
}

/**
 * Stop: runs the Definition of Done of each story in progress; 2 blocks the stop. `oracle` false
 * (`--no-oracle`) skips the oracle check in each of them.
 */
export async function stopHook(oracle = true): Promise<number> {
  const started = Date.now();
  let work: [string, string[]][];
  let top: string | undefined;
  try {
    const found = stopProjects(await readInput(), undefined, stopDeadlineMs(started));
    if (found.blocked !== undefined) {
      warn(found.blocked);
      return 2;
    }
    const roots = found.roots;
    work = found.work;
    top = found.top;
    // The start folder is the benchmark's workspace: wherever the session stops, it holds the
    // runner's files, and its project is one of those listed above (S-091).
    const start = canonical(startFolder());
    for (const root of new Set([...roots, start])) {
      const bench = benchStopProblem(root);
      if (bench) throw new Error(root === top ? aboutTop(bench, root) : bench);
    }
    if (process.env.SPL_BENCH_EXPECT && !roots.includes(start)) {
      throw new Error("the workspace was no project of the user when the hook listed them");
    }
  } catch (err) {
    warn(`Sprintloop Stop hook failed closed: ${escaped((err as Error).message)}`);
    return 2;
  }
  let code = 0;
  for (const [root, stories] of work) {
    if (await judgeProject(root, stories, stopDeadlineMs(started), oracle)) continue;
    code = 2;
    if (root === top) {
      warn(`✗ That is the project at the top of the cwd's git checkout: ${shown(root)}`);
    }
  }
  return code;
}

/** Whether the project's stories in progress pass every Stop check by `deadlineMs`. */
async function judgeProject(
  root: string,
  stories: string[],
  deadlineMs: number,
  oracle: boolean,
): Promise<boolean> {
  // Other stories' locked files are checked once the Definition of Done passes, so that a
  // failing one reads as it does with `--no-oracle` (S-037).
  if ((await runStopChecks(root, stories, deadlineMs, oracle)) !== 0) return false;
  if (!oracle || stories.length === 0) return true;
  if (Date.now() >= deadlineMs) {
    warn("✗ other stories' locked files were not checked: the Stop hook ran out of time.");
    return false;
  }
  const other = branchLockedCheck(root, stories, deadlineMs);
  for (const line of other.lines) (other.ok ? say : warn)(line);
  return other.ok;
}

/** Runs the DoD of each story, all of it by `deadlineMs`; 2 (block) if any fails or time runs out. */
export async function runStopChecks(
  root: string,
  stories: string[],
  deadlineMs: number,
  oracle = true,
): Promise<number> {
  let code = 0;
  for (const story of stories) {
    if (Date.now() >= deadlineMs) {
      warn(`✗ ${shown(story)}: the Definition of Done did not run, the Stop hook ran out of time.`);
      code = 2;
      continue;
    }
    const options = {
      dir: root,
      timeout: String(STOP_DEADLINE_S),
      stopHook: true,
      deadlineMs,
      oracle,
    };
    if ((await checkDod(story, options)) !== 0) code = 2;
  }
  return code;
}

/** SessionEnd: appends one line to `.sprint/ledger.jsonl`. It cannot block; errors go to stderr. */
export async function sessionEndHook(): Promise<number> {
  try {
    const input = await readInput();
    if (typeof input.session_id !== "string") throw new Error("the hook input has no session_id");
    // The cwd's project first (S-053), else $CLAUDE_PROJECT_DIR's.
    let found: ReturnType<typeof projectRoots>;
    try {
      found = projectRoots(input);
    } catch {
      // A project that cannot be read safely: the root walked up as given, as before S-053,
      // canonicalised and checked again there, so that the line goes to the folder checked.
      const walked = givenRoot(input);
      const real = walked === undefined ? undefined : canonical(walked);
      const given = real !== undefined && ownedProject(real) ? real : undefined;
      const launched = given !== undefined && given === launchRoot(canonical);
      found =
        given === undefined
          ? { roots: [] }
          : { roots: [given], ...(launched && { anchor: given }) };
    }
    const { roots, anchor } = found;
    let root = roots[0];
    if (root === undefined) return 0;
    const inProgress = (dir: string) => {
      try {
        return storiesInProgress(dir);
      } catch {
        return []; // a broken story file: record the session without guessing its story
      }
    };
    // Another user's project is not read; one inside the anchor's with no story in progress
    // does not take the anchor's line either.
    if (root !== anchor && foreignProject(root)) {
      if (anchor === undefined) return 0; // another user's project, and no own one: no line
      root = anchor;
    }
    let stories = inProgress(root);
    if (anchor && root !== anchor && root.startsWith(`${anchor}/`) && stories.length === 0) {
      root = anchor;
      stories = inProgress(root);
    }
    const now = Date.now();
    let summary: ReturnType<typeof summarizeTranscript> | undefined;
    try {
      if (typeof input.transcript_path === "string") {
        summary = summarizeTranscript(input.transcript_path);
      }
    } catch {
      summary = undefined;
    }
    const started = summary?.startedMs;
    const line: LedgerLine = {
      kind: "session",
      session_id: input.session_id,
      story: stories.length === 1 ? (stories[0] as string) : null,
      reason: typeof input.reason === "string" ? input.reason : null,
      ended_at: new Date(now).toISOString(),
      duration_s: started === undefined ? null : Math.max(0, Math.round((now - started) / 1000)),
      tokens: summary?.tokens ?? null,
    };
    const agents = summary && sessionAgents(input.transcript_path as string, root);
    // Agents that do not match the schema are left out rather than losing the session line.
    if (agents !== undefined && parseLedgerLine({ ...line, agents }).ok) line.agents = agents;
    appendLedgerLine(join(root, ".sprint", "ledger.jsonl"), line);
    return 0;
  } catch (err) {
    warn(`Sprintloop ledger hook did not record the session: ${escaped((err as Error).message)}`);
    return 1;
  }
}

/** The session's subagents with their role, tier and effort (S-025); undefined if unreadable. */
function sessionAgents(transcript: string, root: string): Agent[] | undefined {
  let roles: Roles | undefined;
  try {
    roles = readRoles(root);
  } catch {
    roles = undefined; // an invalid workflow: record the agents without a tier or effort
  }
  try {
    return summarizeSubagents(transcript).map((agent) => {
      const role = roleOf(agent.agentType) ?? null;
      const known = role !== null && roles !== undefined;
      const route = known ? roles?.[role as keyof Roles] : undefined;
      return {
        agent_id: agent.agentId,
        agent_type: agent.agentType,
        role,
        tier: known ? (route?.tier ?? "inherit") : null,
        effort: known ? (route?.effort ?? "inherit") : null,
        tokens: agent.tokens,
        models: agent.models,
      };
    });
  } catch {
    return undefined;
  }
}
