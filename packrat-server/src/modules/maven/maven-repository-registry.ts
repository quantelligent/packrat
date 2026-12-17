// this keeps the names of the Maven repositories the server serves, each mounted at /maven/<name>. The repositories are
// the core's repository rows of the maven module, read once when the server opens and kept in memory, so that routing and the sidebar can ask
// for them without waiting; a repository created while the server runs is added once it is stored. A database with
// no repository is given "releases", so that a new server serves one.
import type {EntityManager} from "@mikro-orm/sql";
import {Mount} from "@/core/namespace/mount";
import {RepositoryEntity} from "@/core/namespace/repository-entity";

// =====================================================================================================================
export class MavenRepositoryRegistry {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the repository a new server serves.
    static readonly DEFAULT_REPOSITORY_NAME: string = "releases";
    // the module whose repositories these are.
    private static readonly MODULE_NAME: string = "maven";
    // repository names are URL-safe because they appear in repository URLs.
    private static readonly NAME_REGEXP: RegExp = /^[a-z0-9][a-z0-9-]*$/;

    // -----------------------------------------------------------------------------------------------------------------
    // whether a name may name a repository.
    static isValidName(name: string): boolean {
        const result: boolean = MavenRepositoryRegistry.NAME_REGEXP.test(name);
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the names of the repositories, in the order they were created; empty until the registry is opened.
    private readonly repositoryNames: string[];

    // -----------------------------------------------------------------------------------------------------------------
    constructor() {
        this.repositoryNames = [];
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read the saved repositories in the caller's transaction, making the default one first when there are none.
    async open(entityManager: EntityManager): Promise<void> {
        let found: RepositoryEntity[] = await RepositoryEntity.listByModule(entityManager, MavenRepositoryRegistry.MODULE_NAME);
        if (found.length === 0) {
            const defaultMount: Mount = new Mount(MavenRepositoryRegistry.MODULE_NAME, MavenRepositoryRegistry.DEFAULT_REPOSITORY_NAME);
            found = [RepositoryEntity.create(entityManager, defaultMount)];
        }
        this.repositoryNames.splice(0, this.repositoryNames.length, ...found.map((row) => row.name));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // make a repository in the caller's transaction; the name must be URL-safe and not taken. The caller serves it, with
    // serve, once that transaction has committed.
    create(entityManager: EntityManager, name: string): void {
        if (!MavenRepositoryRegistry.isValidName(name)) {
            throw new Error(`invalid_maven_repository_name: ${name}`);
        }
        if (this.hasRepository(name)) {
            throw new Error(`duplicate_maven_repository: ${name}`);
        }
        RepositoryEntity.create(entityManager, new Mount(MavenRepositoryRegistry.MODULE_NAME, name));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // serve a repository that a committed transaction created.
    serve(name: string): void {
        if (!this.hasRepository(name)) {
            this.repositoryNames.push(name);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // whether a repository of this name is served.
    hasRepository(name: string): boolean {
        const result: boolean = this.repositoryNames.includes(name);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the names of the served repositories, in the order they were created.
    names(): string[] {
        const result: string[] = [...this.repositoryNames];
        return result;
    }
}
