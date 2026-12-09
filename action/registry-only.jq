# S-046: the spl-locked-tests job installs the head with `npm ci --ignore-scripts` before the
# isolation, so npm may only fetch tarballs from the npm registry, checked by hash. Run as
#   jq -e --slurpfile pkg package.json -f registry-only.jq package-lock.json
# npm builds its tree from the dependency specs of package.json and of each lockfile entry, and
# fetches (and prepares, running scripts) any git, file, URL or GitHub spec even when a registry
# entry of the same version sits in the lockfile. So every spec must be a registry range, a tag or
# an `npm:` alias; overrides, workspaces and bundled dependencies are refused; and every lockfile
# entry must be a registry tarball (an exact registry.npmjs.org tarball URL) with a sha512 hash and
# only allow-listed keys, so a dependency that ships its own shrinkwrap is refused (fail closed).
# Exits 0 only when all of that holds. The install step adds more layers: npm gets an unreachable
# registry for metadata, no git and no bin links.
def registry_spec:
  type == "string"
  and test("^(npm:(@[a-z0-9][a-z0-9._~-]*/)?[a-z0-9][a-z0-9._~-]*@)?[0-9A-Za-z.^~<>=|* +-]*$")
  # npm reads a leading dot as a folder of the head and a tarball-like ending as a file of it (its
  # own pattern leaves the dot of "tar.gz" unescaped, so this one does too).
  and (test("^(npm:@?[^@]+@)?[.]|[.](tgz|tar.gz|tar)$"; "i") | not);
def specs_ok:
  type == "object"
  and ([.dependencies, .devDependencies, .optionalDependencies, .peerDependencies]
    | all(. == null or (type == "object" and (to_entries | all(.value | registry_spec)))));
def no_tree_changes:
  (has("overrides") or has("workspaces") or has("bundleDependencies") or has("bundledDependencies"))
  | not;
($pkg | length == 1)
and ($pkg[0] | specs_ok and no_tree_changes)
and .lockfileVersion == 3
and (.packages | type == "object")
and (.packages | to_entries | all(
  (.value | specs_ok and no_tree_changes)
  and (
    .key == ""
    or (
      (.key | startswith("node_modules/"))
      and (.key | test("(^|/)\\.\\.?(/|$)") | not)
      # Only the keys a registry entry needs: no link, inBundle or hasShrinkwrap (npm would read a
      # shrinkwrap inside the tarball, which this filter never sees), nor any key npm may add later.
      and (.value | keys - ["version", "resolved", "integrity", "name", "dev", "optional",
        "devOptional", "peer", "dependencies", "optionalDependencies", "peerDependencies",
        "peerDependenciesMeta", "license", "engines", "os", "cpu", "libc", "bin", "funding",
        "deprecated", "hasInstallScript"] | length == 0)
      and ((.value.resolved | type) == "string")
      and (.value.resolved | test("^https://registry[.]npmjs[.]org/(@[a-z0-9][a-z0-9._~-]*/)?[a-z0-9][a-z0-9._~-]*/-/[^/]+[.]tgz$"))
      and ((.value.integrity | type) == "string")
      and (.value.integrity | startswith("sha512-"))
    )
  )
))
