// this prepares package lists for the browser. The repository reads stored files; this class combines those reads
// into version lists and build summaries that a person can browse.

import * as z from "zod";

import type {ArtifactRepository} from "@/modules/artifacts/artifact-repository";
import type {PublishedFile, PublishedVersion} from "@/core/catalog/catalog-reader";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
// a version split for sorting: its numeric parts, and the prerelease suffix that sorts it before the release.
type ParsedVersion = {
    // numeric components used when comparing version strings.
    parts: number[];
    // optional text after the version's first hyphen, used to order prerelease versions.
    prerelease: string;
};

// =====================================================================================================================
// where a version was built from: the source repository URL and commit its build info names, when it names them.
type BuildInfoSummary = {
    // browser link to the source repository.
    repoUrl: string | null;
    // source-code commit recorded for this build.
    commitSha: string | null;
};

// =====================================================================================================================
// the build source of each version of a package, keyed by version.
type BuildInfoByVersion = {
    [version: string]: BuildInfoSummary;
};

// =====================================================================================================================
// a package and the source repository its latest build came from.
type PackageRepository = {
    // artifact package name used by its storage and upload APIs.
    packageName: string;
    // browser link to the source repository.
    repoUrl: string;
};

// =====================================================================================================================
// the source repository of each package, keyed by package name.
type PackageRepositories = {
    [packageName: string]: string;
};


// =====================================================================================================================
// the package list page: every package name, and the source repository of each.
export type PackageListing = {
    // package records or package names returned by the operation.
    packageNames: string[];
    // source repository information indexed by artifact package name.
    packageRepos: PackageRepositories;
};

// =====================================================================================================================
// the version list of one package, newest first, with each version's build source.
export type VersionListing = {
    // the package name.
    packageName: string;
    // the package's published versions.
    versions: string[];
    // build summaries indexed by the package version they describe.
    buildInfoByVersion: BuildInfoByVersion;
    // whether the available build summaries contain usable GitHub source information.
    hasAnyGithub: boolean;
};

