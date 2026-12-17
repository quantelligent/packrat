// this reads the published NuGet packages: which packages, versions and archives the catalog records in the module's
// repository, and the Nuspec kept for each archive when it was committed. A package is named by its lower-cased id and
// a version by its normalized, lower-cased form; the archive bytes are in the blob store. The module copies nothing at
// commit.
import type {EntityManager} from "@mikro-orm/sql";
import * as crypto from "node:crypto";
import * as path from "node:path";
import type {CatalogReader, PublishedFile, PublishedVersion} from "@/core/catalog/catalog-reader";
import type {Mount} from "@/core/namespace/mount";
import {NugetPackage} from "@/modules/nuget/nuget-package";
import {NugetVersion} from "@/modules/nuget/nuget-version";
import {NugetNuspecEntity} from "@/modules/nuget/persistence/nuget-nuspec-entity";

// =====================================================================================================================
export class NugetRepository {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // the normalized form of a version named in a request, or null when it is not a NuGet version.
    private static versionKey(version: string): string | null {
        const parsed: NugetVersion = new NugetVersion(version);
        const result: string | null = parsed.isValid ? parsed.key : null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // order packages from the lowest version to the highest.
    private static ascending(packages: NugetPackage[]): NugetPackage[] {
        const result: NugetPackage[] = packages.slice().sort((a, b) => {
            const result: number = new NugetVersion(a.manifest.version).compare(new NugetVersion(b.manifest.version));
            return result;
        });
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // what is published.
    private readonly catalogReader: CatalogReader;
    // the repository the packages are published in.
    private readonly mount: Mount;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(catalogReader: CatalogReader, mount: Mount) {
        this.catalogReader = catalogReader;
        this.mount = mount;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // keep the Nuspec of an archive under the archive's hash, in the caller's transaction; a second copy of the same
    // bytes adds nothing.
    async rememberNuspec(entityManager: EntityManager, nugetPackage: NugetPackage): Promise<void> {
        const sha256: string = crypto.createHash("sha256").update(nugetPackage.toBuffer()).digest("hex");
        const kept: NugetNuspecEntity | null = await NugetNuspecEntity.findBySha256(entityManager, sha256);
        if (kept === null) {
            NugetNuspecEntity.create(entityManager, sha256, nugetPackage.nuspec);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a published version, or null when it is not published; the version may be written in any equivalent form.
    async version(entityManager: EntityManager, packageId: string, version: string): Promise<PublishedVersion | null> {
        let result: PublishedVersion | null = null;
        const key: string | null = NugetRepository.versionKey(version);
        if (key !== null) {
            result = await this.catalogReader.version(entityManager, this.mount, packageId.toLowerCase(), key);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // every published version of every package, each package's versions from lowest to highest.
    async list(entityManager: EntityManager): Promise<NugetPackage[]> {
        const packageNames: string[] = await this.catalogReader.packageNames(entityManager, this.mount);
        const packagesByName: Map<string, NugetPackage[]> = await this.packagesByName(entityManager, packageNames);
        const result: NugetPackage[] = [...packagesByName.values()].flat();
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the published versions of a package, from lowest to highest; none when it is not published.
    async versions(entityManager: EntityManager, packageId: string): Promise<NugetPackage[]> {
        const packageName: string = packageId.toLowerCase();
        const packagesByName: Map<string, NugetPackage[]> = await this.packagesByName(entityManager, [packageName]);
        const result: NugetPackage[] = packagesByName.get(packageName) ?? [];
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // one published version of a package, or null when it is not published; the version may be written in any
    // equivalent form, such as 1.0 for 1.0.0.
    async find(entityManager: EntityManager, packageId: string, version: string): Promise<NugetPackage | null> {
        let result: NugetPackage | null = null;
        const key: string | null = NugetRepository.versionKey(version);
        if (key !== null) {
            const files: PublishedFile[] = await this.catalogReader.files(entityManager, this.mount, packageId.toLowerCase(), key);
            const packageByPath: Map<string, NugetPackage> = await this.packagesByPath(entityManager, files);
            const found: NugetPackage[] = [...packageByPath.values()];
            result = found.length > 0 ? found[0] : null;
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the published versions of several packages, by lower-cased id, each from lowest to highest; a package that is not
    // published has none. It reads them in a fixed number of queries, however many packages there are.
    private async packagesByName(entityManager: EntityManager, packageNames: string[]): Promise<Map<string, NugetPackage[]>> {
        const result: Map<string, NugetPackage[]> = new Map();
        const versionsByPackage: Map<string, PublishedVersion[]> = await this.catalogReader.versionsByPackage(
            entityManager,
            this.mount,
            packageNames,
        );
        const versions: PublishedVersion[] = [...versionsByPackage.values()].flat();
        const filesByVersion: Map<string, PublishedFile[]> = await this.catalogReader.filesByVersion(entityManager, versions);

        // the files of each package, across its versions in the order they were published
        const filesByPackage: Map<string, PublishedFile[]> = new Map();
        for (const [packageName, published] of versionsByPackage) {
            const files: PublishedFile[] = published.flatMap((version) => filesByVersion.get(version.id) ?? []);
            filesByPackage.set(packageName, files);
        }

        const allFiles: PublishedFile[] = [...filesByPackage.values()].flat();
        const packageByPath: Map<string, NugetPackage> = await this.packagesByPath(entityManager, allFiles);
        for (const [packageName, files] of filesByPackage) {
            const found: NugetPackage[] = [];
            for (const file of files) {
                const nugetPackage: NugetPackage | undefined = packageByPath.get(file.path);
                if (nugetPackage !== undefined) {
                    found.push(nugetPackage);
                }
            }
            result.set(packageName, NugetRepository.ascending(found));
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the published archives among the files, each with the Nuspec kept for it, by path, in the order of the files.
    private async packagesByPath(entityManager: EntityManager, files: PublishedFile[]): Promise<Map<string, NugetPackage>> {
        const result: Map<string, NugetPackage> = new Map();
        const archives: PublishedFile[] = files.filter((file) => path.posix.extname(file.path) === ".nupkg");
        const rows: NugetNuspecEntity[] = await NugetNuspecEntity.listBySha256s(entityManager, archives.map((file) => file.sha256));
        const nuspecs: Map<string, string> = new Map(rows.map((row) => [row.sha256, row.nuspecText]));
        for (const file of archives) {
            const nuspec: string | undefined = nuspecs.get(file.sha256);
            if (nuspec === undefined) {
                throw new Error("missing_nuget_nuspec");
            }
            result.set(file.path, NugetPackage.fromPublished(nuspec, file));
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a published archive's bytes, checked against its hash.
    async download(nugetPackage: NugetPackage): Promise<Buffer> {
        if (nugetPackage.published === null) {
            throw new Error("package_not_found");
        }
        const result: Buffer = await this.catalogReader.read(nugetPackage.published);
        return result;
    }
}
