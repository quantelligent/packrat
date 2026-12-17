// a blob known to one OCI repository; equal digests share bytes on disk but keep separate repository access records.
import * as crypto from "node:crypto";
import {EntitySchema} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class OciBlobEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    static create(entityManager: EntityManager, repositoryName: string, digest: string, size: number): OciBlobEntity {
        const result: OciBlobEntity = new OciBlobEntity(repositoryName, digest, size, new Date());
        entityManager.persist(result);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    static async findByRepositoryAndDigest(
        entityManager: EntityManager,
        repositoryName: string,
        digest: string,
    ): Promise<OciBlobEntity | null> {
        const result: OciBlobEntity | null = await entityManager.findOne(OciBlobEntity, {repositoryName, digest});
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    static async listByRepositoryAndDigests(
        entityManager: EntityManager,
        repositoryName: string,
        digests: string[],
    ): Promise<OciBlobEntity[]> {
        const result: OciBlobEntity[] = await entityManager.find(
            OciBlobEntity,
            {
                repositoryName,
                digest: {$in: [...new Set(digests)]},
            },
        );
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // generated record id.
    readonly id: string;
    // slash-separated OCI repository name.
    readonly repositoryName: string;
    // algorithm-prefixed content digest.
    readonly digest: string;
    // exact content length in bytes.
    readonly size: number;
    // when this repository first received the blob.
    readonly createdAt: Date;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(repositoryName: string, digest: string, size: number, createdAt: Date) {
        this.id = crypto.randomUUID();
        this.repositoryName = repositoryName;
        this.digest = digest;
        this.size = size;
        this.createdAt = createdAt;
    }
}

// =====================================================================================================================
export const OciBlobEntitySchema: EntitySchema<OciBlobEntity> = new EntitySchema<OciBlobEntity>({
    class: OciBlobEntity,
    tableName: "oci_blobs",
    properties: {
        id: {
            type: "string",
            primary: true,
        },
        repositoryName: {
            type: "string",
        },
        digest: {
            type: "string",
        },
        size: {
            type: "integer",
        },
        createdAt: {
            type: "Date",
        },
    },
    uniques: [
        {
            name: "oci_blobs_repository_digest_uq",
            properties: ["repositoryName", "digest"],
        },
    ],
});
