// this is the package.json read from an npm tarball, with the tarball's SHA-1 and SHA-512 that npm clients check,
// stored under the tarball's SHA-256. It depends only on the bytes, so it is written when a commit is validated, before
// the tarball is published, and a row nothing published refers to is harmless; package documents read it instead of
// opening tarballs.
import {EntitySchema} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class NpmManifestEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // make the manifest of a tarball in the caller's transaction, which stores it when it commits.
    static create(entityManager: EntityManager, sha256: string, manifestText: string, sha1: string, integrity: string): NpmManifestEntity {
        const result: NpmManifestEntity = new NpmManifestEntity(sha256, manifestText, sha1, integrity);
        entityManager.persist(result);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the manifest of the tarball with the hash, null when none is kept.
    static async findBySha256(entityManager: EntityManager, sha256: string): Promise<NpmManifestEntity | null> {
        const result: NpmManifestEntity | null = await entityManager.findOne(NpmManifestEntity, {sha256});
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the manifests kept for the hashes; a hash with none kept has none.
    static async listBySha256s(entityManager: EntityManager, sha256s: string[]): Promise<NpmManifestEntity[]> {
        const result: NpmManifestEntity[] = await entityManager.find(NpmManifestEntity, {sha256: {$in: [...new Set(sha256s)]}});
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the SHA-256 of the tarball the manifest was read from.
    readonly sha256: string;
    // the package.json, as the tarball holds it.
    readonly manifestText: string;
    // the tarball's SHA-1 in hex, which npm calls its shasum.
    readonly sha1: string;
    // the tarball's Subresource Integrity string, sha512-<base64>.
    readonly integrity: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(sha256: string, manifestText: string, sha1: string, integrity: string) {
        this.sha256 = sha256;
        this.manifestText = manifestText;
        this.sha1 = sha1;
        this.integrity = integrity;
    }
}

// =====================================================================================================================
// how a tarball's manifest is stored.
export const NpmManifestEntitySchema: EntitySchema<NpmManifestEntity> = new EntitySchema<NpmManifestEntity>({
    class: NpmManifestEntity,
    tableName: "npm_manifests",
    properties: {
        sha256: {
            type: "string",
            primary: true,
        },
        manifestText: {
            type: "text",
        },
        sha1: {
            type: "string",
        },
        integrity: {
            type: "string",
        },
    },
});
