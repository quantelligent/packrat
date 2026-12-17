// this is the core metadata read from a Python distribution's archive, stored under the archive's SHA-256. It depends
// only on the bytes, so it is written when a commit is validated, before the file is published, and a row nothing
// published refers to is harmless; the index and the browser read it instead of opening archives.
import {EntitySchema} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class PypiFileMetadataEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // make the metadata of a distribution in the caller's transaction, which stores it when it commits.
    static create(entityManager: EntityManager, sha256: string, metadataText: string): PypiFileMetadataEntity {
        const result: PypiFileMetadataEntity = new PypiFileMetadataEntity(sha256, metadataText);
        entityManager.persist(result);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the metadata of the distributions with any of the hashes.
    static async listBySha256s(entityManager: EntityManager, sha256s: string[]): Promise<PypiFileMetadataEntity[]> {
        const result: PypiFileMetadataEntity[] = await entityManager.find(PypiFileMetadataEntity, {sha256: {$in: [...new Set(sha256s)]}});
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the metadata of a distribution kept for the bytes with the hash, null when there is none.
    static async findBySha256(entityManager: EntityManager, sha256: string): Promise<PypiFileMetadataEntity | null> {
        const result: PypiFileMetadataEntity | null = await entityManager.findOne(PypiFileMetadataEntity, {sha256});
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the SHA-256 of the distribution the metadata was read from.
    readonly sha256: string;
    // the METADATA or PKG-INFO document, as the archive holds it.
    readonly metadataText: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(sha256: string, metadataText: string) {
        this.sha256 = sha256;
        this.metadataText = metadataText;
    }
}

// =====================================================================================================================
// how a distribution's metadata is stored.
export const PypiFileMetadataEntitySchema: EntitySchema<PypiFileMetadataEntity> = new EntitySchema<PypiFileMetadataEntity>({
    class: PypiFileMetadataEntity,
    tableName: "pypi_file_metadata",
    properties: {
        sha256: {
            type: "string",
            primary: true,
        },
        metadataText: {
            type: "text",
        },
    },
});
