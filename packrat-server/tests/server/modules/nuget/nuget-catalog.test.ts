// this file checks nuget catalog behavior. These tests help catch changes that would break callers or stored data.

import {NugetPackage} from "@/modules/nuget/nuget-package";
import {NugetManifest} from "@/modules/nuget/nuget-manifest";
import {describe, expect, it, vi} from "vitest";
import {NugetCatalog, NugetSearchPage} from "@/modules/nuget/nuget-catalog";
import type {NugetRepository} from "@/modules/nuget/persistence/nuget-repository";
import type {EntityManager} from "@mikro-orm/sql";

// ---------------------------------------------------------------------------------------------------------------------
// create a small NuGet package object used by catalog grouping and ordering tests.
function packageRecord(id: string, version: string, description: string): NugetPackage {
    const result: NugetPackage = NugetPackage.create(new NugetManifest(id, version, description), []);
    return result;
}

describe("NugetCatalog reports", () => {
    it("groups matching packages before pagination and retains all versions in each result", async () => {
        // check this behavior: groups matching packages before pagination and retains all versions in each result.
        const all: NugetPackage[] = [
            packageRecord("Demo", "1.0.0", "old search term"),
            packageRecord("Demo", "2.0.0", "new release"),
            packageRecord("Other", "3.0.0", "new release"),
        ];
        const nugetRepository: NugetRepository = {
            list: vi.fn(async () => all),
            versions: vi.fn(async (_entityManager: EntityManager, packageId: string) => all.filter((pkg) => pkg.key === packageId.toLowerCase())),
        } as unknown as NugetRepository;
        // the repository above is a stand-in that reads no database, so the catalog's reads need no transaction.
        const entityManager: EntityManager = {} as unknown as EntityManager;
        const nugetCatalog: NugetCatalog = new NugetCatalog(nugetRepository);
        const page: NugetSearchPage = await nugetCatalog.search(entityManager, {query: "", skip: 1, take: 1});
        expect(page.totalHits).toBe(2);
        expect(page.packages[0].latest.manifest.id).toBe("Other");
        const filtered: NugetSearchPage = await nugetCatalog.search(entityManager, {query: "old search", skip: 0, take: 20});
        expect(filtered.packages[0].latest.manifest.version).toBe("1.0.0");
        expect(filtered.packages[0].versions.map((pkg) => pkg.manifest.version)).toEqual(["1.0.0", "2.0.0"]);
        expect(await nugetCatalog.registration(entityManager, "DEMO")).toMatchObject({lower: "1.0.0", upper: "2.0.0"});
        expect((await nugetCatalog.autocomplete(entityManager, {packageId: "demo", query: "", skip: 1, take: 1})).data).toEqual(["1.0.0", "2.0.0"]);
        expect(await nugetCatalog.registration(entityManager, "missing")).toBeNull();
    });
});
