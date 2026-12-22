// Strict read-only form: known read-only commands and options, no variables or substitutions.
import type { Command } from "./shell.js";

/** Options per command: a name maps to whether the option takes a separate value. */
type Options = Record<string, boolean>;
const TABLE: Record<string, Options> = Object.create(null);
// Lines of `command, command: options | options that take a value`.
const VITEST = "--run --silent --no-color --bail | -t --reporter";
for (const line of `
cat: -n -A -b -e -E -s -t -T -v
head, tail: -q -v | -n -c
wc: -l -w -c -m -L
ls: -l -a -A -h -R -1 -d -t -S -r -F
grep, egrep, fgrep: -r -R -n -i -l -L -c -v -w -x -E -F -o -h -H -s -q -I | -A -B -C -e -m
rg: -n -i -l -c -v -w -x -F -o -h -H -s -S -u -L --hidden --files | -A -B -C -e -g -t
diff: -u -q -r -N -w -b -B | -U
stat, realpath, readlink, basename, dirname, pwd, true, printf: -L -e -m -f -n
echo: -n -e -E
cd: -P -L
find: -print -print0 -o -a -not ! ( ) -prune -empty -L -H | -name -iname -path -ipath -type -maxdepth -mindepth -newer -mtime -size
cp: -p -r -R -v -n -f -a -i -T --preserve
sed: -n -E -r -s -u -z --quiet --silent | -e --expression
git diff: --stat --name-only --name-status -p --cached --staged --no-color --quiet | -U
git log: --stat --name-only --name-status -p --oneline --no-color --follow --all | -n
git show: --stat --name-only --name-status -p --no-color
git status: -s -b --short --branch --porcelain
git blame: -w -s | -L
git ls-files: -m -o -d -s --others --modified --deleted --stage
git add: -A -u --all --update -v
git commit: -q -a --quiet | -m
git restore: --source=HEAD --staged --worktree --ignore-skip-worktree-bits -S -W -q --quiet
git clean: -f -q --force --quiet
npm test, npm run check, npm run test: ${VITEST}
npx vitest, npx vitest run, vitest, vitest run: ${VITEST}`
  .trim()
  .split("\n")) {
  const [names = "", plain = "", valued = ""] = line.split(/: | \| /);
  const options: Options = {};
  for (const o of plain.split(" ")) options[o] = false;
  for (const o of valued.split(" ")) options[o] = true;
  for (const name of names.split(", ")) TABLE[name] = options;
}
/** Options that carry their value inline (`--format=%h`, `-n5`, `-1`). */
const GLUED = /^(--(format|pretty|reporter|unified|max-count|glob|include|exclude)=|-[nUABC]?\d+$)/;

/** The one pathspec magic in strict form, on `git restore` and `git clean` (S-077). */
export const GLOB = ":(glob)";

function optionsOk(args: string[], options: Options, glob: boolean): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a.startsWith(":") && !(glob && a.startsWith(GLOB))) return false; // pathspec magic
    if (a === "--" || !a.startsWith("-") || a === "-" || GLUED.test(a)) continue;
    if (Object.hasOwn(options, a)) i += options[a] ? 1 : 0;
    // `-rn` is `-r -n` when every letter is a known option without a value.
    else if (!/^-[A-Za-z]+$/.test(a) || [...a.slice(1)].some((c) => options[`-${c}`] !== false)) {
      return false;
    }
  }
  return true;
}

/** A sed script made only of addresses and the `p`, `=`, `l`, `q` commands. */
function sedPrintsOnly(args: string[]): boolean {
  const scripts = args.flatMap((a, i) => (a === "-e" || a === "--expression" ? [args[i + 1]] : []));
  if (scripts.length === 0) scripts.push(args.find((a) => !a.startsWith("-")));
  const printsOnly = (s = "") => /^[0-9$,;{}!\s pl=q]*$/.test(s.replace(/\/(\\.|[^/\\])*\//g, ""));
  return scripts.every(printsOnly);
}

/** Whether one simple command is in strict read-only form. */
export function isStrict(cmd: Command): boolean {
  const w = cmd.words;
  const n = [3, 2, 1].find((k) => k <= w.length && TABLE[w.slice(0, k).join(" ")] !== undefined);
  if (w.length === 0) return !cmd.dynamic;
  if (cmd.dynamic || n === undefined || w.slice(0, n).some((x) => /\s/.test(x))) return false;
  if (w[1] === "restore" && !w.includes("--source=HEAD")) return false; // from HEAD only (S-047)
  if (w[1] === "clean" && w.some((x) => /^--(exclude|include)/.test(x))) return false;
  const options = TABLE[w.slice(0, n).join(" ")] as Options;
  const glob = w[0] === "git" && /^(restore|clean)$/.test(`${w[1]}`);
  return optionsOk(w.slice(n), options, glob) && (w[0] !== "sed" || sedPrintsOnly(w.slice(1)));
}
