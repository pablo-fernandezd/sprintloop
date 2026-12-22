// Reads the pinned tree of a benchmark's repository offline, from a local repository or bundle.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** True for anything git would treat as a remote: `scheme://`, `user@host:path`, `ext::...`. */
export const isRemote = (source: string) => /^[^/]*:/.test(source);

/** `PATH` without its relative and empty entries, which resolve against the working folder. */
export const absolutePath = (path = "") =>
  path
    .split(":")
    .filter((d) => d.startsWith("/"))
    .join(":");

/** The environment without any GIT_ variable, with the system and global git config ignored. */
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const keep = Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"));
  return {
    ...Object.fromEntries(keep),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ATTR_NOSYSTEM: "1", // the host's system attributes file never applies
    ...extra,
  };
}

/** Runs git with hooks off, only local transports, and no system or global configuration. */
export function git(
  args: string[],
  env: Record<string, string> = {},
  enc: BufferEncoding = "utf8",
  input?: Buffer,
) {
  const safe = [
    "core.hooksPath=/dev/null",
    "core.excludesFile=/dev/null", // the host's ignore and attribute files never apply
    "core.attributesFile=/dev/null",
    "protocol.allow=never",
    "protocol.file.allow=always",
    "core.fsmonitor=false",
    "core.useReplaceRefs=false",
  ];
  return spawnSync("git", [...safe.flatMap((c) => ["-c", c]), ...args], {
    env: cleanEnv(env),
    encoding: enc,
    input,
    maxBuffer: 256 * 1024 * 1024,
    timeout: 10 * 60 * 1000,
  });
}

/** A blob's bytes (`latin1` round-trips them), or undefined when git cannot read it. */
export function gitBlob(args: string[]): Buffer | undefined {
  const r = git(args, {}, "latin1");
  return r.status === 0 ? Buffer.from(r.stdout, "latin1") : undefined;
}

// Lists the blobs of `commit` in `source` as blob id -> paths, or says why the tree cannot be read.
export function readTree(source: string, commit: string): Map<string, string[]> | string {
  if (isRemote(source)) return `${source} is not a local path; give a local clone with --repo`;
  const tmp = mkdtempSync(join(tmpdir(), "spl-bench-"));
  try {
    const dir = join(tmp, "tree.git");
    const clone = git(["clone", "--bare", "--template=", "--quiet", "--", source, dir]);
    if (clone.status !== 0) return `cannot read ${source} as a git repository or bundle`;
    const list = git([
      "--git-dir",
      dir,
      "ls-tree",
      "-r",
      "-z",
      "--full-tree",
      `${commit}^{commit}`,
    ]);
    if (list.status !== 0) return `${source} does not hold commit ${commit}`;
    const blobs = new Map<string, string[]>();
    for (const entry of list.stdout.split("\0")) {
      const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry);
      if (m?.[1] && m[2]) blobs.set(m[1], [...(blobs.get(m[1]) ?? []), m[2]]);
    }
    return blobs;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The git blob id of some bytes, in the hash (SHA-1 or SHA-256) of an id of that length. */
export function blobId(bytes: Buffer, idLength: number): string {
  const hash = createHash(idLength === 64 ? "sha256" : "sha1");
  return hash.update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}
