# S-046: the spl-locked-tests job installs the head with `npm ci --ignore-scripts` before the
# isolation, so npm may only fetch tarballs from the npm registry, checked by hash. Run as
#   jq -n -e --slurpfile pkg package.json -f registry-only.jq package-lock.json
# (-n: the filter reads its inputs itself and refuses a file that holds more than one JSON value,
# since jq -e would judge only the last one)
# npm builds its tree from the dependency specs of package.json and of each lockfile entry, and
# fetches (and prepares, running scripts) any git, file, URL or GitHub spec even when a registry
# entry of the same version sits in the lockfile. So every spec must be a registry range, a tag or
# an `npm:` alias; overrides, workspaces and bundled dependencies are refused; and every lockfile
# entry must be a registry tarball (an exact registry.npmjs.org tarball URL) with a sha512 hash and
# only allow-listed keys, so a dependency that ships its own shrinkwrap is refused (fail closed).
# Every accepting regex ends in \z: jq's $ also matches before a final newline, and npm reads
# "<folder name>@<resolved>" with such a newline as a folder of the head.
# Exits 0 only when all of that holds. The install step adds more layers: npm gets an unreachable
# registry for metadata, no git and no bin links.
def registry_spec:
  type == "string"
  and test("^(npm:(@[a-z0-9][a-z0-9._~-]*/)?[a-z0-9][a-z0-9._~-]*@)?[0-9A-Za-z.^~<>=|* +-]*\\z")
  # npm reads a leading dot as a folder of the head and a tarball-like ending as a file of it (its
  # own pattern leaves the dot of "tar.gz" unescaped, so this one does too).
  and (test("^(npm:@?[^@]+@)?[.]|[.](tgz|tar.gz|tar)$"; "i") | not);
# npm reads the lockfile with parse-conflict-json, which splits it at merge-conflict markers found
# anywhere in the text (its patterns are not anchored) and merges the pieces: a run of 7 <, =, > or
# | in any string or key would make npm read other entries than this filter judges. Markers outside
# strings are already a jq parse error.
def no_markers: [.. | strings, (objects | keys[])] | all(test("<{7}|={7}|>{7}|[|]{7}") | not);
def specs_ok:
  type == "object"
  and ([.dependencies, .devDependencies, .optionalDependencies, .peerDependencies]
    | all(. == null or (type == "object" and (to_entries | all(.value | registry_spec)))));
def no_tree_changes:
  (has("overrides") or has("workspaces") or has("bundleDependencies") or has("bundledDependencies"))
  | not;
def lock_ok:
  ($pkg | length == 1)
  and ($pkg[0] | no_markers and specs_ok and no_tree_changes)
  and .lockfileVersion == 3
  and (.packages | type == "object")
  and (.packages | to_entries | all(
    (.value | specs_ok and no_tree_changes)
    and (
      .key == ""
      or (
        (.key | startswith("node_modules/"))
        # Every folder is a package name that npm cannot read as a file or a URL ("x.tgz", "file:"):
        # npm unpacks an entry from "<folder name>@<resolved>".
        and (.key | test("^node_modules/(@[a-z0-9][a-z0-9._~-]*/)?[a-z0-9][a-z0-9._~-]*(/node_modules/(@[a-z0-9][a-z0-9._~-]*/)?[a-z0-9][a-z0-9._~-]*)*\\z"))
        and (.key | test("[.](tgz|tar.gz|tar)(/|\\z)"; "i") | not)
        # Only the keys a registry entry needs: no link, inBundle or hasShrinkwrap (npm would read a
        # shrinkwrap inside the tarball, which this filter never sees), nor any key npm may add later.
        and (.value | keys - ["version", "resolved", "integrity", "name", "dev", "optional",
          "devOptional", "peer", "dependencies", "optionalDependencies", "peerDependencies",
          "peerDependenciesMeta", "license", "engines", "os", "cpu", "libc", "bin", "funding",
          "deprecated", "hasInstallScript"] | length == 0)
        and ((.value.resolved | type) == "string")
        and (.value.resolved | test("^https://registry[.]npmjs[.]org/(@[a-z0-9][a-z0-9._~-]*/)?[a-z0-9][a-z0-9._~-]*/-/[A-Za-z0-9._~+-]+[.]tgz\\z"))
        and ((.value.integrity | type) == "string")
        and (.value.integrity | startswith("sha512-"))
      )
    )
  ));
# The raw text of both files, as read by the job ($raw, $rawpkg): npm reads the lock with
# parse-conflict-json, which merges at marker lines anywhere in the text, even inside a value that a
# repeated key shadows in the parsed view judged below. A call without both --rawfile fails to compile.
def raw_ok: test("<{7}|={7}|>{7}|[|]{7}") | not;
($raw | raw_ok) and ($rawpkg | raw_ok)
and ([inputs] | length == 1 and (.[0] | no_markers and lock_ok))
