import { execFileSync } from "node:child_process";
import type { Command } from "commander";
import { loadProject } from "../model/load.js";
import { crossCheck } from "../model/validate.js";
import { checkBaseUrl, checkRepo, GitHubClient, SyncError } from "../sync/github/client.js";
import { pushProject } from "../sync/github/push.js";
import { formatProblem } from "./validate.js";

interface PushCliOptions {
  dir: string;
  repo?: string;
  dryRun?: boolean;
}

/** Replaces control characters (escape sequences included) so that no text drives the terminal. */
export const printable = (text: string) => text.replace(/[^\P{Cc}\n]/gu, "?");

/** `owner/name` from an `origin` remote on `host` (https, ssh or scp-like); never echoes it. */
export function repoFromRemote(remote: string, host: string): string {
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.*)$/.exec(remote.trim());
  const url = scp ? null : URL.parse(remote.trim());
  const ok = scp || (url && /^(https?|ssh|git):$/.test(url.protocol));
  const at = scp ? scp[1] : url?.hostname;
  const path = ((scp ? scp[2] : url?.pathname) ?? "").replace(/^\/+|\/+$|\.git$/g, "");
  if (!ok || at?.toLowerCase() !== host.toLowerCase() || path.split("/").length !== 2) {
    throw new SyncError(`the origin remote is not an owner/name repository on ${host}; use --repo`);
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
    throw new SyncError("no --repo given and the project has no origin remote");
  }
  return repoFromRemote(url, host);
}

/** Runs `spl sync push` and returns the exit code. */
export async function syncPush(options: PushCliOptions): Promise<number> {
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
    await pushProject(project, {
      client,
      server,
      dryRun: options.dryRun === true,
      log: (line) => console.log(printable(line)),
      done,
    });
    return 0;
  } catch (err) {
    const message = `spl sync push stopped: ${(err as Error).message}`;
    console.error(printable(client ? client.mask(message) : message.split(token).join("***")));
    console.error(
      done.length > 0
        ? `Writes made before the failure:\n${done.map((d) => `  ${printable(d)}`).join("\n")}`
        : "No write was made.",
    );
    return 1;
  }
}

export function registerSync(program: Command): void {
  const sync = program.command("sync").description("mirror .sprint/ to GitHub Issues");
  sync
    .command("push")
    .description(
      "create or update an issue per epic and story, with labels, milestones and sub-issues",
    )
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .option("--repo <owner/name>", "GitHub repository (default: the origin remote)")
    .option("--dry-run", "print the planned API calls and change nothing")
    .action(async (options: PushCliOptions) => {
      process.exitCode = await syncPush(options);
    });
}
