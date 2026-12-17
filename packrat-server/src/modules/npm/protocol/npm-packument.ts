// this builds the package document npm clients install from, which npm calls a packument: every published version's
// manifest with where its tarball is and the hashes to check it against, the latest version, and when each version was
// published. It is generated from the catalog on every request, so it is never stored and never out of date.
import type {NpmManifest} from "@/modules/npm/npm-tarball";
import {NpmVersion} from "@/modules/npm/npm-version";
import type {NpmRelease} from "@/modules/npm/npm-release";

// =====================================================================================================================
// where a version's tarball is and what it hashes to.
export type NpmDist = {
    // the tarball's URL.
    tarball: string;
    // the tarball's SHA-1 in hex.
    shasum: string;
    // the tarball's Subresource Integrity string.
    integrity: string;
};

// =====================================================================================================================
// one version in a packument: the package.json of the version, with its id and its tarball.
export type NpmVersionDocument = NpmManifest & {
    // <name>@<version>.
    _id: string;
    dist: NpmDist;
};

// =====================================================================================================================
// the whole package document.
export type NpmPackument = {
    // the package name.
    _id: string;
    name: string;
    // the latest version's description.
    description?: string;
    // the version installed when none is asked for.
    "dist-tags": {
        latest: string;
    };
    // each version by its version text.
    versions: Record<string, NpmVersionDocument>;
    // when the package was created and last changed, and when each version was published, by version text.
    time: Record<string, string>;
};

// =====================================================================================================================
// the packument of a package's published versions, with tarball URLs under the registry URL, or null when none are
// published.
export function buildPackument(releases: NpmRelease[], registryUrl: string): NpmPackument | null {
    let result: NpmPackument | null = null;
    const latest: NpmVersion | null = NpmVersion.latest(releases.map((release) => release.version));
    if (latest !== null) {
        const latestRelease: NpmRelease = releases.find((release) => release.version.text === latest.text)!;
        const versions: Record<string, NpmVersionDocument> = {};
        const time: Record<string, string> = {};
        const publishedTimes: number[] = releases.map((release) => release.published.publishedAt.getTime());
        time.created = new Date(Math.min(...publishedTimes)).toISOString();
        time.modified = new Date(Math.max(...publishedTimes)).toISOString();
        for (const release of releases) {
            versions[release.version.text] = versionDocument(release, registryUrl);
            time[release.version.text] = release.published.publishedAt.toISOString();
        }
        result = {
            _id: latestRelease.packageName.fullName,
            name: latestRelease.packageName.fullName,
            ...(latestRelease.manifest.description !== undefined ? {description: latestRelease.manifest.description} : {}),
            "dist-tags": {
                latest: latest.text,
            },
            versions,
            time,
        };
    }
    return result;
}

// =====================================================================================================================
// one version's document: its manifest without the fields npm reserves for the registry, which start with an
// underscore, and with its id and tarball.
function versionDocument(release: NpmRelease, registryUrl: string): NpmVersionDocument {
    const manifest: NpmManifest = {
        name: release.manifest.name,
        version: release.manifest.version,
    };
    for (const [key, value] of Object.entries(release.manifest)) {
        if (!key.startsWith("_")) {
            manifest[key] = value;
        }
    }
    const result: NpmVersionDocument = {
        ...manifest,
        _id: `${release.packageName.fullName}@${release.version.text}`,
        dist: {
            tarball: `${registryUrl}/${release.packageName.tarballPath(release.version.text)}`,
            shasum: release.sha1,
            integrity: release.integrity,
        },
    };
    return result;
}
