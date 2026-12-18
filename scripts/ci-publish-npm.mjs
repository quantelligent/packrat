import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const NPM_REGISTRY_URL = (process.env.NPM_REGISTRY_URL ?? "https://registry.npmjs.org").replace(/\/+$/, "");
const REPO_ROOT = process.cwd();
const PACKAGE_DIRS = [
    "packrat-skills",
    "packrat-cli",
    "packrat-server",
];
const BUILD_INFO_PATH = path.join(REPO_ROOT, "packrat-server", "dist", "build-info.json");
const SHARED_LEGAL_FILES = ["LICENSE", "NOTICE"];
const SEMVER_REGEXP = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const NUMERIC_IDENTIFIER_REGEXP = /^\d+$/;

// =====================================================================================================================
// stamps workspace versions, rebuilds artifacts, packs tarballs with pnpm, and publishes each PackRat package to npm
async function main() {
    if (process.env.GITHUB_ACTIONS !== "true") {
        throw new Error("Refusing to publish locally: only official GitHub Actions builds may publish to npm.");
    }

    const npmToken = resolveNpmToken();

    if (npmToken !== "") {
        console.log(`::add-mask::${npmToken}`);
    }
    else {
        console.log("No NPM_TOKEN secret set; relying on GitHub Actions OIDC Trusted Publishing.");
    }

    const releaseTarget = resolveReleaseTarget();
    const githubSha = (process.env.GITHUB_SHA ?? gitOutput(["rev-parse", "HEAD"])).trim();
    const builtAt = new Date().toISOString();

    console.log(
        `Stamping PackRat packages as version ${releaseTarget.version} ` +
        `(dist-tag "${releaseTarget.distTag}", commit ${githubSha})`,
    );
    stampWorkspaceVersions(releaseTarget.version);
    rebuildStampedPackages();
    writeServerBuildInfo(releaseTarget.version, githubSha, builtAt);
    stageLegalFiles();

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "packrat-npm-publish-"));

    try {
        const publishEnv = createPublishEnvironment(tempDir, npmToken);

        for (const packageDir of PACKAGE_DIRS) {
            const packageName = `@quantgebra/${packageDir}`;
            const isAlreadyPublished = await checkVersionPublished(packageName, releaseTarget.version);

            if (isAlreadyPublished) {
                console.log(`Skipping ${packageName}@${releaseTarget.version} (already published on npm)`);
            }
            else {
                const tarballPath = packWorkspacePackage(tempDir, packageDir, packageName);
                publishTarball(tarballPath, packageName, releaseTarget, publishEnv);
            }
        }
    }
    finally {
        cleanupLegalFiles();
        fs.rmSync(BUILD_INFO_PATH, { force: true });
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
}

// =====================================================================================================================
// extracts an optional NPM_TOKEN secret, stripping an accidental variable-name prefix if present
function resolveNpmToken() {
    const rawToken = (process.env.NPM_TOKEN ?? "").trim();
    const result = rawToken.startsWith("NPM_TOKEN=")
        ? rawToken.slice("NPM_TOKEN=".length).trim()
        : rawToken;

    return result;
}

// =====================================================================================================================
// computes the SemVer version string and npm dist-tag from the triggering GitHub ref
function resolveReleaseTarget() {
    let result;
    const refType = process.env.GITHUB_REF_TYPE ?? "";
    const refName = process.env.GITHUB_REF_NAME ?? "";
    const isVersionTag = refType === "tag" && refName.startsWith("v");

    if (isVersionTag) {
        const taggedVersion = refName.slice(1);
        const match = SEMVER_REGEXP.exec(taggedVersion);

        if (match === null) {
            throw new Error(`Git tag "${refName}" is not valid SemVer (expected vX.Y.Z or vX.Y.Z-channel.N).`);
        }

        const prereleasePart = match[4] ?? "";
        const distTag = prereleasePart === "" ? "latest" : derivePrereleaseDistTag(prereleasePart);
        result = {
            version: taggedVersion,
            distTag,
        };
    }
    else {
        const baseVersion = readBaseWorkspaceVersion();
        const targetBaseVersion = hasGitTag(`v${baseVersion}`) ? incrementPatchVersion(baseVersion) : baseVersion;
        const revCount = gitOutput(["rev-list", "--count", "HEAD"]);
        const shortSha = gitOutput(["rev-parse", "--short=7", "HEAD"]);
        result = {
            version: `${targetBaseVersion}-dev.${revCount}.g${shortSha}`,
            distTag: "dev",
        };
    }

    return result;
}

