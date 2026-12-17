// this file checks download stats behavior against a real database. These tests help catch
// changes that would break callers or stored data. The cases include: increments create and upsert per-file
// counters; package reads aggregate per version and per file; repository reads group counts for catalog pages
// while keeping modules and repositories separate.

import type {TestQueryResult} from "@/tests/support/test-database";
import {afterAll, beforeEach, describe, expect, it} from "vitest";
import {DownloadStats, PackageVersionDownloads, RepositoryVersionDownloads} from "@/core/stats/download-stats";
import type {DownloadedFile} from "@/core/stats/download-count-entity";
import * as testUtils from "@/tests/support/test-utils";
import {Mount} from "@/core/namespace/mount";
import {RepositoryEntity} from "@/core/namespace/repository-entity";
import type {EntityManager} from "@mikro-orm/sql";

// repository under test, backed by the shared test database.
const downloadStats: DownloadStats = new DownloadStats(testUtils.testDatabase.entityManager());

// the repositories the downloads are counted in, which the server would make when it opens.
const mounts: Mount[] = [new Mount("nuget", "nuget"), new Mount("maven", "releases"), new Mount("pypi", "pypi"), new Mount("pypi", "other")];

beforeEach(async () => {
    await testUtils.testDatabase.reset();
    await testUtils.testDatabase.entityManager().transactional((entityManager: EntityManager) => RepositoryEntity.createMissing(entityManager, mounts));
});
afterAll(async () => {await testUtils.testDatabase.close();});

// ---------------------------------------------------------------------------------------------------------------------
// read one package's current download total straight from the counter table.
async function currentTotal(moduleName: string, packageName: string): Promise<number> {
    const rows: TestQueryResult<{total: string}> = await testUtils.testDatabase.query<{total: string}>(
        "SELECT CAST(COALESCE(SUM(download_count), 0) AS TEXT) AS total FROM package_downloads JOIN repositories ON repositories.id = package_downloads.repository_id WHERE repositories.module_name = $1 AND package_downloads.package_name = $2",
        [moduleName, packageName]
    );
    const result: number = Number(rows.rows[0].total);
    return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// wait until the fire-and-forget increments have landed before reading the aggregates.
async function waitForTotal(moduleName: string, packageName: string, expected: number): Promise<void> {
    let total: number = -1;
    for (let attempt: number = 0; attempt < 40 && total !== expected; attempt += 1) {
        total = await currentTotal(moduleName, packageName);
        if (total !== expected) {
            await new Promise<void>((resolve) => {setTimeout(resolve, 25);});
        }
    }
    expect(total).toBe(expected);
}

describe("download stats repository", () => {
    it("creates a counter on the first download and upserts it on later downloads", async () => {
        // check this behavior: creates a counter on the first download and upserts it on later downloads.
        const input: DownloadedFile = {
            mount: new Mount("nuget", "nuget"),
            packageName: "Demo",
            version: "1.0.0",
            fileName: "demo.1.0.0.nupkg",
        };
        downloadStats.increment(input);
        downloadStats.increment(input);
        downloadStats.increment(input);
        await waitForTotal("nuget", "Demo", 3);

        const counts: PackageVersionDownloads[] = await downloadStats.countsForPackage(testUtils.testDatabase.entityManager().fork(), new Mount("nuget", "nuget"), "Demo");
        expect(counts).toEqual([
            {
                version: "1.0.0",
                downloadCount: 3,
                files: [
                    {
                        fileName: "demo.1.0.0.nupkg",
                        downloadCount: 3,
                    },
                ],
            },
        ]);
    });

    it("aggregates one package's counts per version and per file", async () => {
        // check this behavior: aggregates one package's counts per version and per file.
        downloadStats.increment({mount: new Mount("maven", "releases"), packageName: "com.example:demo", version: "1.0.0", fileName: "demo-1.0.0.jar"});
        downloadStats.increment({mount: new Mount("maven", "releases"), packageName: "com.example:demo", version: "1.0.0", fileName: "demo-1.0.0.jar"});
        downloadStats.increment({mount: new Mount("maven", "releases"), packageName: "com.example:demo", version: "1.0.0", fileName: "demo-1.0.0.pom"});
        downloadStats.increment({mount: new Mount("maven", "releases"), packageName: "com.example:demo", version: "2.0.0", fileName: "demo-2.0.0.jar"});
        await waitForTotal("maven", "com.example:demo", 4);

        const counts: PackageVersionDownloads[] = await downloadStats.countsForPackage(testUtils.testDatabase.entityManager().fork(), new Mount("maven", "releases"), "com.example:demo");
        expect(counts).toEqual([
            {
                version: "1.0.0",
                downloadCount: 3,
                files: [
                    {fileName: "demo-1.0.0.jar", downloadCount: 2},
                    {fileName: "demo-1.0.0.pom", downloadCount: 1},
                ],
            },
            {
                version: "2.0.0",
                downloadCount: 1,
                files: [
                    {fileName: "demo-2.0.0.jar", downloadCount: 1},
                ],
            },
        ]);
    });

    it("groups catalog counts per package version and keeps modules and repositories separate", async () => {
        // check this behavior: groups catalog counts per package version and keeps modules and repositories separate.
        downloadStats.increment({mount: new Mount("pypi", "pypi"), packageName: "harbor-tools", version: "0.4.2", fileName: "harbor_tools-0.4.2-py3-none-any.whl"});
        downloadStats.increment({mount: new Mount("pypi", "pypi"), packageName: "harbor-tools", version: "0.4.2", fileName: "harbor_tools-0.4.2.tar.gz"});
        downloadStats.increment({mount: new Mount("pypi", "pypi"), packageName: "packrat-cli", version: "1.1.0", fileName: "packrat_cli-1.1.0-py3-none-any.whl"});
        downloadStats.increment({mount: new Mount("nuget", "nuget"), packageName: "harbor-tools", version: "0.4.2", fileName: "harbor-tools.0.4.2.nupkg"});
        downloadStats.increment({mount: new Mount("pypi", "other"), packageName: "harbor-tools", version: "0.4.2", fileName: "harbor_tools-0.4.2-py3-none-any.whl"});
        await waitForTotal("pypi", "harbor-tools", 3);

        const counts: RepositoryVersionDownloads[] = await downloadStats.countsForRepository(testUtils.testDatabase.entityManager().fork(), new Mount("pypi", "pypi"));
        expect(counts).toEqual([
            {packageName: "harbor-tools", version: "0.4.2", downloadCount: 2},
            {packageName: "packrat-cli", version: "1.1.0", downloadCount: 1},
        ]);
    });
});
