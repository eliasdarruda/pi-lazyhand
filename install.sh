#!/usr/bin/env bash
# Sets pi up from this repo. Safe to run again: it links agent/* into pi's config directory and keeps a
# backup of any file it replaces.
set -euo pipefail

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
target=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}
version=$(node -p 'require(process.argv[1]).devDependencies["@earendil-works/pi-coding-agent"]' "$repo/package.json")

if [[ $(pi --version 2>/dev/null || true) != "$version" ]]; then
	npm install --global "@earendil-works/pi-coding-agent@$version"
fi
[[ -d $repo/node_modules ]] || npm --prefix "$repo" ci

git -C "$repo" config filter.pi-settings.clean "node scripts/clean-settings.js"
git -C "$repo" config filter.pi-settings.smudge cat
git -C "$repo" config filter.pi-settings.required true

mkdir -p "$target"
for source in "$repo"/agent/*; do
	link=$target/$(basename "$source")
	[[ $link -ef $source ]] && continue
	if [[ -e $link || -L $link ]]; then
		backup=$link.backup-$(date +%Y%m%d%H%M%S)
		mv "$link" "$backup"
		echo "Kept your old $(basename "$link") as $backup"
	fi
	ln -s "$source" "$link"
	echo "Linked $link"
done

pi install "$repo" >/dev/null
echo "Ready. Start pi, and sign in with /login if this machine is new."