// =====================================================================================================================
// derives an npm dist-tag such as "beta", "rc", or "dev" from a SemVer prerelease suffix
function derivePrereleaseDistTag(prereleasePart) {
    const leadingIdentifier = prereleasePart.split(/[.-]/)[0].toLowerCase();
    const isNumericOnly = leadingIdentifier === "" || NUMERIC_IDENTIFIER_REGEXP.test(leadingIdentifier);
    const result = isNumericOnly ? "next" : leadingIdentifier;

    return result;
}

// =====================================================================================================================
// reads the base X.Y.Z version declared in packrat-skills/package.json
function readBaseWorkspaceVersion() {
    const manifestPath = path.join(REPO_ROOT, "packrat-skills", "package.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const match = SEMVER_REGEXP.exec(manifest.version);

    if (match === null) {
        throw new Error(`Invalid base version "${manifest.version}" in packrat-skills/package.json.`);
    }

    const result = `${match[1]}.${match[2]}.${match[3]}`;

    return result;
}

// =====================================================================================================================
// checks whether a git tag already exists in the repository history
function hasGitTag(tagName) {
    let result = false;

    try {
        childProcess.execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${tagName}`], {
            cwd: REPO_ROOT,
            stdio: "ignore",
        });
        result = true;
    }
    catch {
        result = false;
    }

    return result;
}

// =====================================================================================================================
// bumps the patch number of an X.Y.Z SemVer string so post-release dev builds sort after the released tag
function incrementPatchVersion(version) {
    const parts = version.split(".");
    const nextPatch = Number(parts[2]) + 1;
    const result = `${parts[0]}.${parts[1]}.${String(nextPatch)}`;

    return result;
}

// =====================================================================================================================
// runs a git subcommand and returns trimmed stdout
function gitOutput(args) {
    const result = childProcess.execFileSync("git", args, {
        cwd: REPO_ROOT,
        encoding: "utf8",
    }).trim();

    return result;
}

// =====================================================================================================================
// writes the resolved release version into every publishable workspace package.json
function stampWorkspaceVersions(version) {
    for (const packageDir of PACKAGE_DIRS) {
        const manifestPath = path.join(REPO_ROOT, packageDir, "package.json");
        const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        manifest.version = version;
        fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    }
}

// =====================================================================================================================
// rebuilds all workspace packages after version stamping so bundled outputs like packrat-cli embed the stamped version
function rebuildStampedPackages() {
    childProcess.execFileSync("pnpm", ["run", "build"], {
        cwd: REPO_ROOT,
        stdio: "inherit",
    });
}

// =====================================================================================================================
// writes dist/build-info.json into packrat-server so GET /health and the Web UI display exact npm release metadata
function writeServerBuildInfo(version, commit, builtAt) {
    fs.mkdirSync(path.dirname(BUILD_INFO_PATH), { recursive: true });
    const payload = {
        version,
        commit: commit || null,
        builtAt,
    };
    fs.writeFileSync(BUILD_INFO_PATH, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

// =====================================================================================================================
// copies root LICENSE and NOTICE into each package directory before packing so every published tarball carries both
function stageLegalFiles() {
    for (const packageDir of PACKAGE_DIRS) {
        for (const fileName of SHARED_LEGAL_FILES) {
            const sourcePath = path.join(REPO_ROOT, fileName);
            const targetPath = path.join(REPO_ROOT, packageDir, fileName);

            if (fs.existsSync(sourcePath)) {
                fs.copyFileSync(sourcePath, targetPath);
            }
        }
    }
}

// =====================================================================================================================
// removes temporary per-package LICENSE and NOTICE copies created for tarball packing
function cleanupLegalFiles() {
    for (const packageDir of PACKAGE_DIRS) {
        for (const fileName of SHARED_LEGAL_FILES) {
            fs.rmSync(path.join(REPO_ROOT, packageDir, fileName), { force: true });
        }
    }
}

// =====================================================================================================================
// builds the child-process environment, attaching an isolated .npmrc only when NPM_TOKEN is supplied
function createPublishEnvironment(tempDir, npmToken) {
    let result = { ...process.env };

    if (npmToken !== "") {
        const registryHostPath = NPM_REGISTRY_URL.replace(/^https?:\/\//, "");
        const tempNpmrcPath = path.join(tempDir, ".npmrc");
        const npmrcContents = `//${registryHostPath}/:_authToken=${npmToken}\n`;
        fs.writeFileSync(tempNpmrcPath, npmrcContents, { mode: 0o600 });
        result = {
            ...process.env,
            NPM_CONFIG_USERCONFIG: tempNpmrcPath,
        };
    }

    return result;
}

// =====================================================================================================================
// checks public npm registry metadata so retried CI runs skip packages that already succeeded
async function checkVersionPublished(packageName, version) {
    let result = false;
    const metadataUrl = `${NPM_REGISTRY_URL}/${encodeURIComponent(packageName)}`;
    const response = await fetch(metadataUrl, {
        headers: { "Accept": "application/vnd.npm.install-v1+json" },
    });

    if (response.status === 200) {
        const metadata = await response.json();
        const versions = metadata !== null && typeof metadata === "object" ? metadata.versions : undefined;
        result = versions !== undefined && versions !== null && Object.hasOwn(versions, version);
    }
    else if (response.status !== 404) {
        throw new Error(`Registry lookup GET ${metadataUrl} failed with HTTP ${String(response.status)}.`);
    }

    return result;
}

// =====================================================================================================================
// packs a workspace package with pnpm so workspace:* dependencies are rewritten to concrete published versions
function packWorkspacePackage(tempDir, packageDir, packageName) {
    const packDestination = path.join(tempDir, `pack-${packageDir}`);
    fs.mkdirSync(packDestination, { recursive: true });

    childProcess.execFileSync(
        "pnpm",
        ["--filter", packageName, "pack", "--pack-destination", packDestination],
        {
            cwd: REPO_ROOT,
            stdio: "inherit",
        },
    );

    const packedFiles = fs.readdirSync(packDestination).filter((fileName) => fileName.endsWith(".tgz"));

    if (packedFiles.length !== 1) {
        throw new Error(`Expected one .tgz in ${packDestination}, found ${String(packedFiles.length)}.`);
    }

    const result = path.join(packDestination, packedFiles[0]);

    return result;
}

// =====================================================================================================================
// detects from the GitHub Actions event payload whether the repository is still private (npm provenance requires public)
function isPrivateGitHubRepository() {
    let result = false;
    const eventPath = process.env.GITHUB_EVENT_PATH ?? "";

    if (eventPath !== "" && fs.existsSync(eventPath)) {
        try {
            const payload = JSON.parse(fs.readFileSync(eventPath, "utf8"));
            result = payload?.repository?.private === true;
        }
        catch {
            result = false;
        }
    }

    return result;
}

// =====================================================================================================================
// publishes the packed tarball to npm with public access, dist-tag, and provenance attestation when public
function publishTarball(tarballPath, packageName, releaseTarget, publishEnv) {
    let isProvenanceEnabled = true;

    if (process.env.NPM_PROVENANCE === "false") {
        isProvenanceEnabled = false;
    }
    else if (process.env.NPM_PROVENANCE !== "true" && isPrivateGitHubRepository()) {
        console.log("Repository is currently private; omitting --provenance until repository is public.");
        isProvenanceEnabled = false;
    }

    const publishArgs = [
        "publish",
        tarballPath,
        "--access",
        "public",
        "--tag",
        releaseTarget.distTag,
        "--registry",
        NPM_REGISTRY_URL,
    ];

    if (isProvenanceEnabled) {
        publishArgs.push("--provenance");
    }

    console.log(`Publishing ${packageName}@${releaseTarget.version} (--tag ${releaseTarget.distTag})`);
    childProcess.execFileSync("npm", publishArgs, {
        cwd: REPO_ROOT,
        stdio: "inherit",
        env: publishEnv,
    });
}

main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`::error::${message}`);
    process.exit(1);
});
