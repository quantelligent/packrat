// this adapts standard Twine uploads to the shared transaction lifecycle. Python archives are checked when received
// and rechecked from staging at commit, where the metadata read from each is kept for the index; the catalog record
// publishes them, so the module copies nothing. A release accepts more files later, such as another platform's wheel.
import * as path from "node:path";
import {TransactionError, Transaction, TransactionGroup} from "@/core/transactions/transaction";
import type {AcceptedUpload, IncomingFile, TransactionPublisher} from "@/core/transactions/transaction-publisher";
import type {TransactionStore} from "@/core/transactions/transaction-store";
import {PypiDistribution} from "@/modules/pypi/model/pypi-distribution";
import {PypiUploadInput} from "@/modules/pypi/model/pypi-upload-input";
import type {PypiRepository} from "@/modules/pypi/persistence/pypi-repository";
import type {Mount} from "@/core/namespace/mount";
import type {PublishedFile} from "@/core/catalog/catalog-reader";
import {PypiUploadService} from "@/modules/pypi/pypi-upload-service";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class PypiTransactionPublisher implements TransactionPublisher {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    readonly moduleName: string = "pypi";
    readonly areVersionsSealed: boolean = false;
    // the published packages, read to refuse a file name already published with other bytes, and where file metadata
    // is kept.
    private readonly pypiRepository: PypiRepository;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(pypiRepository: PypiRepository) {
        this.pypiRepository = pypiRepository;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // check the standard form against the uploaded archive, written under its distribution file name, before recording
    // it as received.
    async inspect(entityManager: EntityManager, _transaction: Transaction, _mount: Mount, file: IncomingFile): Promise<AcceptedUpload> {
        if (file.path.includes("/")) {
            throw new TransactionError(400, "invalid_distribution_filename");
        }
        const distribution: PypiDistribution = await PypiDistribution.fromUpload(file.path, file.buffer)
                .catch(() => {
            throw new TransactionError(400, "invalid_package_archive_or_metadata");
        });
        PypiUploadService.validate(PypiUploadInput.fromForm(file.input), distribution);
        const result: AcceptedUpload = {
            package: {
                name: distribution.metadata.project.normalizedName,
                version: distribution.metadata.version.key,
            },
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // check every file of the release and refuse a file name already published with other bytes, then keep each
    // file's metadata for the index; the catalog checks the file names again when it records them.
    async validate(entityManager: EntityManager, transaction: Transaction, group: TransactionGroup, transactionStore: TransactionStore): Promise<void> {
        const fileNames: string[] = group.files.map((file) => path.posix.basename(file.path));
        const publishedByFileName: Map<string, PublishedFile> = await this.pypiRepository.publishedByFileName(entityManager, fileNames);
        const distributions: PypiDistribution[] = [];
        for (const file of group.files) {
            const fileName: string = path.posix.basename(file.path);
            const distribution: PypiDistribution = await PypiDistribution.fromUpload(fileName, await transactionStore.readFile(transaction, file.path));
            const isSameRelease: boolean = distribution.metadata.project.normalizedName === group.package.name
                && distribution.metadata.version.key === group.package.version;
            if (!isSameRelease) {
                throw new TransactionError(400, "package_identity_mismatch");
            }
            const existing: PublishedFile | undefined = publishedByFileName.get(fileName);
            const isOtherBytes: boolean = existing !== undefined && existing.sha256 !== distribution.sha256;
            if (isOtherBytes) {
                throw new TransactionError(409, "file_already_exists");
            }
            distributions.push(distribution);
        }
        await this.pypiRepository.rememberMetadata(entityManager, distributions);
    }
}
