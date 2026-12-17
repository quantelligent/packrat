// this is one committed transaction in one repository it wrote to, and how it is stored; seq numbers a repository's
// changes in order.
import * as crypto from "node:crypto";
import {EntitySchema} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class CatalogCommitEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // make the record that a transaction committed to a repository with a sequence number, in the caller's
    // transaction.
    static create(entityManager: EntityManager, repositoryId: string, seq: number, transactionId: string): CatalogCommitEntity {
        const result: CatalogCommitEntity = new CatalogCommitEntity(repositoryId, seq, transactionId);
        entityManager.persist(result);
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the record's id.
    readonly id: string;
    // the repository written to.
    readonly repositoryId: string;
    // the change's number in that repository.
    readonly seq: number;
    // the committed transaction.
    readonly transactionId: string;
    // when it was committed.
    readonly committedAt: Date;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(repositoryId: string, seq: number, transactionId: string) {
        this.id = crypto.randomUUID();
        this.repositoryId = repositoryId;
        this.seq = seq;
        this.transactionId = transactionId;
        this.committedAt = new Date();
    }
}

// =====================================================================================================================
// how a repository's commit is stored.
export const CatalogCommitEntitySchema: EntitySchema<CatalogCommitEntity> = new EntitySchema<CatalogCommitEntity>({
    class: CatalogCommitEntity,
    tableName: "catalog_commits",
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
        },
        seq: {
            type: "integer",
        },
        transactionId: {
            kind: "m:1",
            type: "TransactionEntity",
            mapToPk: true,
            fieldName: "transaction_id",
        },
        committedAt: {
            type: "Date",
        },
    },
    uniques: [
        {
            name: "catalog_commits_repository_seq_uq",
            properties: ["repositoryId", "seq"],
        },
        {
            name: "catalog_commits_repository_transaction_uq",
            properties: ["repositoryId", "transactionId"],
        },
    ],
});
