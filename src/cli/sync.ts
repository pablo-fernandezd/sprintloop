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

/** `owner/name` from the URL of the `origin` remote (https, ssh or scp-like). */
export function repoFromRemote(url: string): string {
  const bare = url.trim().replace(/^([a-z+]+:\/\/)[^/@]*@/i, "$1");
  const match = /[:/]([^/:]+)\/([^/]+?)(?:\.git)?\/?$/.exec(bare);
  if (!match) throw new SyncError(`cannot read owner/name from the origin remote ${bare}`);
  return `${match[1]}/${match[2]}`;
}

function originRepo(dir: string): string {
  let url: string;
  try {
    url = execFileSync("git", ["-C", dir, "remote", "get-url", "origin"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    throw new SyncError("no --repo given and the project has no origin remote");
  }
  return repoFromRemote(url);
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
    for (const p of problems) console.error(formatProblem(p));
    console.error("\nFix the problems reported by `spl validate` before syncing.");
    return 1;
  }
  const done: string[] = [];
  let client: GitHubClient | undefined;
  try {
    const base = checkBaseUrl(process.env.GITHUB_API_URL || "https://api.github.com");
    const server = checkBaseUrl(process.env.GITHUB_SERVER_URL || "https://github.com");
    client = new GitHubClient(base, token, checkRepo(options.repo ?? originRepo(options.dir)));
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
