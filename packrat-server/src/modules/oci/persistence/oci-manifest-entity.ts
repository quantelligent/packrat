// a manifest known to one OCI repository, including the subject and annotations exposed through the referrers API.
import * as crypto from "node:crypto";
import * as z from "zod";
import {EntitySchema} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
const annotationsSchema: z.ZodType<Record<string, string>> = z.record(z.string(), z.string());

// =====================================================================================================================
export class OciManifestEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    static create(
        entityManager: EntityManager,
        repositoryName: string,
        digest: string,
        mediaType: string,
        size: number,
        artifactType: string | null,
        subjectDigest: string | null,
        annotations: Record<string, string>,
    ): OciManifestEntity {
        const result: OciManifestEntity = new OciManifestEntity(
            repositoryName,
            digest,
            mediaType,
            size,
            artifactType,
            subjectDigest,
            annotations,
            new Date(),
        );
        entityManager.persist(result);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    static async findByRepositoryAndDigest(
        entityManager: EntityManager,
        repositoryName: string,
        digest: string,
    ): Promise<OciManifestEntity | null> {
        const result: OciManifestEntity | null = await entityManager.findOne(OciManifestEntity, {repositoryName, digest});
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    static async listByRepositoryAndDigests(
        entityManager: EntityManager,
        repositoryName: string,
        digests: string[],
    ): Promise<OciManifestEntity[]> {
        const result: OciManifestEntity[] = await entityManager.find(
            OciManifestEntity,
            {
                repositoryName,
                digest: {$in: [...new Set(digests)]},
            },
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    static async listByRepositoryAndSubject(
        entityManager: EntityManager,
        repositoryName: string,
        subjectDigest: string,
    ): Promise<OciManifestEntity[]> {
        const result: OciManifestEntity[] = await entityManager.find(
            OciManifestEntity,
            {
                repositoryName,
                subjectDigest,
            },
            {orderBy: {createdAt: "asc"}},
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read the manifests shown by the browser catalog, optionally restricted to one repository.
    static async listForCatalog(entityManager: EntityManager, repositoryName: string | null = null): Promise<OciManifestEntity[]> {
        let result: OciManifestEntity[];
        if (repositoryName === null) {
            result = await entityManager.find(
                OciManifestEntity,
                {},
                {orderBy: {repositoryName: "asc", createdAt: "asc"}},
            );
        }
        else {
            result = await entityManager.find(
                OciManifestEntity,
                {repositoryName},
                {orderBy: {createdAt: "asc"}},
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
    // digest of the exact manifest bytes.
    readonly digest: string;
    // manifest or index media type.
    readonly mediaType: string;
    // exact manifest length in bytes.
    readonly size: number;
    // explicit artifact type or config-media-type fallback.
    readonly artifactType: string | null;
    // digest of the subject, or null when this is not a referrer.
    readonly subjectDigest: string | null;
    // JSON map copied to this manifest's referrer descriptor.
    readonly annotationsJson: string;
    // when this repository first received the manifest.
    readonly createdAt: Date;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(
        repositoryName: string,
        digest: string,
        mediaType: string,
        size: number,
        artifactType: string | null,
        subjectDigest: string | null,
        annotations: Record<string, string>,
        createdAt: Date,
    ) {
        this.id = crypto.randomUUID();
        this.repositoryName = repositoryName;
        this.digest = digest;
        this.mediaType = mediaType;
        this.size = size;
        this.artifactType = artifactType;
        this.subjectDigest = subjectDigest;
        this.annotationsJson = JSON.stringify(annotations);
        this.createdAt = createdAt;
    }

    // -----------------------------------------------------------------------------------------------------------------
    annotations(): Record<string, string> {
        const result: Record<string, string> = annotationsSchema.parse(JSON.parse(this.annotationsJson));
        return result;
    }
}

// =====================================================================================================================
export const OciManifestEntitySchema: EntitySchema<OciManifestEntity> = new EntitySchema<OciManifestEntity>({
    class: OciManifestEntity,
    tableName: "oci_manifests",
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
        mediaType: {
            type: "string",
        },
        size: {
            type: "integer",
        },
        artifactType: {
            type: "string",
            nullable: true,
        },
        subjectDigest: {
            type: "string",
            nullable: true,
        },
        annotationsJson: {
            type: "text",
        },
        createdAt: {
            type: "Date",
        },
    },
    uniques: [
        {
            name: "oci_manifests_repository_digest_uq",
            properties: ["repositoryName", "digest"],
        },
    ],
});
