import { execFileSync } from "node:child_process";
import type { Command } from "commander";
import type { SprintProject } from "../model/load.js";
import type { GitHubClient } from "../sync/github/client.js";
import { formatProblem } from "./validate.js";

interface SyncCliOptions {
  dir: string;
  repo?: string;
  dryRun?: boolean;
}

interface PullCliOptions extends SyncCliOptions {
  confirm: string[];
}

/**
 * Replaces control characters (escape sequences included), format characters and the U+2028 and
 * U+2029 separators, so that no text drives the terminal or hides in it. Line feeds stay.
 */
export const printable = (text: string) => text.replace(/(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");

/** `owner/name` from an `origin` remote on `host` (https, ssh or scp-like); never echoes it. */
export function repoFromRemote(remote: string, host: string): string {
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.*)$/.exec(remote.trim());
  const url = scp ? null : URL.parse(remote.trim());
  const ok = scp || (url && /^(https?|ssh|git):$/.test(url.protocol));
  const at = scp ? scp[1] : url?.hostname;
  const path = ((scp ? scp[2] : url?.pathname) ?? "").replace(/^\/+|\/+$|\.git$/g, "");
  if (!ok || at?.toLowerCase() !== host.toLowerCase() || path.split("/").length !== 2) {
    throw new Error(`the origin remote is not an owner/name repository on ${host}; use --repo`);
  }
  return path;
}

function originRepo(dir: string, host: string): string {
  let url: string;
  try {
    url = execFileSync("git", ["-C", dir, "remote", "get-url", "origin"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    throw new Error("no --repo given and the project has no origin remote");
  }
  return repoFromRemote(url, host);
}

type Run = (
  project: SprintProject,
  client: GitHubClient,
  done: string[],
  server: string,
) => Promise<number>;

/** Checks the token and the project, connects to GitHub and runs `run`; every error fails closed. */
async function withGitHub(name: string, options: SyncCliOptions, run: Run): Promise<number> {
  const { loadProject } = await import("../model/load.js");
  const { crossCheck } = await import("../model/validate.js");
  const { checkBaseUrl, checkRepo, GitHubClient } = await import("../sync/github/client.js");
  const token = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "").trim();
  if (!token) {
    console.error("No GitHub token: set GITHUB_TOKEN or GH_TOKEN.");
    return 1;
  }
  if (!/^[\x21-\x7e]{20,}$/.test(token)) {
    console.error("The GitHub token is not valid: printable characters only, at least 20.");
    return 1;
  }
  const project = loadProject(options.dir);
  const problems = [...project.problems, ...crossCheck(project)];
  if (problems.length > 0) {
    for (const p of problems) console.error(printable(formatProblem(p)));
    console.error("\nFix the problems reported by `spl validate` before syncing.");
    return 1;
  }
  const done: string[] = [];
  let client: GitHubClient | undefined;
  try {
    const base = checkBaseUrl(process.env.GITHUB_API_URL || "https://api.github.com");
    const server = checkBaseUrl(process.env.GITHUB_SERVER_URL || "https://github.com");
    const host = new URL(server).hostname;
    client = new GitHubClient(
      base,
      token,
      checkRepo(options.repo ?? originRepo(options.dir, host)),
    );
    return await run(project, client, done, server);
  } catch (err) {
    const message = `spl sync ${name} stopped: ${(err as Error).message}`;
    console.error(printable(client ? client.mask(message) : message.split(token).join("***")));
    console.error(
      done.length > 0
        ? `Writes made before the failure:\n${done.map((d) => `  ${printable(d)}`).join("\n")}`
        : "No write was made.",
    );
    return 1;
  }
}

/** Runs `spl sync push` and returns the exit code. */
export async function syncPush(options: SyncCliOptions): Promise<number> {
  const { pushProject } = await import("../sync/github/push.js");
  return withGitHub("push", options, async (project, client, done, server) => {
    await pushProject(project, {
      client,
      server,
      dryRun: options.dryRun === true,
      log: (line) => console.log(printable(line)),
      done,
    });
    return 0;
  });
}

/** Runs `spl sync pull` and returns the exit code; see S-016 for the rules. */
export async function syncPull(ids: string[], options: PullCliOptions): Promise<number> {
  const { MERGED, planPull } = await import("../sync/github/pull.js");
  const { checkProjectFile } = await import("../sync/github/writeback.js");
  const { loadWorkflow } = await import("../workflow/workflow.js");
  const { move } = await import("./move.js");
  return withGitHub("pull", options, async (project, client, done) => {
    const unknown = ids.filter((id) => !project.stories.some((s) => s.id === id));
    if (unknown.length > 0) throw new Error(`unknown stories: ${unknown.join(", ")}`);
    for (const story of project.stories) checkProjectFile(story.file, project.root);
    const workflow = loadWorkflow(options.dir);
    const plan = await planPull(
      project,
      workflow,
      client,
      ids.length > 0 ? new Set(ids) : undefined,
    );
    const say = (line: string) => console.log(printable(line));
    for (const line of [...plan.notMerged, ...plan.forbidden]) say(line);
    let code = plan.forbidden.length > 0 ? 1 : 0;
    if (plan.moves.length === 0) say("Nothing to move to merged.");
    for (const m of plan.moves) {
      if (options.dryRun) {
        const open = m.gates.filter((g) => !options.confirm.includes(g));
        const gates = `gates: ${m.gates.join(", ") || "none"}`;
        say(
          `[dry run] ${m.line}; ${gates}${open.length ? `; not confirmed: ${open.join(", ")}` : ""}`,
        );
        continue;
      }
      say(m.line);
      checkProjectFile(m.story.file, project.root);
      const moved = await move(m.story.id, MERGED, { dir: options.dir, confirm: options.confirm });
      if (moved === 0) done.push(`${m.story.id} -> ${MERGED} in ${m.story.file}`);
      else code = 1;
    }
    return code;
  });
}

export function registerSync(program: Command): void {
  const sync = program
    .command("sync")
    .description("mirror .sprint/ to GitHub Issues, and pull merges back");
  sync
    .command("push")
    .description(
      "create or update an issue per epic and story, with labels, milestones and sub-issues",
    )
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .option("--repo <owner/name>", "GitHub repository (default: the origin remote)")
    .option("--dry-run", "print the planned API calls and change nothing")
    .action(async (options: SyncCliOptions) => {
      process.exitCode = await syncPush(options);
    });
  sync
    .command("pull")
    .description(
      "move stories whose issue a merged pull request closed to merged, through spl move",
    )
    .argument("[stories...]", "story ids to consider (default: every story)")
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .option("--repo <owner/name>", "GitHub repository (default: the origin remote)")
    .option(
      "--confirm <gate>",
      "attest a manual gate of the move, as in spl move (repeatable)",
      collect,
      [],
    )
    .option("--dry-run", "print the moves it would make and change nothing")
    .action(async (ids: string[], options: PullCliOptions) => {
      process.exitCode = await syncPull(ids, options);
    });
}

const collect = (value: string, previous: string[]) => [...previous, value];
