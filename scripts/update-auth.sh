#!/usr/bin/env bash
# brings in new builds of the auth, auth-http and rbac packages that PackRat shares with YardDog: packs each one, puts
# its tarball in packrat-server/vendor/ in place of the old one, points the server's dependency at it and installs them. PackRat
# then builds and is released without the YardDog repository beside it.
#
#     scripts/update-auth.sh [auth folder]
#
# the auth folder is the argument, or $AUTH_PACKAGE_DIR, or auth/ in the YardDog repository next to this one; auth-http
# and rbac come from beside it. Each tarball is named after the package's version and the YardDog commit that last
# changed its folder, so that each new build has a new name; one made from changes that are not committed also gets the
# time it was made, and a warning.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
auth_dir="$(cd "${1:-${AUTH_PACKAGE_DIR:-$repo_root/../yarddog/auth}}" && pwd)"
source_root="$(dirname "$auth_dir")"
vendor_dir="$repo_root/packrat-server/vendor"
package_json="$repo_root/packrat-server/package.json"
workspace_yaml="$repo_root/pnpm-workspace.yaml"
mkdir -p "$vendor_dir"

for package in auth auth-http rbac; do
    package_dir="$source_root/$package"
    version="$(node -p "require(process.argv[1]).version" "$package_dir/package.json")"
    commit="$(git -C "$package_dir" log -1 --format=%h -- .)"
    suffix=""

    if [[ -n "$(git -C "$package_dir" status --porcelain -- .)" ]]; then
        echo "WARNING: $package_dir has changes that are not committed; the tarball says so in its name." >&2
        suffix="-uncommitted-$(date +%Y%m%d%H%M%S)"
    fi

    tarball="quantgebra-$package-$version-$commit$suffix.tgz"
    work="$(mktemp -d)"
    # packing builds the package first (its prepack script), so dist/ is always the build of these sources
    echo "Packing $package_dir"
    pnpm --dir "$package_dir" pack --pack-destination "$work" > /dev/null
    packed="$(find "$work" -name '*.tgz' | head -1)"

    # TypeScript rewrites relative JavaScript imports, but package-subpath imports and declarations can retain .ts.
    # Normalize the packaged build so Node and PackRat's TypeScript 5 build both load one implementation from dist.
    mkdir "$work/unpacked"
    tar -xzf "$packed" -C "$work/unpacked"
    node -e '
        const fs = require("node:fs");
        const path = require("node:path");
        function visit(directory) {
            for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
                const file = path.join(directory, entry.name);
                if (entry.isDirectory()) {
                    visit(file);
                }
                else if (entry.name.endsWith(".d.ts") || entry.name.endsWith(".js")) {
                    const source = fs.readFileSync(file, "utf8");
                    fs.writeFileSync(file, source.replace(/\.ts(["\x27])/g, ".js$1"));
                }
            }
        }
        visit(process.argv[1]);
    ' "$work/unpacked"
    packed="$work/declarations-fixed.tgz"
    if tar --version 2>/dev/null | grep -q 'GNU tar'; then
        COPYFILE_DISABLE=1 tar -czf "$packed" --owner=0 --group=0 --numeric-owner -C "$work/unpacked" package
    else
        COPYFILE_DISABLE=1 tar -czf "$packed" --uid 0 --gid 0 --uname "" --gname "" -C "$work/unpacked" package
    fi

    if [[ "$package" == "auth" ]]; then
        find "$vendor_dir" -name 'quantgebra-auth-[0-9]*.tgz' -delete
    else
        find "$vendor_dir" -name "quantgebra-$package-*.tgz" -delete
    fi
    mv "$packed" "$vendor_dir/$tarball"
    rm -rf "$work"

    node -e '
        const fs = require("node:fs");
        const [file, packageName, spec] = process.argv.slice(1);
        const json = JSON.parse(fs.readFileSync(file, "utf8"));
        json.dependencies[packageName] = spec;
        fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n");
    ' "$package_json" "@quantgebra/$package" "file:vendor/$tarball"
    if [[ "$package" == "auth" ]]; then
        node -e '
            const fs = require("node:fs");
            const [file, spec] = process.argv.slice(1);
            let text = fs.readFileSync(file, "utf8");
            const setting = `  "@quantgebra/auth": "${spec}"`;
            if (text.includes("overrides:\n")) {
                text = text.replace(/  "@quantgebra\/auth":.*$/m, setting);
            }
            else {
                text += `\noverrides:\n${setting}\n`;
            }
            fs.writeFileSync(file, text);
        ' "$workspace_yaml" "file:packrat-server/vendor/$tarball"
    fi
    echo "packrat-server/vendor/$tarball is the $package package PackRat uses now."
done

echo "Installing the shared auth packages"
pnpm --dir "$repo_root" install
