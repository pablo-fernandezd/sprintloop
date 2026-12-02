import { describe, expect, it } from "vitest";
import { MalformedInput } from "../../../../src/hooks/protect-oracle/errors.js";
import { parse, writeTargets } from "../../../../src/hooks/protect-oracle/shell.js";

const paths = (command: string, cwd = "/p") =>
  writeTargets(command, cwd)
    .filter((t) => t.reach !== "mention")
    .map((t) => t.path);
const mentions = (command: string, cwd = "/p") =>
  writeTargets(command, cwd, { home: "/h", projectDir: "/proj" })
    .filter((t) => t.reach === "mention")
    .map((t) => t.path);

describe("parse", () => {
  it("keeps quoted words whole and splits command lists", () => {
    const commands = parse(`echo "a b" 'c;d' e\\ f; ls | wc -l && true`);
    expect(commands.map((c) => c.words)).toEqual([
      ["echo", "a b", "c;d", "e f"],
      ["ls"],
      ["wc", "-l"],
      ["true"],
    ]);
  });

  it("collects $(...) and backquote bodies", () => {
    expect(parse("echo $(rm a) `rm b`")[0]?.nested).toEqual(["rm a", "rm b"]);
    expect(parse('echo "x `rm c`"')[0]?.nested).toEqual(["rm c"]);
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
    expect(paths("cp a b c")).toEqual(["/p/c", "/p/c/a", "/p/c/b"]);
    expect(paths("cp -t d a")).toEqual(["/p/a", "/p/a/d", "/p/d"]);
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
    expect(paths("rm /abs/x $UNKNOWN/y")).toEqual(["/abs/x", "/p/y"]);
    expect(paths("rm $a$b")).toEqual([]);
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

  it("denies nesting deeper than the limit instead of skipping it", () => {
    expect(() => paths("eval eval eval eval eval eval rm a")).toThrow(MalformedInput);
    expect(() => paths(`echo ${"$(".repeat(7)}rm a${")".repeat(7)}`)).toThrow(MalformedInput);
    expect(paths("eval eval rm a")).toEqual(["/p/a"]);
  });

  it("reads past shell keywords and function bodies", () => {
    expect(paths("if true; then sed -i s/a/b/ f; fi")).toEqual(["/p/s/a/b", "/p/f"]);
    expect(paths("{ rm a; }; ! rm b; f() { rm c; }; while true; do rm d; done")).toEqual([
      "/p/a",
      "/p/b",
      "/p/c",
      "/p/d",
    ]);
  });

  it("follows cd options, env -C, sudo --user and nested bodies in the current directory", () => {
    expect(paths("cd -P -- a && rm b")).toEqual(["/p/a/b"]);
    expect(paths("env -C sub rm x; env --chdir=other rm y")).toEqual(["/p/sub/x", "/p/other/y"]);
    expect(paths("sudo --user root rm z")).toEqual(["/p/z"]);
    expect(paths("cd a && echo $(rm b)")).toEqual(["/p/a/b"]);
    expect(paths("cp -tdest a; cp --target-directory dir b")).toEqual([
      "/p/dest",
      "/p/b",
      "/p/b/dir",
      "/p/dir",
    ]);
    expect(paths("find t -name x -exec rm {} +")).toEqual(["/p/t"]);
  });

  it("expands $PWD, $HOME, ~, $CLAUDE_PROJECT_DIR and $'...' quotes", () => {
    const ctx = { home: "/h", projectDir: "/proj" };
    const at = (c: string) => writeTargets(c, "/p", ctx).map((t) => t.path);
    expect(at(`rm "$PWD/a" ~/b \${HOME}/c "$CLAUDE_PROJECT_DIR"/d $'e'`)).toEqual([
      "/p/a",
      "/h/b",
      "/h/c",
      "/proj/d",
      "/p/e",
    ]);
  });

  it("reports every path an unknown program names, including inside scripts and patches", () => {
    expect(mentions(`node -e "require('fs').rmSync('t/x')"`)).toContain("/p/t/x");
    expect(mentions("git apply <<'EOF'\n--- a/t/x\nEOF")).toContain("/p/t/x");
    expect(mentions("curl -o t/x https://e.x/y; tar -C t -xf a.tar")).toContain("/p/t");
    expect(mentions("cat t/x; npx vitest run t/x; git diff -- t/x; sed -n 1p t/x")).toEqual([]);
  });

  it("treats paths named anywhere in the call as input to xargs or a piped shell", () => {
    expect(mentions("find t -type f | xargs sed -i s/a/b/")).toContain("/p/t");
    expect(mentions("cat list | bash")).toContain("/p/list");
    expect(mentions("find t -type f | xargs cat")).toEqual([]);
  });

  it("models write options of otherwise read-only commands", () => {
    expect(paths("git diff --output=t/x HEAD~1; git log -1 --output t/y")).toEqual([
      "/p/t/x",
      "/p/t/y",
    ]);
    expect(paths("npx vitest run --outputFile=t/r.json; vitest --outputFile.json=t/s")).toEqual([
      "/p/t/r.json",
      "/p/t/s",
    ]);
    expect(paths("npx vitest run -u t; npm test -- -u")).toEqual(["/p", "/p"]);
    expect(paths("npx tsc --outDir t; tsc --outFile=t/o.js; tree -o t/l src")).toEqual([
      "/p/t",
      "/p/t/o.js",
      "/p/t/l",
    ]);
    expect(mentions("rg --pre /tmp/p.sh x t/y")).toContain("/p/t/y");
    expect(paths("npx vitest run t; npm run check; git diff -- t")).toEqual([]);
  });

  it("does not treat stdout-only commands as writers", () => {
    expect(mentions("sed -n '/where/p' t/x; sed -n 1,10p t/w; echo t/x; printf '%s' t/x")).toEqual(
      [],
    );
    expect(mentions("gh pr comment 37 --body 'see t/x'")).toEqual([]);
    expect(paths("sed -n 's/a/b/w t/out' f")).toEqual([]);
    expect(mentions("sed -n 's/a/b/w t/out' f")).toContain("/p/t/out");
    expect(mentions("echo t/x | xargs rm")).toContain("/p/t/x");
  });

  it("sees sed write and execute commands with addresses, and vitest --update=", () => {
    for (const script of [
      "1w t/x",
      "$w t/x",
      "1,2w t/x",
      "/a/W t/x",
      "s/a/b/gw t/x",
      "1e rm t/x",
    ]) {
      expect(mentions(`sed -n '${script}' f`), script).toContain("/p/t/x");
      expect(mentions(`sed -e '${script}' f`), script).toContain("/p/t/x");
    }
    expect(paths("npx vitest run --update=true; vitest --update=all")).toEqual(["/p", "/p"]);
  });
});
