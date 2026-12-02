// Strict read-only form: the only shape a Bash call may have when it names a protected path.
// Per-form modeling of writers does not converge (git config and environment hooks, loops over
// `read`, `$(pwd)`, option clusters, pathspec magic...), so a call that names a protected path
// must consist only of short, known, read-only commands with known options. Anything else
// (unknown options, variables, substitutions, redirections to files, wrappers) is denied.

import { inPlace, parse, sedWritesFile } from "./shell.js";

/** Most simple commands a strict call may chain. */
const MAX_COMMANDS = 10;

/** Options per command: a name maps to whether the option takes a separate value. */
type Options = Record<string, boolean>;

const flags = (list: string, valued = ""): Options => {
  const out: Options = {};
  for (const f of list.split(" ").filter(Boolean)) out[f] = false;
  for (const f of valued.split(" ").filter(Boolean)) out[f] = true;
  return out;
};

const GREP = flags(
  "-r -R -n -i -l -L -c -v -w -x -E -F -o -h -H -s -q -I -z --color --no-color --count " +
    "--recursive --line-number --ignore-case --files-with-matches --invert-match --word-regexp " +
    "--fixed-strings --extended-regexp --only-matching --no-filename --with-filename",
  "-A -B -C -e -m --include --exclude --exclude-dir --max-count --context",
);
const RG = flags(
  "-n -i -l -c -v -w -x -F -o -h -H -s -S -u -uu -L --hidden --no-ignore --files " +
    "--line-number --ignore-case --files-with-matches --count --fixed-strings --no-heading " +
    "--heading --color=never --json",
  "-A -B -C -e -g -t -T -m --glob --type --max-count --context",
);

/** Commands allowed in strict form, with their allowed options. */
const STRICT: Record<string, Options> = {
  cat: flags("-n -A -b -e -E -s -t -T -v"),
  head: flags("-q -v", "-n -c"),
  tail: flags("-q -v -f -F", "-n -c"),
  wc: flags("-l -w -c -m -L"),
  ls: flags("-l -a -A -h -R -1 -d -t -S -r -F -la -al -lh -lah -alh --color=never"),
  grep: GREP,
  egrep: GREP,
  fgrep: GREP,
  rg: RG,
  diff: flags("-u -q -r -N -w -b -B --brief --recursive --unified", "-U"),
  cmp: flags("-s -l"),
  stat: flags("-L"),
  file: flags("-b -L"),
  md5sum: flags(""),
  sha1sum: flags(""),
  sha256sum: flags(""),
  basename: flags(""),
  dirname: flags(""),
  realpath: flags("-e -m -s"),
  readlink: flags("-f -e -m -n"),
  test: flags("-e -f -d -s -r -w -x -L -h -n -z"),
  "[": flags("-e -f -d -s -r -w -x -L -h -n -z"),
  echo: flags("-n -e -E"),
  printf: flags(""),
  pwd: flags(""),
  true: flags(""),
  cd: flags(""),
  // cp reads its sources; its destination is checked as a write target like any other.
  cp: flags("-p -r -R -v -n -f -a -i --preserve"),
  sed: flags("-n -E -r -s -u -z --quiet --silent", "-e --expression"),
  sort: flags("-n -r -u -f -V -h"),
  cut: flags("", "-d -f -c"),
  find: flags(
    "-print -print0 -o -a -not ! ( ) -prune -empty -L -H",
    "-name -iname -path -ipath -type -maxdepth -mindepth -size -newer -mtime -mmin",
  ),
};

/** git subcommands allowed in strict form and their options. */
const GIT_STRICT: Record<string, Options> = {
  diff: flags(
    "--stat --name-only --name-status -p --patch --cached --staged --no-color --exit-code " +
      "--quiet --numstat --shortstat --no-ext-diff --no-textconv",
    "-U",
  ),
  log: flags(
    "--stat --name-only --name-status -p --patch --oneline --no-color --follow --no-ext-diff " +
      "--no-textconv --all",
    "-n",
  ),
  show: flags("--stat --name-only --name-status -p --patch --no-color --no-ext-diff --no-textconv"),
  status: flags("-s -b --short --branch --porcelain"),
  blame: flags("-w -s -L"),
  "ls-files": flags("-m -o -d -s --others --modified --deleted --stage"),
  add: flags("-A -u --all --update -v"),
  commit: flags("-q -a --quiet", "-m"),
};

