// this is a published file and how it is stored. A withdrawal can record the transaction and sequence number that
// removed it; an administrator's safety-checked Maven deletion removes its row instead.
import {BigIntType, EntitySchema} from "@mikro-orm/core";
import {TransactionEntity} from "@/core/transactions/transaction-entity";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
// what a published file is recorded with.
export type CatalogFileEntityInput = {
    repositoryId: string;
    versionId: string;
    path: string;
    sha256: string;
    size: number;
    addedTxn: string;
    addedSeq: number;
};

// =====================================================================================================================
export class CatalogFileEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // make a published file in the caller's transaction.
    static create(entityManager: EntityManager, input: CatalogFileEntityInput): CatalogFileEntity {
        const result: CatalogFileEntity = new CatalogFileEntity(input);
        entityManager.persist(result);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the live file at a namespace path, null when nothing is published there.
    static async findLive(entityManager: EntityManager, path: string): Promise<CatalogFileEntity | null> {
        const result: CatalogFileEntity | null = await entityManager.findOne(
            CatalogFileEntity,
            {
                path,
                removedSeq: null,
            },
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the live files of a version, sorted by path.
    static async listLiveByVersion(entityManager: EntityManager, versionId: string): Promise<CatalogFileEntity[]> {
        const result: CatalogFileEntity[] = await entityManager.find(
            CatalogFileEntity,
            {
                versionId,
                removedSeq: null,
            },
            {orderBy: {path: "asc"}},
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the live files of several versions, sorted by path.
    static async listLiveByVersions(entityManager: EntityManager, versionIds: string[]): Promise<CatalogFileEntity[]> {
        const result: CatalogFileEntity[] = await entityManager.find(
            CatalogFileEntity,
            {
                versionId: {$in: versionIds},
                removedSeq: null,
            },
            {orderBy: {path: "asc"}},
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the live files at the namespace paths; a path with nothing published there has none.
    static async listLiveByPaths(entityManager: EntityManager, paths: string[]): Promise<CatalogFileEntity[]> {
        const result: CatalogFileEntity[] = await entityManager.find(
            CatalogFileEntity,
            {
                path: {$in: paths},
                removedSeq: null,
            },
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // every file of the versions, including historical rows, for an administrator's deliberate deletion.
    static async listByVersions(entityManager: EntityManager, versionIds: string[]): Promise<CatalogFileEntity[]> {
        const result: CatalogFileEntity[] = await entityManager.find(CatalogFileEntity, {versionId: {$in: versionIds}});
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the files, live or removed, whose bytes have any of the hashes.
    static async listBySha256s(entityManager: EntityManager, sha256s: string[]): Promise<CatalogFileEntity[]> {
        const result: CatalogFileEntity[] = await entityManager.find(CatalogFileEntity, {sha256: {$in: sha256s}});
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the file's number, assigned by the database.
    readonly id!: number;
    // the repository holding the file.
    readonly repositoryId: string;
    // the package version the file belongs to.
    readonly versionId: string;
    // the file's full namespace path.
    readonly path: string;
    // the blob holding the file's bytes.
    readonly sha256: string;
    // the file's size in bytes.
    readonly size: number;
    // the transaction that published the file.
    readonly addedTxn: string;
    // the repository's sequence number at that commit.
    readonly addedSeq: number;
    // the transaction that withdrew the file.
    removedTxn: string | null;
    // the repository's sequence number at that withdrawal.
    removedSeq: number | null;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(input: CatalogFileEntityInput) {
        this.repositoryId = input.repositoryId;
        this.versionId = input.versionId;
        this.path = input.path;
        this.sha256 = input.sha256;
        this.size = input.size;
        this.addedTxn = input.addedTxn;
        this.addedSeq = input.addedSeq;
        this.removedTxn = null;
        this.removedSeq = null;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // remove this file before its version, in the administrator's transaction.
    delete(entityManager: EntityManager): void {
        entityManager.remove(this);
    }
}

// =====================================================================================================================
// how a published file is stored.
export const CatalogFileEntitySchema: EntitySchema<CatalogFileEntity> = new EntitySchema<CatalogFileEntity>({
    class: CatalogFileEntity,
    tableName: "catalog_files",
    properties: {
        id: {
            type: "integer",
            primary: true,
            autoincrement: true,
        },
        repositoryId: {
            kind: "m:1",
            type: "RepositoryEntity",
            mapToPk: true,
            fieldName: "repository_id",
        },
        versionId: {
            kind: "m:1",
            type: "CatalogVersionEntity",
            mapToPk: true,
            fieldName: "version_id",
        },
        path: {
            type: "text",
        },
        sha256: {
            type: "string",
            index: "catalog_files_sha256_idx",
        },
        size: {
            type: new BigIntType("number"),
        },
        addedTxn: {
            kind: "m:1",
            type: "TransactionEntity",
            mapToPk: true,
            fieldName: "added_txn",
        },
        addedSeq: {
            type: "integer",
        },
        removedTxn: {
            kind: "m:1",
            type: "TransactionEntity",
            mapToPk: true,
            nullable: true,
            fieldName: "removed_txn",
        },
        removedSeq: {
            type: "integer",
            nullable: true,
        },
    },
    uniques: [
        {
            name: "catalog_files_live_path_uq",
            properties: ["path"],
            where: {removedSeq: null},
        },
    ],
});
