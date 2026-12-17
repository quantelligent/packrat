// this is the last sequence number given out in one repository, and how it is stored. A commit locks this row inside
// its database transaction and takes the next number, which makes concurrent commits to one repository take turns.
import * as crypto from "node:crypto";
import {EntitySchema, LockMode} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class CatalogSequenceEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // the counter of a repository, locked for the rest of the caller's transaction; null before its first commit.
    static async findForUpdate(entityManager: EntityManager, repositoryId: string): Promise<CatalogSequenceEntity | null> {
        const result: CatalogSequenceEntity | null = await entityManager.findOne(
            CatalogSequenceEntity,
            {repositoryId},
            {lockMode: LockMode.PESSIMISTIC_WRITE},
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the counter of a repository, null before anything was uploaded to it.
    static async findByRepository(entityManager: EntityManager, repositoryId: string): Promise<CatalogSequenceEntity | null> {
        const result: CatalogSequenceEntity | null = await entityManager.findOne(CatalogSequenceEntity, {repositoryId});
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // make the counter of a repository at its first upload or commit, in the caller's transaction.
    static create(entityManager: EntityManager, repositoryId: string): CatalogSequenceEntity {
        const result: CatalogSequenceEntity = new CatalogSequenceEntity(repositoryId);
        entityManager.persist(result);
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the record's id.
    readonly id: string;
    // the repository.
    readonly repositoryId: string;
    // the last sequence number given out.
    lastSeq: number;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(repositoryId: string) {
        this.id = crypto.randomUUID();
        this.repositoryId = repositoryId;
        this.lastSeq = 0;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // give out the next sequence number.
    takeNext(): number {
        this.lastSeq += 1;
        return this.lastSeq;
    }
}

// =====================================================================================================================
// how a repository's sequence counter is stored.
export const CatalogSequenceEntitySchema: EntitySchema<CatalogSequenceEntity> = new EntitySchema<CatalogSequenceEntity>({
    class: CatalogSequenceEntity,
    tableName: "catalog_sequences",
    properties: {
        id: {
            type: "string",
            primary: true,
        },
        repositoryId: {
            kind: "m:1",
            type: "RepositoryEntity",
            mapToPk: true,
            fieldName: "repository_id",
            unique: "catalog_sequences_repository_uq",
        },
        lastSeq: {
            type: "integer",
        },
    },
});
