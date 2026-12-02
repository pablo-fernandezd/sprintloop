import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Command } from "commander";

/** The `.sprint/` template, shipped in the npm package next to `dist/`. */
export const TEMPLATE_DIR = fileURLToPath(new URL("../../../templates/sprint/", import.meta.url));

export interface InitEntry {
  /** Path relative to the project root, with forward slashes, such as `.sprint/epics/E1.md`. */
  path: string;
  kind: "dir" | "file";
  /** Absolute path of the template file to copy (files only). */
  source?: string;
}

export interface InitOptions {
  dir: string;
  dryRun?: boolean;
}

/** Everything `spl init` creates, parents before children, in a stable order. */
export function planInit(templateDir: string = TEMPLATE_DIR): InitEntry[] {
  const entries: InitEntry[] = [{ path: ".sprint", kind: "dir" }];
  const walk = (dir: string, rel: string) => {
    const names = readdirSync(dir).sort();
    for (const name of names) {
      const source = join(dir, name);
      const path = `${rel}/${name}`;
      if (statSync(source).isDirectory()) {
        entries.push({ path, kind: "dir" });
        walk(source, path);
      } else {
        entries.push({ path, kind: "file", source });
      }
    }
  };
  walk(templateDir, ".sprint");
  return entries;
}

/** True when anything, even a broken symlink, already sits at `path`. */
function occupied(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

const shown = (entry: InitEntry) => (entry.kind === "dir" ? `${entry.path}/` : entry.path);

/** Scaffolds `.sprint/` under `options.dir` and returns the exit code. */
export function init(options: InitOptions, plan: () => InitEntry[] = planInit): number {
  const root = resolve(options.dir);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    console.error(`${options.dir} is not a directory. spl init changed nothing.`);
    return 1;
  }
  const sprintDir = join(root, ".sprint");
  if (occupied(sprintDir)) {
    console.error(
      `.sprint already exists in ${root}, so spl init changed nothing. ` +
        "Run spl validate to check it, or remove it to start over.",
    );
    return 1;
  }

  const entries = plan();
  if (options.dryRun) {
    console.log(`Dry run: spl init would create in ${root}:`);
    for (const entry of entries) console.log(`  ${shown(entry)}`);
    return 0;
  }

  try {
    // Not recursive: if another process created .sprint since the check, this fails.
    mkdirSync(sprintDir);
  } catch (err) {
    console.error(`Cannot create .sprint in ${root}: ${(err as Error).message}`);
    return 1;
  }
  try {
    for (const entry of entries.slice(1)) {
      const target = join(root, entry.path);
      if (entry.kind === "dir") mkdirSync(target);
      else if (entry.source) copyFileSync(entry.source, target);
    }
  } catch (err) {
    // Only this run created .sprint, so removing it leaves the repository as it was.
    rmSync(sprintDir, { recursive: true, force: true });
    console.error(`spl init failed and changed nothing: ${(err as Error).message}`);
    return 1;
  }
  for (const entry of entries) console.log(`created ${shown(entry)}`);
  console.log("\nNext: edit the sample epic and story, then run spl validate.");
  return 0;
}

export function registerInit(program: Command): void {
  program
    .command("init")
    .description("create .sprint/ with the default workflow, a sample epic and a sample story")
    .option("-d, --dir <path>", "project root to create .sprint/ in", ".")
    .option("--dry-run", "print the files it would create and write nothing")
    .action((options: InitOptions) => {
      process.exitCode = init(options);
    });
}
