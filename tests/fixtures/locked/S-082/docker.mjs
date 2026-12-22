// A stub `docker` for S-082's tests: no daemon. Every call is one JSON line in STUB_LOG. `run`
// starts the command after the image ID on this host, in `--workdir`, with only the variables its
// `-e` options give (and a PATH with node), and exits as that command does. A container is a file
// in STUB_STATE from `run` until `rm`.
//
// STUB_STARTED is what `container inspect` answers, as JSON: a map from a text in the container's
// name ("*" for any) to {"code": <exit>, "out": <stdout>}. The first key that the name holds wins.
// It answers only the one format the scorer asks, and only for a container not removed yet.
// STUB_NO_START, a text in a container's name, makes that `run` exit 125 and start nothing.
import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const argv = process.argv.slice(2);
const { STUB_LOG, STUB_STATE, STUB_ID, STUB_STARTED = "{}", STUB_NO_START } = process.env;
const log = (o = {}) => appendFileSync(STUB_LOG, `${JSON.stringify({ argv, ...o })}\n`);
const stateOf = (name) => join(STUB_STATE, `${name}.json`);
const [cmd] = argv;

if (cmd === "image") {
  log();
  console.log(STUB_ID);
  process.exit(0);
}
if (cmd === "ps") {
  log();
  const filter = argv[argv.indexOf("--filter") + 1] ?? "";
  if (filter.startsWith("name="))
    for (const n of readdirSync(STUB_STATE)) if (n.includes(filter.slice(5))) console.log(n);
  process.exit(0);
}
if (cmd === "container" && argv[1] === "inspect") {
  const name = argv.at(-1);
  const known = existsSync(stateOf(name));
  log({ name, known });
  const asked = argv.slice(2, -1).join(" ").replace("--format=", "--format ");
  if (!known || asked !== "--format {{.State.StartedAt}}") process.exit(1);
  const answers = Object.entries(JSON.parse(STUB_STARTED));
  const answer = answers.find(([text]) => text === "*" || name.includes(text))?.[1];
  process.stdout.write(answer?.out ?? "");
  process.exit(answer?.code ?? 0);
}
if (cmd === "kill" || cmd === "rm") {
  const name = argv.at(-1);
  const known = existsSync(stateOf(name));
  log({ name, known });
  if (!known) process.exit(1);
  const { pid } = JSON.parse(readFileSync(stateOf(name), "utf8"));
  try {
    if (pid) process.kill(-pid, "SIGKILL");
  } catch {} // gone already
  if (cmd === "rm") rmSync(stateOf(name));
  process.exit(0);
}
if (cmd === "run") {
  const at = argv.indexOf(STUB_ID);
  const options = argv.slice(1, at);
  const value = (flag) => options[options.indexOf(flag) + 1];
  const name = value("--name");
  const refused = STUB_NO_START !== undefined && name.includes(STUB_NO_START);
  log({ name, refused });
  if (refused) {
    writeFileSync(stateOf(name), "{}");
    process.exit(125);
  }
  const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin` };
  for (const [i, o] of options.entries()) {
    if (o !== "-e") continue;
    const pair = options[i + 1];
    env[pair.slice(0, pair.indexOf("="))] = pair.slice(pair.indexOf("=") + 1);
  }
  const child = spawn(argv[at + 1], argv.slice(at + 2), {
    cwd: value("--workdir"),
    env,
    stdio: "ignore",
    detached: true,
  });
  writeFileSync(stateOf(name), JSON.stringify({ pid: child.pid }));
  child.on("error", () => process.exit(127));
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 137 : 1)));
}
