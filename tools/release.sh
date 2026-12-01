#!/usr/bin/env bash
# Set a plugin's version, commit it and create its release tag.
# Pushing the tag runs .github/workflows/release.yml, which publishes the plugin to PyPI.
#
# Usage: tools/release.sh <plugin> <version>
# Example: tools/release.sh query-graph 0.1.0
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <plugin> <version>" >&2
  exit 1
fi

plugin=$1
version=$2
dir="plugins/$plugin"
tag="$plugin-v$version"

cd "$(git rev-parse --show-toplevel)"

if [[ ! -f "$dir/setup.cfg" ]]; then
  echo "No plugin at $dir" >&2
  exit 1
fi
# Plain X.Y.Z so the version is valid for both PyPI and npm.
if [[ ! $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Version must look like 1.2.3, got '$version'" >&2
  exit 1
fi
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "Commit or stash your changes first" >&2
  exit 1
fi
if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  echo "Tag $tag already exists" >&2
  exit 1
fi

sed -i.bak "s/^version = .*/version = $version/" "$dir/setup.cfg"
rm "$dir/setup.cfg.bak"
git add "$dir/setup.cfg"

if [[ -f "$dir/src/js/package.json" ]]; then
  npm version "$version" --no-git-tag-version --allow-same-version --workspace="$dir/src/js" >/dev/null
  git add "$dir/src/js/package.json" package-lock.json
fi

git commit -m "chore(release): $plugin v$version"
git tag -a "$tag" -m "$plugin v$version"

echo
echo "Created $tag. Publish it with:"
echo "  git push origin HEAD $tag"
