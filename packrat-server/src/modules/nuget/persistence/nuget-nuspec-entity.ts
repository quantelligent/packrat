// this is the Nuspec document read from a NuGet archive, stored under the archive's SHA-256. It depends only on the
// bytes, so it is written when a commit is validated, before the archive is published, and a row nothing published
// refers to is harmless; search, registration and the browser read it instead of opening archives.
import {EntitySchema} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class NugetNuspecEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // make the Nuspec of an archive in the caller's transaction, which stores it when it commits.
    static create(entityManager: EntityManager, sha256: string, nuspecText: string): NugetNuspecEntity {
        const result: NugetNuspecEntity = new NugetNuspecEntity(sha256, nuspecText);
        entityManager.persist(result);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the Nuspecs of the archives with any of the hashes.
    static async listBySha256s(entityManager: EntityManager, sha256s: string[]): Promise<NugetNuspecEntity[]> {
        const result: NugetNuspecEntity[] = await entityManager.find(NugetNuspecEntity, {sha256: {$in: [...new Set(sha256s)]}});
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the Nuspec of an archive kept for the bytes with the hash, null when there is none.
    static async findBySha256(entityManager: EntityManager, sha256: string): Promise<NugetNuspecEntity | null> {
        const result: NugetNuspecEntity | null = await entityManager.findOne(NugetNuspecEntity, {sha256});
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the SHA-256 of the archive the Nuspec was read from.
    readonly sha256: string;
    // the Nuspec document, as the archive holds it.
    readonly nuspecText: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(sha256: string, nuspecText: string) {
        this.sha256 = sha256;
        this.nuspecText = nuspecText;
    }
}

// =====================================================================================================================
// how an archive's Nuspec is stored.
export const NugetNuspecEntitySchema: EntitySchema<NugetNuspecEntity> = new EntitySchema<NugetNuspecEntity>({
    class: NugetNuspecEntity,
    tableName: "nuget_nuspecs",
    properties: {
        sha256: {
            type: "string",
            primary: true,
        },
        nuspecText: {
            type: "text",
        },
    },
});
