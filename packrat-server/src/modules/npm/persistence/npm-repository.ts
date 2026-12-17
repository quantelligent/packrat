// this reads the published npm packages: which packages, versions and tarballs the catalog records in the module's
// repository, and the manifest kept for each tarball when it was committed. A package is named by its full name, such
// as @example/demo, and a version by its Semantic Versioning text; the tarball bytes are in the blob store.
import * as crypto from "node:crypto";
import type {EntityManager} from "@mikro-orm/sql";
import type {CatalogReader, PublishedFile, PublishedVersion} from "@/core/catalog/catalog-reader";
import type {Mount} from "@/core/namespace/mount";
import {NpmManifestEntity} from "@/modules/npm/persistence/npm-manifest-entity";
import {NpmManifestSchema} from "@/modules/npm/npm-tarball";
import type {NpmManifest, NpmTarball} from "@/modules/npm/npm-tarball";
import {NpmRelease} from "@/modules/npm/npm-release";
import type {NpmPackageName} from "@/modules/npm/npm-package-name";

// =====================================================================================================================
export class NpmRepository {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // what is published.
    private readonly catalogReader: CatalogReader;
    // the repository the packages are published in.
    readonly mount: Mount;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(catalogReader: CatalogReader, mount: Mount) {
        this.catalogReader = catalogReader;
        this.mount = mount;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // keep the manifest and hashes of a tarball under its SHA-256, in the caller's transaction; a second copy of the
    // same bytes adds nothing.
    async rememberManifest(entityManager: EntityManager, tarball: NpmTarball): Promise<void> {
        const sha256: string = crypto.createHash("sha256").update(tarball.bytes).digest("hex");
        const sha1: string = crypto.createHash("sha1").update(tarball.bytes).digest("hex");
        const integrity: string = `sha512-${crypto.createHash("sha512").update(tarball.bytes).digest("base64")}`;
        const kept: NpmManifestEntity | null = await NpmManifestEntity.findBySha256(entityManager, sha256);
        if (kept === null) {
            NpmManifestEntity.create(entityManager, sha256, JSON.stringify(tarball.manifest), sha1, integrity);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a published version, or null when it is not published.
    async version(entityManager: EntityManager, packageName: NpmPackageName, version: string): Promise<PublishedVersion | null> {
        const result: PublishedVersion | null = await this.catalogReader.version(entityManager, this.mount, packageName.fullName, version);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the names of the published packages.
    async packageNames(entityManager: EntityManager): Promise<string[]> {
        const result: string[] = await this.catalogReader.packageNames(entityManager, this.mount);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the published versions of a package, from lowest to highest; none when it is not published.
    async releases(entityManager: EntityManager, packageName: NpmPackageName): Promise<NpmRelease[]> {
        const releasesByPackage: Map<string, NpmRelease[]> = await this.releasesByPackage(entityManager, [packageName]);
        const result: NpmRelease[] = releasesByPackage.get(packageName.fullName) ?? [];
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the published versions of several packages, by full name, each from lowest to highest; a package that is not
    // published has none. It reads them in a fixed number of queries, however many packages there are.
    async releasesByPackage(entityManager: EntityManager, packageNames: NpmPackageName[]): Promise<Map<string, NpmRelease[]>> {
        const fullNames: string[] = packageNames.map((packageName) => packageName.fullName);
        const versionsByPackage: Map<string, PublishedVersion[]> = await this.catalogReader.versionsByPackage(
            entityManager,
            this.mount,
            fullNames,
        );
        const result: Map<string, NpmRelease[]> = await this.read(entityManager, packageNames, versionsByPackage);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // one published version, or null when it is not published.
    async release(entityManager: EntityManager, packageName: NpmPackageName, version: string): Promise<NpmRelease | null> {
        let result: NpmRelease | null = null;
        const published: PublishedVersion | null = await this.version(entityManager, packageName, version);
        if (published !== null) {
            const versionsByPackage: Map<string, PublishedVersion[]> = new Map([[packageName.fullName, [published]]]);
            const releasesByPackage: Map<string, NpmRelease[]> = await this.read(entityManager, [packageName], versionsByPackage);
            const releases: NpmRelease[] = releasesByPackage.get(packageName.fullName) ?? [];
            result = releases.length > 0 ? releases[0] : null;
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the published versions of the packages, by full name, each with its tarball and the manifest kept for it, from
    // lowest to highest; a version without a tarball is left out. It reads the files of every version in one go, and
    // the manifests of every tarball in one query.
    private async read(
        entityManager: EntityManager,
        packageNames: NpmPackageName[],
        versionsByPackage: Map<string, PublishedVersion[]>,
    ): Promise<Map<string, NpmRelease[]>> {
        const result: Map<string, NpmRelease[]> = new Map(packageNames.map((packageName) => [packageName.fullName, []]));
        const versions: PublishedVersion[] = [...versionsByPackage.values()].flat();
        const filesByVersion: Map<string, PublishedFile[]> = await this.catalogReader.filesByVersion(entityManager, versions);

        // the tarball of each version, by version id; a version without one has none
        const tarballByVersion: Map<string, PublishedFile> = new Map();
        for (const packageName of packageNames) {
            const published: PublishedVersion[] = versionsByPackage.get(packageName.fullName) ?? [];
            for (const version of published) {
                const files: PublishedFile[] = filesByVersion.get(version.id) ?? [];
                const tarball: PublishedFile | undefined = files.find((file) => file.path.endsWith(`/${packageName.tarballName(version.version)}`));
                if (tarball !== undefined) {
                    tarballByVersion.set(version.id, tarball);
                }
            }
        }

        const tarballs: PublishedFile[] = [...tarballByVersion.values()];
        const rows: NpmManifestEntity[] = await NpmManifestEntity.listBySha256s(entityManager, tarballs.map((file) => file.sha256));
        const manifestBySha256: Map<string, NpmManifestEntity> = new Map(rows.map((row) => [row.sha256, row]));
        for (const packageName of packageNames) {
            const published: PublishedVersion[] = versionsByPackage.get(packageName.fullName) ?? [];
            const releases: NpmRelease[] = result.get(packageName.fullName)!;
            for (const version of published) {
                const tarball: PublishedFile | undefined = tarballByVersion.get(version.id);
                if (tarball !== undefined) {
                    const row: NpmManifestEntity | undefined = manifestBySha256.get(tarball.sha256);
                    if (row === undefined) {
                        throw new Error("missing_npm_manifest");
                    }
                    const manifest: NpmManifest = NpmManifestSchema.parse(JSON.parse(row.manifestText));
                    releases.push(new NpmRelease(packageName, version, tarball, manifest, row.sha1, row.integrity));
                }
            }
            releases.sort((a, b) => a.version.compare(b.version));
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a published tarball's bytes, checked against its hash.
    async download(release: NpmRelease): Promise<Buffer> {
        const result: Buffer = await this.catalogReader.read(release.tarball);
        return result;
    }
}