// =====================================================================================================================
// this prepares package lists for the browser.
export class ArtifactCatalog {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // split a version into number parts and an optional release label for comparison.
    private static parseVersion(value: string): ParsedVersion {
        const segments: string[] = value.split("-");
        const main: string = segments[0] || "";
        const prerelease: string = segments[1] || "";
        const parts: number[] = main.split(".").map((part: string) => parseInt(part, 10) || 0);
        const result: ParsedVersion = {
            parts,
            prerelease
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // compare version numbers and release labels so callers can sort versions consistently.
    private static compareVersions(a: string, b: string): number {
        let result: number = 0;
        const versionA: ParsedVersion = ArtifactCatalog.parseVersion(a);
        const versionB: ParsedVersion = ArtifactCatalog.parseVersion(b);
        const partCount: number = Math.max(versionA.parts.length, versionB.parts.length);

        for (let index: number = 0; index < partCount && result === 0; index += 1) {
            const partA: number = versionA.parts[index] || 0;
            const partB: number = versionB.parts[index] || 0;
            if (partA > partB) {
                result = 1;
            } else if (partA < partB) {
                result = -1;
            }
        }

        if (result === 0) {
            if (versionA.prerelease) {
                if (versionB.prerelease) {
                    result = versionA.prerelease.localeCompare(versionB.prerelease);
                } else {
                    result = -1;
                }
            } else if (versionB.prerelease) {
                result = 1;
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // check whether the supplied value has the github repo url form required here.
    private static isGithubRepoUrl(repoUrl: string | null): boolean {
        let result: boolean = false;
        if (repoUrl) {
            try {
                const url: URL = new URL(repoUrl);
                result = url.hostname.toLowerCase() === "github.com";
            }
            catch {
                result = false;
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // convert supported source repository values into browser URLs and reject unusable values.
    private static toWebRepoUrl(value: unknown): string | null {
        let result: string | null = null;
        if (typeof value === "string") {
            let repo: string = value.trim();
            if (repo) {
                repo = repo.replace(/^git:\/\//i, "https://");
                repo = repo.replace(/^ssh:\/\//i, "");
                repo = repo.replace(/^git\+https:\/\//i, "https://");
                repo = repo.replace(/^git\+http:\/\//i, "http://");
                if (/^git@[^:]+:.+/.test(repo)) {
                    const host: string = repo.slice("git@".length).split(":")[0] || "";
                    const pathPart: string = repo.slice((`git@${host}:`).length);
                    repo = `https://${host}/${pathPart}`;
                }
                if (/^http:\/\//i.test(repo)) {
                    repo = repo.replace(/^http:\/\//i, "https://");
                }
                repo = repo.replace(/\.git$/i, "");
                repo = repo.replace(/\/+$/, "");

                try {
                    const url: URL = new URL(repo);
                    if (url.protocol === "https:" && url.hostname) {
                        result = url.toString().replace(/\/+$/, "");
                    }
                }
                catch {
                    result = null;
                }
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // trim a supplied commit value and treat missing or unusable text as absent.
    private static normalizeCommit(value: unknown): string | null {
        let result: string | null = null;
        if (typeof value === "string") {
            const commitSha: string = value.trim();
            if (/^[a-f0-9]{7,40}$/i.test(commitSha)) {
                result = commitSha;
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read and check build info summary data before returning the form used by the caller.
    private static parseBuildInfoSummary(value: unknown): BuildInfoSummary {
        const parsed: {repo?: unknown; commit?: unknown} = z.object({
            repo: z.unknown().optional(),
            commit: z.unknown().optional()
        }).catch({}).parse(value);
        return {
            repoUrl: ArtifactCatalog.toWebRepoUrl(parsed.repo),
            commitSha: ArtifactCatalog.normalizeCommit(parsed.commit)
        };
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the published packages the catalog lists.
    private readonly artifactRepository: ArtifactRepository;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(artifactRepository: ArtifactRepository) {
        this.artifactRepository = artifactRepository;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // list published package names and choose the source repository links shown with them. Every package's versions and
    // declarations are found in a fixed number of queries, however many packages there are.
    async listPackages(entityManager: EntityManager): Promise<PackageListing> {
        const packageNames: string[] = await this.artifactRepository.packageNames(entityManager);
        const versionsByPackage: Map<string, PublishedVersion[]> = await this.artifactRepository.versionsByPackage(entityManager, packageNames);
        const buildInfoFiles: Map<string, PublishedFile> = await this.artifactRepository.buildInfoFiles(entityManager, versionsByPackage);
        const repositories: (PackageRepository | null)[] = await Promise.all(
            packageNames.map((packageName) => this.packageRepository(packageName, versionsByPackage.get(packageName) ?? [], buildInfoFiles)),
        );
        const packageRepos: PackageRepositories = {};
        for (const repository of repositories) {
            if (repository) {
                packageRepos[repository.packageName] = repository.repoUrl;
            }
        }
        const result: PackageListing = {
            packageNames,
            packageRepos,
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // list a package's versions and load their build summaries for the version page; the declarations are found in one
    // go, however many versions there are.
    async listVersions(entityManager: EntityManager, packageName: string): Promise<VersionListing> {
        const versionsByPackage: Map<string, PublishedVersion[]> = await this.artifactRepository.versionsByPackage(entityManager, [packageName]);
        const published: PublishedVersion[] = versionsByPackage.get(packageName) ?? [];
        const versions: string[] = published.map((entry) => entry.version);
        const buildInfoFiles: Map<string, PublishedFile> = await this.artifactRepository.buildInfoFiles(entityManager, versionsByPackage);
        const summaries: (BuildInfoSummary | null)[] = await Promise.all(
            published.map((entry) => this.buildInfoSummary(buildInfoFiles.get(entry.id) ?? null)),
        );
        const buildInfoByVersion: BuildInfoByVersion = {};
        for (let index: number = 0; index < versions.length; index += 1) {
            const info: BuildInfoSummary | null = summaries[index] || null;
            if (info && (info.repoUrl || info.commitSha)) {
                buildInfoByVersion[versions[index]] = info;
            }
        }
        const hasAnyGithub: boolean = Object.values(buildInfoByVersion).some((info) => ArtifactCatalog.isGithubRepoUrl(info.repoUrl));
        const result: VersionListing = {
            packageName,
            versions,
            buildInfoByVersion,
            hasAnyGithub
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // find a useful source repository link among this package's version summaries, reading the declarations newest
    // version first, and only until one names a repository.
    private async packageRepository(packageName: string, versions: PublishedVersion[], buildInfoFiles: Map<string, PublishedFile>): Promise<PackageRepository | null> {
        let result: PackageRepository | null = null;
        const newestFirst: PublishedVersion[] = [...versions].sort((a, b) => ArtifactCatalog.compareVersions(a.version, b.version)).reverse();
        for (const published of newestFirst) {
            if (result === null) {
                const info: BuildInfoSummary | null = await this.buildInfoSummary(buildInfoFiles.get(published.id) ?? null);
                if (info?.repoUrl) {
                    result = {
                        packageName,
                        repoUrl: info.repoUrl,
                    };
                }
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read one version's build document and select the source fields used by the catalog; null when the version has no
    // declaration, or one that cannot be read.
    private async buildInfoSummary(file: PublishedFile | null): Promise<BuildInfoSummary | null> {
        let result: BuildInfoSummary | null = null;
        if (file !== null) {
            try {
                const json: string = await this.artifactRepository.readBuildInfoFile(file);
                result = ArtifactCatalog.parseBuildInfoSummary(JSON.parse(json));
            }
            catch {
                result = null;
            }
        }
        return result;
    }
}
