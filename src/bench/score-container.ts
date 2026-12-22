// `spl bench score --container` (S-034, docs/bench/container.md "The scoring container"): each
// test command runs in a container of the agent's image with no network, which mounts only its
// checkout and a folder for the report; the host then reads that one report without following
// a link.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { commandLine } from "./checkout.js";
import {
  containerName,
  containerUser,
  docker,
  dockerClient,
  imageId,
  killContainer,
  removeContainer,
  runArgs,
  settleSignals,
  track,
} from "./container.js";

/** The image's ID and the uid:gid that every scoring container runs as. */
export interface ScoringImage {
  id: string;
  user: string;
}

/** A failure after which no further story may be scored: something of a run is left. */
export class Stop extends Error {}

/**
 * Whether the container ran: docker holds a start time for it other than its zero time. Anything
 * else (docker fails, prints nothing, or prints no time) reads as "did not start".
 */
function started(name: string): boolean {
  const r = docker(["container", "inspect", "--format", "{{.State.StartedAt}}", name]);
  const at = String(r.stdout ?? "").trim();
  const time = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(at);
  return r.status === 0 && time && Date.parse(at) > Date.parse("0001-01-01T00:00:00Z");
}

/** The one name the reports folder may hold, and the most of it the host reads. */
export const REPORT = "report.xml";
const MAX = 64 * 1024 * 1024;

/**
 * Checks, before any checkout, that `image` is the replica's (`digest`) and that no container
 * mounts its workspace (an agent's that is not removed yet). Returns the image, or why not.
 */
export function scoringImage(
  image: string,
  digest: string | null,
  workspace: string,
): ScoringImage | string {
  if (digest === null) return "the replica was prepared without --container";
  try {
    const id = imageId(image);
    if (id !== digest) return `the image ${image} is ${id}, not prepare.json's ${digest}`;
    const user = containerUser();
    const ps = docker(["ps", "--all", "--quiet", "--filter", `volume=${workspace}`]);
    if (ps.status !== 0) return "docker cannot list the containers";
    if (String(ps.stdout ?? "").trim() !== "")
      return "a container still mounts the replica's workspace: score once spl bench run has ended";
    return { id, user };
  } catch (err) {
    return (err as Error).message;
  }
}

/**
 * Runs one test command in a scoring container on the checkout `<box>/tree`, with its report in
 * `<box>/reports`, kills it at the time limit, removes it, and reads the report. Resolves like
 * a host run: the exit (-1 when killed at the time limit), or undefined when the command cannot
 * start. Throws when the container does not start or the reports folder is wrong; throws `Stop`
 * when the container cannot be removed.
 */
export async function runInContainer(
  image: ScoringImage,
  what: string,
  command: string,
  files: string[],
  box: string,
  timeoutMs: number,
): Promise<{ exit?: number; text?: string | undefined }> {
  const tree = join(box, "tree");
  const reports = join(box, "reports");
  fs.mkdirSync(reports, { mode: 0o700 });
  const name = containerName(`score-${what}`);
  const args = runArgs({
    ...{ name, user: image.user, network: { name: "none" } },
    ...{ binds: [{ path: tree }, { path: reports }], workdir: tree, byName: [] },
    env: { HOME: "/tmp", TMPDIR: "/tmp" },
    image: image.id,
    command: ["/bin/sh", "-c", commandLine(command, files, join(reports, REPORT))],
  });
  await settleSignals();
  const child = spawn(dockerClient(), args, { cwd: "/", stdio: "ignore", detached: true });
  track(name, child.pid);
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    killContainer(name);
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    } catch {} // gone already
  }, timeoutMs);
  const code = await new Promise<number | null>((done) => {
    child.once("error", () => done(null));
    child.once("exit", (c) => done(c));
  });
  clearTimeout(timer);
  // Docker exits 125 when it cannot start the container, and so may the test command itself.
  const ran = late || (code !== null && (code !== 125 || started(name)));
  try {
    removeContainer(name);
  } catch (err) {
    // A container that docker never made cannot be removed: only one that is listed stops.
    const left = docker(["ps", "--all", "--quiet", "--filter", `name=${name}`]);
    if (left.status !== 0 || String(left.stdout ?? "").trim() !== "")
      throw new Stop((err as Error).message);
  }
  if (!ran) throw new Error("the scoring container did not start");
  // The shell inside exits 126 or 127 when the command is not executable or not found.
  if (!late && (code === 126 || code === 127)) return {};
  return { exit: late ? -1 : (code as number), text: readReport(reports) };
}

/**
 * The report's text, read from the reports folder without following a link: undefined when the
 * folder is empty. Throws when the folder holds another name, or the report is not a regular
 * file with one link of at most 64 MiB.
 */
export function readReport(folder: string): string | undefined {
  const names: string[] = [];
  try {
    const dir = fs.opendirSync(folder);
    try {
      // Two names are enough to refuse the folder, however many it holds.
      for (let e = dir.readSync(); e; e = names.length < 2 ? dir.readSync() : null)
        names.push(e.name);
    } finally {
      dir.closeSync();
    }
  } catch {
    throw new Error("cannot read the reports folder");
  }
  // The names are the tests' own: never echoed.
  if (names.some((n) => n !== REPORT))
    throw new Error(`the reports folder holds more than ${REPORT}`);
  if (names.length === 0) return undefined;
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let fd: number;
  try {
    fd = fs.openSync(join(folder, REPORT), O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (err) {
    throw new Error(`cannot open the report (${(err as NodeJS.ErrnoException).code})`);
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > MAX)
      throw new Error("the report is not a regular file with one link of at most 64 MiB");
    // Read from the descriptor only, and never past what fstat showed.
    const bytes = Buffer.alloc(st.size + 1);
    let size = 0;
    for (let n = 1; n > 0 && size < bytes.length; size += n)
      n = fs.readSync(fd, bytes, size, bytes.length - size, null);
    if (size > st.size) throw new Error("the report grew while it was read");
    return bytes.subarray(0, size).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}
