import { readFileSync } from "node:fs";

/** Reads the package version from package.json, one level above `src/` and `dist/`. */
export function packageVersion(): string {
  const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
  const pkg = JSON.parse(raw) as { version?: unknown };
  if (typeof pkg.version !== "string") {
    throw new Error("package.json has no version");
  }
  return pkg.version;
}
