// this is one repository the server serves, and how it is stored: a module's name and the repository's name within it,
// which together make its mount path, such as /maven/releases. Every record that belongs to a repository, such as a
// catalog package or a download count, refers to it by its id, so that its name is a column of this one row.
import * as crypto from "node:crypto";
import {EntitySchema} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";
import {Mount} from "@/core/namespace/mount";

// =====================================================================================================================
export class RepositoryEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // make a repository at a mount in the caller's transaction, which stores it when it commits.
    static create(entityManager: EntityManager, mount: Mount): RepositoryEntity {
        const result: RepositoryEntity = new RepositoryEntity(mount.moduleName, mount.repositoryName, new Date());
        entityManager.persist(result);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // make the repositories of the mounts that have none yet, in the caller's transaction.
    static async createMissing(entityManager: EntityManager, mounts: Mount[]): Promise<void> {
        const found: RepositoryEntity[] = await RepositoryEntity.listByMounts(entityManager, mounts);
        const foundPaths: Set<string> = new Set(found.map((repository) => repository.path()));
        const missingMounts: Mount[] = mounts.filter((mount) => !foundPaths.has(mount.path));
        for (const mount of missingMounts) {
            RepositoryEntity.create(entityManager, mount);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the repository at a mount, null when there is none.
    static async findByMount(entityManager: EntityManager, mount: Mount): Promise<RepositoryEntity | null> {
        const result: RepositoryEntity | null = await entityManager.findOne(
            RepositoryEntity,
            {
                moduleName: mount.moduleName,
                name: mount.repositoryName,
            },
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the repositories at the mounts; a mount with no repository has none.
    static async listByMounts(entityManager: EntityManager, mounts: Mount[]): Promise<RepositoryEntity[]> {
        const conditions: {moduleName: string; name: string}[] = mounts.map((mount) => ({
            moduleName: mount.moduleName,
            name: mount.repositoryName,
        }));
        let result: RepositoryEntity[] = [];
        if (conditions.length > 0) {
            result = await entityManager.find(RepositoryEntity, {$or: conditions});
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the repositories with the ids.
    static async listByIds(entityManager: EntityManager, ids: string[]): Promise<RepositoryEntity[]> {
        const result: RepositoryEntity[] = await entityManager.find(RepositoryEntity, {id: {$in: [...new Set(ids)]}});
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the repositories of a module, in the order they were created.
    static async listByModule(entityManager: EntityManager, moduleName: string): Promise<RepositoryEntity[]> {
        const result: RepositoryEntity[] = await entityManager.find(
            RepositoryEntity,
            {moduleName},
            {
                orderBy: {
                    createdAt: "asc",
                    name: "asc",
                },
            },
        );
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the repository's id.
    readonly id: string;
    // the module that serves it, such as maven.
    readonly moduleName: string;
    // the repository's name within its module, such as releases.
    readonly name: string;
    // when the repository was created.
    readonly createdAt: Date;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(moduleName: string, name: string, createdAt: Date) {
        this.id = crypto.randomUUID();
        this.moduleName = moduleName;
        this.name = name;
        this.createdAt = createdAt;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the repository's mount.
    mount(): Mount {
        const result: Mount = new Mount(this.moduleName, this.name);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the repository's mount path, such as /maven/releases.
    path(): string {
        const result: string = `/${this.moduleName}/${this.name}`;
        return result;
    }
}

// =====================================================================================================================
// how a repository is stored.
export const RepositoryEntitySchema: EntitySchema<RepositoryEntity> = new EntitySchema<RepositoryEntity>({
    class: RepositoryEntity,
    tableName: "repositories",
    properties: {
        id: {
            type: "string",
            primary: true,
        },
        moduleName: {
            type: "string",
        },
        name: {
            type: "string",
        },
        createdAt: {
            type: "Date",
        },
    },
    uniques: [
        {
            name: "repositories_module_name_uq",
            properties: ["moduleName", "name"],
        },
    ],
});
