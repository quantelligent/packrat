// a mutable tag in one OCI repository, pointing at an immutable manifest digest.
import * as crypto from "node:crypto";
import {EntitySchema} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class OciTagEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    static create(entityManager: EntityManager, repositoryName: string, name: string, manifestDigest: string): OciTagEntity {
        const result: OciTagEntity = new OciTagEntity(repositoryName, name, manifestDigest, new Date());
        entityManager.persist(result);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    static async findByRepositoryAndName(
        entityManager: EntityManager,
        repositoryName: string,
        name: string,
    ): Promise<OciTagEntity | null> {
        const result: OciTagEntity | null = await entityManager.findOne(OciTagEntity, {repositoryName, name});
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read one page in lexical tag order, asking for one extra row so the caller knows whether another page exists.
    static async listPage(
        entityManager: EntityManager,
        repositoryName: string,
        last: string | null,
        limit: number,
    ): Promise<OciTagEntity[]> {
        const conditions: {repositoryName: string; name?: {$gt: string}} = {repositoryName};
        if (last !== null) {
            conditions.name = {$gt: last};
        }
        const result: OciTagEntity[] = await entityManager.find(
            OciTagEntity,
            conditions,
            {
                orderBy: {name: "asc"},
                limit,
            },
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read the tags shown by the browser catalog, optionally restricted to one repository.
    static async listForCatalog(entityManager: EntityManager, repositoryName: string | null = null): Promise<OciTagEntity[]> {
        let result: OciTagEntity[];
        if (repositoryName === null) {
            result = await entityManager.find(
                OciTagEntity,
                {},
                {orderBy: {repositoryName: "asc", name: "asc"}},
            );
        }
        else {
            result = await entityManager.find(
                OciTagEntity,
                {repositoryName},
                {orderBy: {name: "asc"}},
            );
        }
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // generated record id.
    readonly id: string;
    // slash-separated OCI repository name.
    readonly repositoryName: string;
    // tag name chosen by the publisher.
    readonly name: string;
    // manifest digest this tag currently selects.
    manifestDigest: string;
    // when the tag was created.
    readonly createdAt: Date;
    // when the tag last moved.
    updatedAt: Date;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(repositoryName: string, name: string, manifestDigest: string, createdAt: Date) {
        this.id = crypto.randomUUID();
        this.repositoryName = repositoryName;
        this.name = name;
        this.manifestDigest = manifestDigest;
        this.createdAt = createdAt;
        this.updatedAt = createdAt;
    }

    // -----------------------------------------------------------------------------------------------------------------
    pointTo(manifestDigest: string, at: Date): void {
        this.manifestDigest = manifestDigest;
        this.updatedAt = at;
    }
}

// =====================================================================================================================
export const OciTagEntitySchema: EntitySchema<OciTagEntity> = new EntitySchema<OciTagEntity>({
    class: OciTagEntity,
    tableName: "oci_tags",
    properties: {
        id: {
            type: "string",
            primary: true,
        },
        repositoryName: {
            type: "string",
        },
        name: {
            type: "string",
        },
        manifestDigest: {
            type: "string",
        },
        createdAt: {
            type: "Date",
        },
        updatedAt: {
            type: "Date",
        },
    },
    uniques: [
        {
            name: "oci_tags_repository_name_uq",
            properties: ["repositoryName", "name"],
        },
    ],
});
