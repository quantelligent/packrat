// this reads the published releases of one Maven repository from the catalog: a package is named groupId/artifactId,
// a version is the release version, and each file is published at the path Maven asks for, beneath the repository's
// mount. What a release declares is read from its POM, one of its files; maven-metadata.xml is generated from the
// releases on request. The module copies nothing at commit.
import type {CatalogReader, PublishedFile, PublishedVersion} from "@/core/catalog/catalog-reader";
import type {Mount} from "@/core/namespace/mount";
import {MavenArtifactCoordinate, MavenCoordinates} from "@/modules/maven/maven-coordinates";
import {MavenRelease} from "@/modules/maven/maven-release";
import {MavenVersion} from "@/modules/maven/maven-version";
import {MavenMetadata} from "@/modules/maven/protocol/maven-metadata";
import {MavenPom} from "@/modules/maven/protocol/maven-pom";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class MavenReleaseRepository {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // the catalog's name of an artifact's package.
    static packageName(artifact: MavenArtifactCoordinate): string {
        const result: string = `${artifact.groupId}/${artifact.artifactId}`;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // where a file of a release is, relative to the repository's mount: the group's parts as folders, then the artifact
    // and the version.
    static relativePath(coordinates: MavenCoordinates, fileName: string): string {
        const groupPath: string = coordinates.groupId.split(".").join("/");
        const result: string = `${groupPath}/${coordinates.artifactId}/${coordinates.version}/${fileName}`;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the artifact a catalog package name stands for, or null when it is not one this module publishes.
    private static artifact(packageName: string): MavenArtifactCoordinate | null {
        let result: MavenArtifactCoordinate | null = null;
        const parts: string[] = packageName.split("/");
        if (parts.length === 2) {
            result = {
                groupId: parts[0],
                artifactId: parts[1],
            };
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // order releases from the lowest version to the highest.
    private static ascending(releases: MavenRelease[]): MavenRelease[] {
        const result: MavenRelease[] = releases.slice().sort((left, right) => {
            const result: number = new MavenVersion(left.version).compare(new MavenVersion(right.version));
            return result;
        });
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // what is published.
    private readonly catalogReader: CatalogReader;
    // the repository the releases are published in.
    readonly mount: Mount;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(catalogReader: CatalogReader, mount: Mount) {
        this.catalogReader = catalogReader;
        this.mount = mount;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the parsed POM among a release's files, or null when it has none or it cannot be read.
    private async pom(coordinates: MavenCoordinates, files: PublishedFile[]): Promise<MavenPom | null> {
        let result: MavenPom | null = null;
        const pomPath: string = this.mount.resolve(MavenReleaseRepository.relativePath(coordinates, MavenRelease.pomFileName(coordinates)));
        const pomFile: PublishedFile | undefined = files.find((file) => file.path === pomPath);
        if (pomFile !== undefined) {
            const bytes: Buffer = await this.catalogReader.read(pomFile);
            result = await MavenPom.fromXml(bytes.toString("utf8")).catch(() => null);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a release with its files and what its POM declares; reading the POM reads its bytes, not the database.
    private async releaseOf(coordinates: MavenCoordinates, version: PublishedVersion, files: PublishedFile[]): Promise<MavenRelease> {
        const pom: MavenPom | null = await this.pom(coordinates, files);
        const result: MavenRelease = new MavenRelease(coordinates, version, files, pom);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a published release, or null when it is not published.
    async release(entityManager: EntityManager, coordinates: MavenCoordinates): Promise<MavenRelease | null> {
        let result: MavenRelease | null = null;
        const packageName: string = MavenReleaseRepository.packageName(coordinates);
        const version: PublishedVersion | null = await this.catalogReader.version(entityManager, this.mount, packageName, coordinates.version);
        if (version !== null) {
            const filesByVersion: Map<string, PublishedFile[]> = await this.catalogReader.filesByVersion(entityManager, [version]);
            result = await this.releaseOf(coordinates, version, filesByVersion.get(version.id)!);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // whether a version of an artifact is published, without reading its files.
    async isPublished(entityManager: EntityManager, artifact: MavenArtifactCoordinate, version: string): Promise<boolean> {
        const packageName: string = MavenReleaseRepository.packageName(artifact);
        const published: PublishedVersion | null = await this.catalogReader.version(entityManager, this.mount, packageName, version);
        const result: boolean = published !== null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // an artifact's published releases, from the lowest version to the highest.
    async releases(entityManager: EntityManager, artifact: MavenArtifactCoordinate): Promise<MavenRelease[]> {
        const releasesByPackage: Map<string, MavenRelease[]> = await this.releasesByPackage(entityManager, [artifact]);
        const result: MavenRelease[] = releasesByPackage.get(MavenReleaseRepository.packageName(artifact))!;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // every published release of every artifact in the repository, artifact by artifact in the order of their package
    // names, each from the lowest version to the highest.
    async allReleases(entityManager: EntityManager): Promise<MavenRelease[]> {
        const packageNames: string[] = await this.catalogReader.packageNames(entityManager, this.mount);
        const artifacts: MavenArtifactCoordinate[] = packageNames
            .map((packageName) => MavenReleaseRepository.artifact(packageName))
            .filter((artifact) => artifact !== null);
        const releasesByPackage: Map<string, MavenRelease[]> = await this.releasesByPackage(entityManager, artifacts);
        const result: MavenRelease[] = [...releasesByPackage.values()].flat();
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the published releases of several artifacts, by catalog package name, each from the lowest version to the
    // highest. It reads the database in five queries, however many artifacts and versions there are.
    private async releasesByPackage(entityManager: EntityManager, artifacts: MavenArtifactCoordinate[]): Promise<Map<string, MavenRelease[]>> {
        const result: Map<string, MavenRelease[]> = new Map();
        const packageNames: string[] = artifacts.map((artifact) => MavenReleaseRepository.packageName(artifact));
        const versionsByPackage: Map<string, PublishedVersion[]> = await this.catalogReader.versionsByPackage(entityManager, this.mount, packageNames);
        const versions: PublishedVersion[] = [...versionsByPackage.values()].flat();
        const filesByVersion: Map<string, PublishedFile[]> = await this.catalogReader.filesByVersion(entityManager, versions);
        for (const artifact of artifacts) {
            const packageName: string = MavenReleaseRepository.packageName(artifact);
            const found: MavenRelease[] = [];
            for (const version of versionsByPackage.get(packageName)!) {
                const coordinates: MavenCoordinates = new MavenCoordinates(artifact.groupId, artifact.artifactId, version.version);
                found.push(await this.releaseOf(coordinates, version, filesByVersion.get(version.id)!));
            }
            result.set(packageName, MavenReleaseRepository.ascending(found));
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the published file of a release, or null when the release has no file of that name.
    async file(entityManager: EntityManager, coordinates: MavenCoordinates, fileName: string): Promise<PublishedFile | null> {
        const namespacePath: string = this.mount.resolve(MavenReleaseRepository.relativePath(coordinates, fileName));
        const result: PublishedFile | null = await this.catalogReader.file(entityManager, namespacePath);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the bytes of a published file.
    async read(file: PublishedFile): Promise<Buffer> {
        const result: Buffer = await this.catalogReader.read(file);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the maven-metadata.xml listing an artifact's releases, or null when none is published.
    async metadataXml(entityManager: EntityManager, artifact: MavenArtifactCoordinate): Promise<string | null> {
        const result: string | null = new MavenMetadata(await this.releases(entityManager, artifact)).toXml();
        return result;
    }
}
