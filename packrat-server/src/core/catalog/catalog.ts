// this records what each committed transaction published: its packages, versions and files, and a sequence number in
// every repository it wrote to. It runs inside the database transaction that marks the transaction committed, so a
// transaction's files enter the catalog together with its status, or not at all.
import type {EntityManager} from "@mikro-orm/sql";
import {TransactionError, Transaction, TransactionFile, TransactionGroup} from "@/core/transactions/transaction";
import {CatalogPackageEntity} from "@/core/catalog/catalog-package-entity";
import {CatalogVersionEntity} from "@/core/catalog/catalog-version-entity";
import {CatalogFileEntity} from "@/core/catalog/catalog-file-entity";
import {CatalogCommitEntity} from "@/core/catalog/catalog-commit-entity";
import {CatalogSequenceEntity} from "@/core/catalog/catalog-sequence-entity";
import {RepositoryEntity} from "@/core/namespace/repository-entity";
import type {Mount} from "@/core/namespace/mount";

// =====================================================================================================================
export class Catalog {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // what a package is found by in memory: its repository and its name.
    private static packageKey(repositoryId: string, packageName: string): string {
        const result: string = JSON.stringify([repositoryId, packageName]);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the repositories at the mounts, by mount path, sorted by path; every mount must have one, since the server makes
    // them when it opens and an administrator's new repository is made with its record.
    private static async repositoriesOf(entityManager: EntityManager, mounts: Mount[]): Promise<Map<string, RepositoryEntity>> {
        const found: RepositoryEntity[] = await RepositoryEntity.listByMounts(entityManager, mounts);
        const sorted: RepositoryEntity[] = [...found].sort((left, right) => left.path().localeCompare(right.path()));
        const result: Map<string, RepositoryEntity> = new Map(sorted.map((repository) => [repository.path(), repository]));
        const unknownPaths: string[] = mounts.map((mount) => mount.path).filter((path) => !result.has(path));
        if (unknownPaths.length > 0) {
            throw new Error(`unknown_repository: ${unknownPaths.join(", ")}`);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the mounts a transaction writes to.
    private static mountsOf(groups: TransactionGroup[]): Mount[] {
        const result: Mount[] = [...new Map(groups.map((group) => [group.mount.path, group.mount])).values()];
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // what a version is found by in memory: its package and its version string.
    private static versionKey(packageId: string, version: string): string {
        const result: string = JSON.stringify([packageId, version]);
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // make the counter of a repository the first time anything is uploaded to it, in the caller's transaction, so that
    // the commits that follow have a counter to take turns on.
    async prepareRepository(entityManager: EntityManager, mount: Mount): Promise<void> {
        const repositories: Map<string, RepositoryEntity> = await Catalog.repositoriesOf(entityManager, [mount]);
        const repositoryId: string = repositories.get(mount.path)!.id;
        const counter: CatalogSequenceEntity | null = await CatalogSequenceEntity.findByRepository(entityManager, repositoryId);
        if (counter === null) {
            CatalogSequenceEntity.create(entityManager, repositoryId);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // lock the counters of the repositories a commit writes to, in sorted order, for the rest of the caller's
    // transaction, so that commits to one repository take turns from before they are validated: the second then sees
    // what the first published. A repository that has never been committed to has no counter yet to lock.
    async lockRepositories(entityManager: EntityManager, committed: Transaction): Promise<void> {
        const repositories: Map<string, RepositoryEntity> = await Catalog.repositoriesOf(entityManager, Catalog.mountsOf(committed.groups()));
        for (const repository of repositories.values()) {
            await CatalogSequenceEntity.findForUpdate(entityManager, repository.id);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // record every file of a committed transaction, inside the caller's database transaction; repositories are
    // numbered in sorted order so that two commits writing to the same repositories cannot deadlock. The modules
    // named in sealedModules seal their versions: once published, a version takes no files from another transaction.
    async record(entityManager: EntityManager, committed: Transaction, sealedModules: ReadonlySet<string>): Promise<void> {
        const groups: TransactionGroup[] = committed.groups();
        const repositories: Map<string, RepositoryEntity> = await Catalog.repositoriesOf(entityManager, Catalog.mountsOf(groups));
        const sequences: Map<string, number> = new Map();
        for (const repository of repositories.values()) {
            const counter: CatalogSequenceEntity = await CatalogSequenceEntity.findForUpdate(entityManager, repository.id)
                ?? CatalogSequenceEntity.create(entityManager, repository.id);
            const sequence: number = counter.takeNext();
            CatalogCommitEntity.create(entityManager, repository.id, sequence, committed.id);
            sequences.set(repository.path(), sequence);
        }

        // what is already published is read once for all the groups: their packages, those packages' versions, and the
        // live files at their paths; what the groups make is added to the maps as they go.
        const packages: Map<string, CatalogPackageEntity> = await this.existingPackages(entityManager, repositories, groups);
        const packageIds: string[] = [...packages.values()].map((catalogPackage) => catalogPackage.id);
        const versionTexts: string[] = groups.map((group) => group.package.version);
        const foundVersions: CatalogVersionEntity[] = await CatalogVersionEntity.listByPackagesAndVersions(entityManager, packageIds, versionTexts);
        const versions: Map<string, CatalogVersionEntity> = new Map(foundVersions.map((found) => [Catalog.versionKey(found.packageId, found.version), found]));
        const paths: string[] = groups.flatMap((group) => group.files.map((file) => file.path));
        const liveFiles: CatalogFileEntity[] = await CatalogFileEntity.listLiveByPaths(entityManager, paths);
        const liveByPath: Map<string, CatalogFileEntity> = new Map(liveFiles.map((live) => [live.path, live]));
        for (const group of groups) {
            const repositoryId: string = repositories.get(group.mount.path)!.id;
            const packageId: string = this.packageId(entityManager, packages, repositoryId, group);
            const versionId: string = this.versionId(entityManager, versions, packageId, group, committed, sealedModules.has(group.mount.moduleName));
            const sequence: number = sequences.get(group.mount.path) ?? 0;
            for (const file of group.files) {
                this.addFile(entityManager, liveByPath.get(file.path), repositoryId, versionId, file, committed, sequence);
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the packages the groups belong to that are already published, by packageKey; one query for each repository the
    // groups write to.
    private async existingPackages(entityManager: EntityManager, repositories: Map<string, RepositoryEntity>, groups: TransactionGroup[]): Promise<Map<string, CatalogPackageEntity>> {
        const result: Map<string, CatalogPackageEntity> = new Map();
        const packageNamesByRepository: Map<string, string[]> = new Map();
        for (const group of groups) {
            const repositoryId: string = repositories.get(group.mount.path)!.id;
            const packageNames: string[] = packageNamesByRepository.get(repositoryId) ?? [];
            packageNames.push(group.package.name);
            packageNamesByRepository.set(repositoryId, packageNames);
        }
        for (const [repositoryId, packageNames] of packageNamesByRepository) {
            const found: CatalogPackageEntity[] = await CatalogPackageEntity.listByNames(entityManager, repositoryId, packageNames);
            for (const catalogPackage of found) {
                result.set(Catalog.packageKey(catalogPackage.repositoryId, catalogPackage.name), catalogPackage);
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the package's id, making the package the first time any version of it is published; a package made here joins
    // packages, so that a later group of the same package finds it.
    private packageId(entityManager: EntityManager, packages: Map<string, CatalogPackageEntity>, repositoryId: string, group: TransactionGroup): string {
        const key: string = Catalog.packageKey(repositoryId, group.package.name);
        let found: CatalogPackageEntity | undefined = packages.get(key);
        if (found === undefined) {
            found = CatalogPackageEntity.create(entityManager, repositoryId, group.package.name);
            packages.set(key, found);
        }
        const result: string = found.id;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the version's id; a version that already exists keeps the transaction that first published it, and a sealed one
    // accepts no files from any other transaction. A version made here joins versions.
    private versionId(entityManager: EntityManager, versions: Map<string, CatalogVersionEntity>, packageId: string, group: TransactionGroup, committed: Transaction, isSealed: boolean): string {
        let result: string;
        const key: string = Catalog.versionKey(packageId, group.package.version);
        const found: CatalogVersionEntity | undefined = versions.get(key);
        if (found !== undefined) {
            const isOtherTransaction: boolean = found.createdTxn !== committed.id;
            if (isSealed && isOtherTransaction) {
                throw new TransactionError(409, "version_exists", [`${group.package.name} ${group.package.version} is already published.`]);
            }
            result = found.id;
        }
        else {
            const created: CatalogVersionEntity = CatalogVersionEntity.create(entityManager, packageId, group.package.version, committed.id);
            versions.set(key, created);
            result = created.id;
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a published file is never replaced: the same bytes at the same path are already there, different bytes conflict.
    private addFile(entityManager: EntityManager, live: CatalogFileEntity | undefined, repositoryId: string, versionId: string, file: TransactionFile, committed: Transaction, sequence: number): void {
        if (live === undefined) {
            CatalogFileEntity.create(
                entityManager,
                {
                    repositoryId,
                    versionId,
                    path: file.path,
                    sha256: file.sha256,
                    size: file.size,
                    addedTxn: committed.id,
                    addedSeq: sequence,
                },
            );
        }
        else if (live.sha256 !== file.sha256) {
            throw new TransactionError(409, "file_already_exists", [`${file.path} is already published with different content.`]);
        }
    }
}
