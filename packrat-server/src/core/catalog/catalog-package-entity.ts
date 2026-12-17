// this is a package in one repository and how it is stored; the repository is referred to by its id.
import * as crypto from "node:crypto";
import {EntitySchema} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class CatalogPackageEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // make a package the first time a version of it is published, in the caller's transaction.
    static create(entityManager: EntityManager, repositoryId: string, name: string): CatalogPackageEntity {
        const result: CatalogPackageEntity = new CatalogPackageEntity(repositoryId, name);
        entityManager.persist(result);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the package with the name in a repository, null when nothing of it is published.
    static async findByName(entityManager: EntityManager, repositoryId: string, name: string): Promise<CatalogPackageEntity | null> {
        const result: CatalogPackageEntity | null = await entityManager.findOne(
            CatalogPackageEntity,
            {
                repositoryId,
                name,
            },
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the packages of a repository, sorted by name.
    static async listByRepository(entityManager: EntityManager, repositoryId: string): Promise<CatalogPackageEntity[]> {
        const result: CatalogPackageEntity[] = await entityManager.find(
            CatalogPackageEntity,
            {repositoryId},
            {orderBy: {name: "asc"}},
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the packages of a repository with the names, sorted by name; a name with nothing published has none.
    static async listByNames(entityManager: EntityManager, repositoryId: string, names: string[]): Promise<CatalogPackageEntity[]> {
        const result: CatalogPackageEntity[] = await entityManager.find(
            CatalogPackageEntity,
            {
                repositoryId,
                name: {$in: names},
            },
            {orderBy: {name: "asc"}},
        );
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the package's id.
    readonly id: string;
    // the repository holding the package.
    readonly repositoryId: string;
    // the package name; a name with several parts joins them with "/".
    readonly name: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(repositoryId: string, name: string) {
        this.id = crypto.randomUUID();
        this.repositoryId = repositoryId;
        this.name = name;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // remove the package after its versions have been removed, in the administrator's transaction.
    delete(entityManager: EntityManager): void {
        entityManager.remove(this);
    }
}

// =====================================================================================================================
// how a catalog package is stored.
export const CatalogPackageEntitySchema: EntitySchema<CatalogPackageEntity> = new EntitySchema<CatalogPackageEntity>({
    class: CatalogPackageEntity,
    tableName: "catalog_packages",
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
        name: {
            type: "text",
        },
    },
    uniques: [
        {
            name: "catalog_packages_repository_name_uq",
            properties: ["repositoryId", "name"],
        },
    ],
});
