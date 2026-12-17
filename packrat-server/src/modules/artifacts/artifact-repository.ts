// this reads the published generic packages from the catalog and their bytes from the blob store. A package version's
// files sit at <package>/<version>/<file> under the module's mount, its buildinfo.json declaration among them; the
// module keeps no storage of its own.
import * as path from "node:path";
import AdmZip from "adm-zip";
import type {CatalogReader, PublishedFile, PublishedVersion} from "@/core/catalog/catalog-reader";
import type {Mount} from "@/core/namespace/mount";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class ArtifactRepository {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the declaration every generic package version carries alongside its files.
    static readonly buildInfoName: string = "buildinfo.json";

    // -----------------------------------------------------------------------------------------------------------------
    // order two versions by their text, as a plain sort of the version strings does.
    private static compareVersionText(a: PublishedVersion, b: PublishedVersion): number {
        let result: number = 0;
        if (a.version < b.version) {
            result = -1;
        }
        else if (a.version > b.version) {
            result = 1;
        }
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
    // the names of the published packages, sorted.
    async packageNames(entityManager: EntityManager): Promise<string[]> {
        const result: string[] = await this.catalogReader.packageNames(entityManager, this.mount);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a package's published versions, sorted as text.
    async versions(entityManager: EntityManager, packageName: string): Promise<string[]> {
        const published: PublishedVersion[] = await this.catalogReader.versions(entityManager, this.mount, packageName);
        const result: string[] = published.map((entry) => entry.version).sort();
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the published versions of several packages, by package name, each sorted by version as text, as versions() sorts
    // them; a package with nothing published has none. It reads them in three queries, however many packages there are.
    async versionsByPackage(entityManager: EntityManager, packageNames: string[]): Promise<Map<string, PublishedVersion[]>> {
        const result: Map<string, PublishedVersion[]> = await this.catalogReader.versionsByPackage(entityManager, this.mount, packageNames);
        for (const published of result.values()) {
            published.sort(ArtifactRepository.compareVersionText);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // one published version, or null when it is not published.
    async version(entityManager: EntityManager, packageName: string, version: string): Promise<PublishedVersion | null> {
        const result: PublishedVersion | null = await this.catalogReader.version(entityManager, this.mount, packageName, version);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a version's files other than its declaration.
    private async artifactFiles(entityManager: EntityManager, packageName: string, version: string): Promise<PublishedFile[]> {
        const files: PublishedFile[] = await this.catalogReader.files(entityManager, this.mount, packageName, version);
        const result: PublishedFile[] = files.filter((file) => path.posix.basename(file.path) !== ArtifactRepository.buildInfoName);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a version's published artifact files other than its buildinfo declaration, sorted by file name.
    async listArtifactFiles(entityManager: EntityManager, packageName: string, version: string): Promise<PublishedFile[]> {
        const files: PublishedFile[] = await this.artifactFiles(entityManager, packageName, version);
        const result: PublishedFile[] = files
            .slice()
            .sort((left, right) => path.posix.basename(left.path).localeCompare(path.posix.basename(right.path)));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the names of a version's artifact files, sorted; none when the version is not published.
    async listArtifacts(entityManager: EntityManager, packageName: string, version: string): Promise<string[]> {
        const files: PublishedFile[] = await this.artifactFiles(entityManager, packageName, version);
        const result: string[] = files.map((file) => path.posix.basename(file.path)).sort();
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // one file of a version, or null when it is not published.
    private async readFile(entityManager: EntityManager, packageName: string, version: string, fileName: string): Promise<Buffer | null> {
        let result: Buffer | null = null;
        const file: PublishedFile | null = await this.catalogReader.file(entityManager, this.mount.resolve(`${packageName}/${version}/${fileName}`));
        if (file !== null) {
            result = await this.catalogReader.read(file);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // one artifact file's bytes, or null when it is not published.
    async readArtifact(entityManager: EntityManager, packageName: string, version: string, fileName: string): Promise<Buffer | null> {
        let result: Buffer | null = null;
        if (fileName !== ArtifactRepository.buildInfoName) {
            result = await this.readFile(entityManager, packageName, version, fileName);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a version's build declaration as JSON text, or null when the version is not published.
    async readBuildInfoJson(entityManager: EntityManager, packageName: string, version: string): Promise<string | null> {
        const bytes: Buffer | null = await this.readFile(entityManager, packageName, version, ArtifactRepository.buildInfoName);
        const result: string | null = bytes !== null ? bytes.toString("utf8") : null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the build declarations of the published versions, by version id, given each package's versions by package name; a
    // version without one has none. It reads them in two queries, however many versions there are, and reads no bytes.
    async buildInfoFiles(entityManager: EntityManager, versionsByPackage: Map<string, PublishedVersion[]>): Promise<Map<string, PublishedFile>> {
        const result: Map<string, PublishedFile> = new Map();
        const versionIdByPath: Map<string, string> = new Map();
        for (const [packageName, versions] of versionsByPackage) {
            for (const published of versions) {
                versionIdByPath.set(this.mount.resolve(`${packageName}/${published.version}/${ArtifactRepository.buildInfoName}`), published.id);
            }
        }
        const filesByPath: Map<string, PublishedFile> = await this.catalogReader.filesAt(entityManager, [...versionIdByPath.keys()]);
        for (const [namespacePath, file] of filesByPath) {
            result.set(versionIdByPath.get(namespacePath)!, file);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the bytes of a build declaration that buildInfoFiles found, as JSON text.
    async readBuildInfoFile(file: PublishedFile): Promise<string> {
        const bytes: Buffer = await this.catalogReader.read(file);
        const result: string = bytes.toString("utf8");
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a ZIP of a version's artifact files under artifacts/, or null when the version is not published.
    async downloadArchive(entityManager: EntityManager, packageName: string, version: string): Promise<Buffer | null> {
        let result: Buffer | null = null;
        const published: PublishedVersion | null = await this.version(entityManager, packageName, version);
        if (published !== null) {
            const zip: AdmZip = new AdmZip();
            for (const file of await this.artifactFiles(entityManager, packageName, version)) {
                zip.addFile(`artifacts/${path.posix.basename(file.path)}`, await this.catalogReader.read(file));
            }
            result = zip.toBuffer();
        }
        return result;
    }
}
