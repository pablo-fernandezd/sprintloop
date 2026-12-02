import { describe, expect, it } from "vitest";
import { parse, writeTargets } from "../../../../src/hooks/protect-oracle/shell.js";

const paths = (command: string, cwd = "/p") => writeTargets(command, cwd).map((t) => t.path);

describe("parse", () => {
  it("keeps quoted words whole and splits command lists", () => {
    const { commands } = parse(`echo "a b" 'c;d' e\\ f; ls | wc -l && true`);
    expect(commands.map((c) => c.words)).toEqual([
      ["echo", "a b", "c;d", "e f"],
      ["ls"],
      ["wc", "-l"],
      ["true"],
    ]);
  });

  it("collects $(...) and backquote bodies", () => {
    expect(parse("echo $(rm a) `rm b`").nested).toEqual(["rm a", "rm b"]);
  });
});

describe("writeTargets", () => {
  it("reads write redirections but not input or descriptor duplication", () => {
    expect(paths("cmd > a 2>&1 >>b < c 2>/dev/null >&2")).toEqual(["/p/a", "/p/b", "/dev/null"]);
    expect(paths("cmd &> a; cmd >| b; cmd >& c")).toEqual(["/p/a", "/p/b", "/p/c"]);
  });

  it("skips here-document bodies", () => {
    expect(paths("cat > out.txt <<EOF\nrm -rf x\nEOF\nrm y")).toEqual(["/p/out.txt", "/p/y"]);
  });

  it("skips comments", () => {
    expect(paths("ls # rm x")).toEqual([]);
  });

  it("follows cd and git -C", () => {
    expect(paths("cd a && rm b; cd .. && rm c")).toEqual(["/p/a/b", "/p/c"]);
    expect(paths("git -C sub checkout -- x")).toEqual(["/p/sub/x"]);
  });

  it("sees through wrappers and variable assignments", () => {
    expect(paths("FOO=1 sudo -n env BAR=2 rm a")).toEqual(["/p/a"]);
    expect(paths("xargs rm b")).toEqual(["/p/b"]);
  });

  it("knows in-place editors and copy destinations", () => {
    expect(paths("perl -pi -e s/a/b/ f")).toEqual(["/p/s/a/b", "/p/f"]);
    expect(paths("sed -e s/a/b/ f")).toEqual([]);
    expect(paths("cp a b c")).toEqual(["/p/c"]);
    expect(paths("cp -t d a")).toEqual(["/p/a", "/p/d"]);
    expect(paths("dd if=a of=b")).toEqual(["/p/b"]);
    expect(paths("find x y -name '*.ts' -delete")).toEqual(["/p/x", "/p/y"]);
    expect(paths("find x -name '*.ts'")).toEqual([]);
  });

  it("only counts git subcommands that write the work tree", () => {
    expect(paths("git restore --staged a")).toEqual(["/p/a"]);
    expect(paths("git diff -- a")).toEqual([]);
    expect(paths("git rm -r --cached a")).toEqual(["/p/a"]);
  });

  it("inspects nested shells, eval and command substitution", () => {
    expect(paths(`sh -c 'rm a'`)).toEqual(["/p/a"]);
    expect(paths("eval rm b")).toEqual(["/p/b"]);
    expect(paths(`echo "$(rm c)"`)).toEqual(["/p/c"]);
  });

  it("keeps absolute paths and ignores unexpanded variables", () => {
    expect(paths("rm /abs/x $HOME/y")).toEqual(["/abs/x"]);
  });

  it("expands braces", () => {
    expect(paths("rm -rf t/{a,b/{c,d}}")).toEqual(["/p/t/a", "/p/t/b/c", "/p/t/b/d"]);
  });

  it("skips the values of wrapper options and timeout's duration", () => {
    expect(paths("nice -n 5 rm a")).toEqual(["/p/a"]);
    expect(paths("sudo -u root -- rm b")).toEqual(["/p/b"]);
    expect(paths("timeout -s KILL 5 stdbuf -o L ionice -c 3 rm c")).toEqual(["/p/c"]);
    expect(paths("doas -u x xargs -n 1 rm d")).toEqual(["/p/d"]);
  });

  it("skips git's global options with values", () => {
    expect(paths("git -c core.pager=cat checkout HEAD -- a")).toEqual(["/p/HEAD", "/p/a"]);
    expect(paths("git --work-tree=w --git-dir .git restore b")).toEqual(["/p/w/b"]);
  });

  it("reads a here-document or here-string fed to a shell as a script", () => {
    expect(paths("bash <<'EOF'\nrm a\nEOF")).toEqual(["/p/a"]);
    expect(paths("sh -s <<< 'rm b'")).toEqual(["/p/b"]);
    expect(paths("cat <<EOF\nrm c\nEOF")).toEqual([]);
  });
});
