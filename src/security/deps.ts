// S-043 AC4: the runtime dependencies a pull request adds, removes or changes, from the base's and
// the head's package.json and package-lock.json. A package marked `dev` in the lockfile is not
// runtime.
import { join } from "node:path";
import { CheckError, type CheckResult, isObject, printable, readJson } from "./common.js";

const MANIFEST_KEYS = ["dependencies", "optionalDependencies", "peerDependencies"];

function manifestDeps(dir: string): Map<string, string> {
  const pkg = readJson(join(dir, "package.json"), "package.json");
  const out = new Map<string, string>();
  for (const key of MANIFEST_KEYS) {
    const deps = pkg[key];
    if (deps === undefined) continue;
    if (!isObject(deps)) throw new CheckError(`${dir}/package.json: ${key} is not an object.`);
    for (const [name, spec] of Object.entries(deps)) out.set(`${name} (${key})`, String(spec));
  }
  return out;
}

function runtimePackages(dir: string): Map<string, string> {
  const lock = readJson(join(dir, "package-lock.json"), "package-lock.json");
  if (!isObject(lock.packages) || ![2, 3].includes(Number(lock.lockfileVersion))) {
    throw new CheckError(`${dir}/package-lock.json has no packages (lockfile version 2 or 3).`);
  }
  const out = new Map<string, string>();
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === "") continue;
    if (!isObject(entry))
      throw new CheckError(`${dir}/package-lock.json: ${path} is not an object.`);
    if (entry.dev === true) continue;
    const version = entry.link === true ? `link:${String(entry.resolved)}` : entry.version;
    if (typeof version !== "string")
      throw new CheckError(`${dir}/package-lock.json: ${path} has no version.`);
    // The package's name, with its path when it is nested.
    const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    out.set(path === `node_modules/${name}` ? name : `${name} (${path})`, version);
  }
  return out;
}

function changes(base: Map<string, string>, head: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [k, v] of head) {
    const old = base.get(k);
    if (old === undefined) out.push(`added ${k} ${v}`);
    else if (old !== v) out.push(`changed ${k} ${old} -> ${v}`);
  }
  for (const [k, v] of base) if (!head.has(k)) out.push(`removed ${k} ${v}`);
  return out.sort((a, b) => a.localeCompare(b));
}

/** Runs the dependency check. It lists; only an input it cannot read fails it. */
export function checkDeps(baseDir: string, headDir: string): CheckResult {
  const manifest = changes(manifestDeps(baseDir), manifestDeps(headDir));
  const packages = changes(runtimePackages(baseDir), runtimePackages(headDir));
  const lines = [
    ...manifest.map((l) => `package.json: ${printable(l)}`),
    ...packages.map((l) => `package-lock.json: ${printable(l)}`),
  ];
  if (lines.length === 0) lines.push("No runtime dependency changes.");
  return { title: "Runtime dependency changes", lines, failures: 0 };
}
