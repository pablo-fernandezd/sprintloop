import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { YAMLWarning } from "yaml";
import { benchStopProblem } from "../bench/expect.js";
import { branchLockedCheck } from "../gates/dod/branch.js";
import {
  appendLedgerLine,
  type LedgerLine,
  summarizeSubagents,
  summarizeTranscript,
} from "../hooks/ledger/ledger.js";
import { readRoles, roleOf } from "../hooks/model-route/route.js";
import { escaped, launchRoot, ownedProject, shown } from "../hooks/owner.js";
import { canonical, isProtected, projects, sprintRoots } from "../hooks/protect-oracle/policy.js";
import { type Agent, parseLedgerLine } from "../ledger/schema.js";
import { loadProject } from "../model/load.js";
import type { Roles } from "../model/schema.js";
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
function readInput(): Record<string, unknown> {
  const input = JSON.parse(readFileSync(0, "utf8")) as unknown;
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("the hook input is not a JSON object");
  }
  return input as Record<string, unknown>;
}

/**
 * The projects the hook judges (S-053): the nearest folder holding `.sprint/` at or above the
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
): { roots: string[]; anchor?: string } {
  const at = typeof input.cwd === "string" && input.cwd !== "" ? input.cwd : process.cwd();
  const cwd = canonical(at);
  // As before S-053: the anchor is the project found walking up the launch folder as given
  // (canonicalised once found); with none there, there is no anchor and the cwd's project goes
  // through the ownership check.
  const found = givenRoot(input);
  const anchorDir = found === undefined ? cwd : canonical(found);
  const own = sprintRoots(anchorDir)[0];
  if (own !== undefined) requireRegularWorkflow(own);
  const all = projects(cwd, anchorDir, [], false);
  const given =
    found === undefined ? undefined : sprintRoots(anchorDir).find((r) => all.includes(r));
  const anchor = given !== undefined && given === launchRoot(canonical) ? given : undefined;
  const trusted = (r: string) => sprintRoots(r).every((p) => !foreignProject(p, uid));
  const screened = (r: string) => {
    if (!trusted(r)) return true;
    for (const p of sprintRoots(r)) requireRegularWorkflow(p);
    return !isProtected(r);
  };
  const near = sprintRoots(cwd).find((r) => all.includes(r) && screened(r));
  const roots = [...new Set([near, given])].filter((r) => r !== undefined);
  return anchor === undefined ? { roots } : { roots, anchor };
}

/** The project at or above `$CLAUDE_PROJECT_DIR` (else the input's `cwd`) as given, unresolved. */
function givenRoot(input: Record<string, unknown>): string | undefined {
  const at = typeof input.cwd === "string" && input.cwd !== "" ? input.cwd : process.cwd();
  return sprintRoots(resolve(process.env.CLAUDE_PROJECT_DIR || at))[0];
}

/**
 * Throws when `.sprint/workflow.yaml` exists and is not a regular file, a link followed (a FIFO
 * would hang).
 */
function requireRegularWorkflow(root: string): void {
  const file = join(root, ".sprint", "workflow.yaml");
  const st = statSync(file, { throwIfNoEntry: false });
  if (st !== undefined && !st.isFile()) throw new Error(`${shown(file)} is not a regular file`);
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

/** The projects of a Stop hook input and their stories in progress; throws to block the stop. */
export function stopProjects(
  input: Record<string, unknown>,
  uid = process.getuid?.(),
): { roots: string[]; work: [string, string[]][] } {
  const { roots, anchor } = projectRoots(input, uid);
  const work: [string, string[]][] = [];
  for (const root of roots) {
    // The Definition of Done runs the project's commands: only the user's own beyond the anchor.
    const foreign = root === anchor ? undefined : foreignProject(root, uid);
    if (foreign) throw new Error(`not running the checks of the project at the cwd: ${foreign}`);
    work.push([root, storiesInProgress(root)]);
  }
  return { roots, work };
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
async function stopHook(oracle = true): Promise<number> {
  const started = Date.now();
  let work: [string, string[]][];
  try {
    const found = stopProjects(readInput());
    const roots = found.roots;
    work = found.work;
    for (const root of roots.length > 0 ? roots : [process.cwd()]) {
      const bench = benchStopProblem(root);
      if (bench) throw new Error(bench);
    }
  } catch (err) {
    console.error(`Sprintloop Stop hook failed closed: ${escaped((err as Error).message)}`);
    return 2;
  }
  let code = 0;
  for (const [root, stories] of work) {
    // Other stories' locked files are checked once the Definition of Done passes, so that a
    // failing one reads as it does with `--no-oracle` (S-037).
    if ((await runStopChecks(root, stories, stopDeadlineMs(started), oracle)) !== 0) {
      code = 2;
      continue;
    }
    if (!oracle || stories.length === 0) continue;
    if (Date.now() >= stopDeadlineMs(started)) {
      console.error(
        "✗ other stories' locked files were not checked: the Stop hook ran out of time.",
      );
      code = 2;
      continue;
    }
    const other = branchLockedCheck(root, stories, stopDeadlineMs(started));
    if (other.ok) console.log(other.lines.join("\n"));
    else {
      console.error(other.lines.join("\n"));
      code = 2;
    }
  }
  return code;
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
      console.error(
        `✗ ${shown(story)}: the Definition of Done did not run, the Stop hook ran out of time.`,
      );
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
function sessionEndHook(): number {
  try {
    const input = readInput();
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
    console.error(
      `Sprintloop ledger hook did not record the session: ${escaped((err as Error).message)}`,
    );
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

/**
 * Drops the warnings that `yaml` emits while a hook parses the project's files: they quote the
 * files and are no part of the hook's answer. Every other warning is emitted as before.
 */
function dropYamlWarnings(): void {
  const emit = process.emitWarning as (...args: unknown[]) => void;
  process.emitWarning = (warning: unknown, ...rest: unknown[]) => {
    const yaml =
      warning instanceof YAMLWarning ||
      (typeof warning === "string" && warning.startsWith("Keys with collection values will be "));
    if (!yaml) emit.call(process, warning, ...rest);
  };
}

export function registerHook(program: Command): void {
  const hook = program
    .command("hook")
    .description("run a Claude Code hook of the sprintloop plugin (hook JSON on stdin)")
    .hook("preAction", dropYamlWarnings);
  hook
    .command("pre-tool-use")
    .description("deny edits to the locked test oracle while a story is in progress")
    .action(async () => {
      await import("../hooks/protect-oracle/main.js");
    });
  hook
    .command("post-tool-use")
    .description("block when a locked test or fixture no longer matches HEAD after a tool call")
    .action(async () => {
      const { postToolUse } = await import("../hooks/protect-oracle/state.js");
      const { code, message } = postToolUse(readFileSync(0, "utf8"));
      if (message !== "") console.error(message);
      process.exitCode = code;
    });
  hook
    .command("stop")
    .description("block the stop while the Definition of Done of a story in progress fails")
    .option("--no-oracle", "skip the oracle check (for the evaluation harness only)")
    .action(async (options: { oracle: boolean }) => {
      process.exitCode = await stopHook(options.oracle !== false);
    });
  hook
    .command("session-end")
    .description("append the session's story, duration and tokens to .sprint/ledger.jsonl")
    .action(() => {
      process.exitCode = sessionEndHook();
    });
}
