// Vitest configuration for the locked-test step of the spl-gates action (S-022 AC2). Vitest runs
// in the pull request's head checkout with this file as --config. It loads the Vitest
// configuration of the base commit (the checkout at SPL_RUNNER_BASE), keeps its test pattern for
// the head's files, and loads its setup files from the base checkout, so that the pull request's
// own vitest.config.* and setup files have no say. Vitest and the Vite that loads the base's config
// come from the base's install next to this file (S-046): `vitest` resolves to the base's copy.
import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { loadConfigFromFile } from "vite";

const NAMES = ["ts", "mts", "cts", "js", "mjs", "cjs"].map((ext) => `vitest.config.${ext}`);
const base = process.env.SPL_RUNNER_BASE;
if (!base) throw new Error("SPL_RUNNER_BASE is not set");
const file = NAMES.map((name) => resolve(base, name)).find((path) => existsSync(path));
const env = { command: "serve", mode: "test" };
const loaded = file ? await loadConfigFromFile(env, file, base, undefined, undefined, "runner") : null;
if (file && !loaded) throw new Error(`cannot load the base's ${file}`);
const config = loaded?.config ?? {};
const { root: _testRoot, ...test } = config.test ?? {};
const root = resolve(base, config.root ?? ".");
const fromBase = (files) =>
  [files ?? []].flat().map((path) => (isAbsolute(path) ? path : resolve(root, path)));

// The head's tests import the base's Vitest, the copy that runs them (S-046 AC4).
const vitestEntry = resolve(base, "node_modules/vitest/dist/index.js");
export default {
  ...config,
  root: process.cwd(),
  resolve: {
    ...config.resolve,
    alias: [{ find: /^vitest$/, replacement: vitestEntry }],
  },
  test: {
    // Vitest's 5 s default is a speed limit, not part of the oracle, and a busy runner hit it; the
    // base's own timeouts, and a test's own, still apply.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    ...test,
    setupFiles: fromBase(test.setupFiles),
    globalSetup: fromBase(test.globalSetup),
  },
};
