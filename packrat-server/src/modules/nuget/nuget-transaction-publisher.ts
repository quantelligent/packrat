// this connects NuGet packages to the shared upload lifecycle. A pushed archive is written to
// <id>/<version>/<id>.<version>.nupkg under the NuGet mount, with the lower-cased id and the normalized, lower-cased
// version, and checked when it arrives and again at commit, where its Nuspec is kept for listings; the catalog record
// publishes it, so the module copies nothing. A published version is sealed.
import * as path from "node:path";
import {TransactionError, Transaction, TransactionFile, TransactionGroup} from "@/core/transactions/transaction";
import type {AcceptedUpload, IncomingFile, TransactionPublisher} from "@/core/transactions/transaction-publisher";
import type {TransactionStore} from "@/core/transactions/transaction-store";
import type {Mount} from "@/core/namespace/mount";
import type {PublishedVersion} from "@/core/catalog/catalog-reader";
import * as pathSegments from "@/core/namespace/path-segments";
import {NugetPackage} from "@/modules/nuget/nuget-package";
import type {NugetRepository} from "@/modules/nuget/persistence/nuget-repository";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class NugetTransactionPublisher implements TransactionPublisher {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // read a package archive, reporting an unreadable one, or one whose id or version cannot name a path, as a fixable
    // upload error.
    private static parse(bytes: Buffer): NugetPackage {
        const result: NugetPackage | null = NugetPackage.fromBuffer(bytes);
        if (result === null) {
            throw new TransactionError(400, "invalid_package");
        }
        const isNameSafe: boolean = pathSegments.isSafeSegment(result.key) && pathSegments.isSafeSegment(result.versionKey);
        if (!isNameSafe) {
            throw new TransactionError(400, "invalid_package");
        }
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    readonly moduleName: string = "nuget";
    readonly areVersionsSealed: boolean = true;
    // the published packages, read to refuse a version that is already published before commit, and where each
    // archive's Nuspec is kept.
    private readonly nugetRepository: NugetRepository;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(nugetRepository: NugetRepository) {
        this.nugetRepository = nugetRepository;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // refuse a version another transaction already published; the catalog checks this again when it records the file.
    private async requireUnpublished(entityManager: EntityManager, transaction: Transaction, nugetPackage: NugetPackage): Promise<void> {
        const published: PublishedVersion | null = await this.nugetRepository.version(entityManager, nugetPackage.key, nugetPackage.versionKey);
        const isPublishedByOther: boolean = published !== null && published.transactionId !== transaction.id;
        if (isPublishedByOther) {
            throw new TransactionError(409, "version_exists", [`${nugetPackage.manifest.id} ${nugetPackage.manifest.version} is already published.`]);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a package archive must sit at the path its own id and version name, and that version must not be published yet.
    async inspect(entityManager: EntityManager, transaction: Transaction, _mount: Mount, file: IncomingFile): Promise<AcceptedUpload> {
        const nugetPackage: NugetPackage = NugetTransactionPublisher.parse(file.buffer);
        if (file.path !== nugetPackage.archivePath) {
            throw new TransactionError(400, "invalid_file_name", [`A NuGet archive is written to ${nugetPackage.archivePath}.`]);
        }
        await this.requireUnpublished(entityManager, transaction, nugetPackage);
        const result: AcceptedUpload = {
            package: {
                name: nugetPackage.key,
                version: nugetPackage.versionKey,
            },
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the one archive of a package version, read back from staging.
    private async archive(transaction: Transaction, group: TransactionGroup, transactionStore: TransactionStore): Promise<NugetPackage> {
        const archives: TransactionFile[] = group.files.filter((file) => path.posix.extname(file.path) === ".nupkg");
        const isOneArchive: boolean = archives.length === 1 && group.files.length === 1;
        if (!isOneArchive) {
            throw new TransactionError(400, "invalid_package", ["A NuGet package version is published from exactly one archive."]);
        }
        const result: NugetPackage = NugetTransactionPublisher.parse(await transactionStore.readFile(transaction, archives[0].path));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the version must still be unpublished; then its Nuspec is kept, before the catalog makes the archive visible.
    async validate(entityManager: EntityManager, transaction: Transaction, group: TransactionGroup, transactionStore: TransactionStore): Promise<void> {
        const nugetPackage: NugetPackage = await this.archive(transaction, group, transactionStore);
        const isSameVersion: boolean = nugetPackage.key === group.package.name && nugetPackage.versionKey === group.package.version;
        if (!isSameVersion) {
            throw new TransactionError(400, "package_identity_mismatch");
        }
        await this.requireUnpublished(entityManager, transaction, nugetPackage);
        await this.nugetRepository.rememberNuspec(entityManager, nugetPackage);
    }
}
