// this file checks the Maven repositories saved in the database: a new database is given "releases" once, a created
// repository is served at once and still there when the registry is opened again, and a name that is not URL-safe or
// is taken is refused.
import {afterAll, beforeEach, describe, expect, it} from "vitest";
import {MavenRepositoryRegistry} from "@/modules/maven/maven-repository-registry";
import * as testUtils from "@/tests/support/test-utils";
import type {EntityManager} from "@mikro-orm/sql";

beforeEach(async () => {
    await testUtils.testDatabase.reset();
});
afterAll(async () => {
    await testUtils.testDatabase.close();
});

// ---------------------------------------------------------------------------------------------------------------------
// a registry over the test database, opened.
async function openRegistry(): Promise<MavenRepositoryRegistry> {
    const result: MavenRepositoryRegistry = new MavenRepositoryRegistry();
    await testUtils.testDatabase.entityManager().transactional(
        (entityManager: EntityManager) => result.open(entityManager),
    );
    return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// create a repository in a transaction of its own, and serve it once it is stored, as the repositories page does.
async function create(mavenRepositoryRegistry: MavenRepositoryRegistry, name: string): Promise<void> {
    await testUtils.testDatabase.entityManager().transactional(async (entityManager: EntityManager): Promise<void> => {
        mavenRepositoryRegistry.create(entityManager, name);
    });
    mavenRepositoryRegistry.serve(name);
}

describe("MavenRepositoryRegistry", () => {
    it("serves releases on a new database, and only once", async () => {
        expect((await openRegistry()).names()).toEqual(["releases"]);
        expect((await openRegistry()).names()).toEqual(["releases"]);
    });

    it("serves a created repository at once and after it is opened again", async () => {
        const mavenRepositoryRegistry: MavenRepositoryRegistry = await openRegistry();
        await create(mavenRepositoryRegistry, "internal");
        expect(mavenRepositoryRegistry.hasRepository("internal")).toBe(true);
        expect((await openRegistry()).names().sort()).toEqual(["internal", "releases"]);
    });

    it("refuses a name that is not URL-safe or is taken", async () => {
        const mavenRepositoryRegistry: MavenRepositoryRegistry = await openRegistry();
        await expect(create(mavenRepositoryRegistry, "Internal")).rejects.toThrow("invalid_maven_repository_name");
        await expect(create(mavenRepositoryRegistry, "../x")).rejects.toThrow("invalid_maven_repository_name");
        await expect(create(mavenRepositoryRegistry, "releases")).rejects.toThrow("duplicate_maven_repository");
    });
});