/** Options that carry their value inline (`--format=%h`, `-n5`, `-1`). */
const INLINE_OK =
  /^(--(format|pretty|reporter|testNamePattern|unified|color|max-count|context|glob|type|include|exclude|exclude-dir)=|-[0-9]+$|-[nUABC][0-9]+$)/;

/** `-rn` is `-r -n` when every letter is a known option without a value. */
const clusterOk = (a: string, options: Options) =>
  /^-[A-Za-z]{2,}$/.test(a) && [...a.slice(1)].every((c) => options[`-${c}`] === false);

function optionsOk(args: string[], options: Options): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--") return args.slice(i + 1).every((x) => !x.startsWith(":"));
    if (a.startsWith("-") && a !== "-") {
      if (Object.hasOwn(options, a)) {
        if (options[a]) i++;
      } else if (!INLINE_OK.test(a) && !clusterOk(a, options)) return false;
    } else if (a.startsWith(":")) return false; // git pathspec magic
  }
  return true;
}

/** A sed script made only of addresses and the `p`, `=`, `l`, `q` commands. */
function sedPrintsOnly(args: string[]): boolean {
  const scripts: string[] = [];
  let explicit = false;
  args.forEach((a, i) => {
    if (a === "-e" || a === "--expression") {
      explicit = true;
      scripts.push(args[i + 1] ?? "");
    }
  });
  if (!explicit) scripts.push(args.find((a) => !a.startsWith("-")) ?? "");
  return scripts.every((script) => {
    const withoutRegexes = script.replace(/\/(?:\\.|[^/\\])*\//g, "");
    return /^[0-9$,;{}!\s pl=q]*$/.test(withoutRegexes);
  });
}

/** Test runners: `npm test`, `npm run check`, `npx vitest run`, `vitest`. */
function testRunnerOk(name: string, args: string[]): boolean {
  let rest = args;
  if (name === "npm") {
    if (rest[0] === "test" || rest[0] === "t") rest = rest.slice(1);
    else if (rest[0] === "run" && (rest[1] === "check" || rest[1] === "test")) rest = rest.slice(2);
    else return false;
    if (rest.length === 0) return true;
    if (rest[0] !== "--") return false;
    rest = rest.slice(1);
  } else if (name === "npx") {
    if (rest[0] === "tsc")
      return (
        optionsOk(rest.slice(1), flags("--noEmit", "-p --project")) && rest.includes("--noEmit")
      );
    if (rest[0] !== "vitest") return false;
    rest = rest.slice(1);
  } else if (name !== "vitest") return false;
  if (rest[0] === "run") rest = rest.slice(1);
  return optionsOk(rest, flags("--run --silent --no-color --bail", "-t --reporter"));
}

/** Whether a Bash command is in strict read-only form. */
export function isStrictReadOnly(command: string): boolean {
  // Substitutions, variables, process substitution and eval can hide anything.
  if (/[$`]|<\(|>\(/.test(command)) return false;
  let commands: ReturnType<typeof parse>;
  try {
    commands = parse(command);
  } catch {
    return false;
  }
  if (commands.length === 0 || commands.length > MAX_COMMANDS) return false;
  for (const cmd of commands) {
    if (cmd.nested.length > 0 || cmd.stdin.length > 0) return false;
    // Redirection targets stay checked as write targets; only plain forms are accepted here.
    for (const r of cmd.redirects) if (!/^(<|>|>>|&>|2>)$/.test(r.op)) return false;
    const [first, ...args] = cmd.words;
    if (first === undefined) return false;
    if (first === "git") {
      const [sub, ...rest] = args;
      const options = sub === undefined ? undefined : GIT_STRICT[sub];
      if (options === undefined || !optionsOk(rest, options)) return false;
    } else if (first === "npm" || first === "npx" || first === "vitest") {
      if (!testRunnerOk(first, args)) return false;
    } else if (first === "node") {
      // `spl` itself: its commands change story files only through gated transitions.
      if (args[0] !== "dist/cli.js" || !["validate", "move", "check"].includes(args[1] ?? "")) {
        return false;
      }
    } else {
      const options = STRICT[first];
      if (options === undefined || !optionsOk(args, options)) return false;
      if (first === "sed" && (sedWritesFile(args) || inPlace(args) || !sedPrintsOnly(args))) {
        return false;
      }
    }
  }
  return true;
}
