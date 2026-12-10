import { describe, expect, it } from "vitest";
import { budget } from "../../../../src/hooks/protect-oracle/errors.js";
import { parse } from "../../../../src/hooks/protect-oracle/shell.js";
import { isStrict } from "../../../../src/hooks/protect-oracle/strict.js";

const strict = (text: string) => parse(text, budget(10_000, "test")).every(isStrict);

describe("isStrict", () => {
  it("accepts short read-only commands with known options", () => {
    for (const text of [
      "cat -n a",
      "head -n 5 a; tail -20 a",
      "grep -rn -e x -A 2 a; rg -n x a",
      "ls -la a; wc -l a; diff -u a b",
      "sed -n 1,5p a; sed -n -e '/x/p' -e '$=' a",
      "find a -name '*.ts' -type f",
      "git diff --stat -- a; git log -n 3 --oneline; git show -p; git status -s",
      "git add -A; git commit -m 'msg with tests/acceptance in it'",
      "npm test; npm run check -- -t name; npx vitest run a; vitest",
      "cp -r a b",
      "cd -P a; echo x; printf '%s' x",
      "git restore --source=HEAD --staged --worktree --ignore-skip-worktree-bits -- a",
      "git restore -S -W --source=HEAD a; git clean -f -- a; git clean -fq a",
    ]) {
      expect(strict(text), text).toBe(true);
    }
  });

  it("rejects writers, unknown options, wrappers and run-time words", () => {
    for (const text of [
      "rm a",
      "sed -i s/a/b/ a",
      "sed -n 's/a/b/w out' a",
      "sed -n 1e a",
      "find a -delete",
      "find a -exec rm {} +",
      "grep --pre=x a",
      "rg --pre x a",
      "git diff --output=x",
      "git diff --ext-diff",
      "git -c x=y diff",
      "git diff -- ':(glob)**'",
      "git checkout -- a",
      "npx vitest run -u",
      "npx vitest --update=true",
      "npm test -- --outputFile=x",
      "npm run build",
      "cp -t d a; cp -l a b",
      "cat $x",
      "X=1 cat a",
      "cat `x`",
      "sudo cat a",
      "sort -o x a",
      "git restore a; git restore --source=main a",
      "git restore -s HEAD a",
      "git clean -fd a",
      "git clean -f -x a",
      "git clean -f -e x a",
      "cat 'unterminated",
      "cat > ",
    ]) {
      expect(strict(text), text).toBe(false);
    }
  });
});
