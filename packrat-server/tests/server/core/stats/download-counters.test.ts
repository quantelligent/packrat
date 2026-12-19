// this file checks that real artifact downloads increment the package download counters while HEAD probes,
// checksums, metadata, Nuspec documents, and ZIP bundles do not. Each module is checked through its own HTTP
// download route against a real server and PostgreSQL database.

import type {TestQueryResult} from "@/tests/support/test-database";
import {ArtifactFile} from "@/modules/artifacts/artifact-file";
import * as mavenTestRelease from "@/tests/support/maven/maven-test-release";
import {NugetManifest} from "@/modules/nuget/nuget-manifest";
import {NugetPackage} from "@/modules/nuget/nuget-package";
import * as nugetTestAppModule from "@/tests/support/nuget-test-app";
import {PypiTestPackage} from "@/tests/support/pypi/pypi-test-package";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import request from "supertest";
import {afterAll, afterEach, beforeEach, describe, expect, it} from "vitest";
import {Main} from "@/main";
import {ServerConfig} from "@/server/server-config";
import * as testUtils from "@/tests/support/test-utils";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";
import {GenericPackage} from "@/tests/support/artifacts/generic-package";
import {TransactionClient} from "@/tests/support/transactions/transaction-client";
import {ServerEnvironment} from "@/server-environment";

let root: string;
let main: Main;
// upload client key generated per test and accepted through the test database.
let uploadKey: string;

beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "packrat-download-counters-"));
    process.env.NODE_ENV = "test";
    testUtils.applyTestEnv();
    await testUtils.testDatabase.reset();
    const base: ServerConfig = ServerEnvironment.serverConfig(process.env);
    main = new Main(new ServerConfig({
        core: {
            ...base.core,
            dataRoot: root,
            isTestLoginEnabled: true,
            isInsecureHttpAllowed: true,
        },
        modules: {
            maven: {},
            nuget: {},
            pypi: {},
            artifacts: {},
        },
    }), {database: testUtils.testDatabase});
    await main.packRatServer.open();
    uploadKey = await uploadKeyFixture.createUploadKey(testUtils.testDatabase);
});
afterEach(async () => {await main.close(); await fs.rm(root, {recursive: true, force: true});});
afterAll(async () => {await testUtils.testDatabase.close();});

// ---------------------------------------------------------------------------------------------------------------------
// publish a Maven release through a transaction so downloads read an actual publication.
async function publishRelease(version: string): Promise<void> {
    await mavenTestRelease.publishMavenRelease(new TransactionClient(main.packRatServer.entityManager, main.packRatServer.transactionService), version);
}

// ---------------------------------------------------------------------------------------------------------------------
// publish a NuGet archive through a transaction so the flat-container route has a real package.
async function publishNuget(): Promise<void> {
    const nugetPackage: NugetPackage = NugetPackage.create(
        new NugetManifest("Demo", "1.0.0", "test package", "tester"),
        [new ArtifactFile("lib/net8.0/demo.dll", Buffer.from("dll-bytes"))],
    );
    await nugetTestAppModule.publish(new TransactionClient(main.packRatServer.entityManager, main.packRatServer.transactionService), nugetPackage);
}

// ---------------------------------------------------------------------------------------------------------------------
// publish a Python wheel through the real transaction flow and return the API key that reads it.
async function publishPypi(): Promise<string> {
    const result: string = await uploadKeyFixture.createPersonalApiKey(testUtils.testDatabase);
    const sample: PypiTestPackage = new PypiTestPackage();
    const started: request.Response = await request(main.httpServer.application).post("/transactions").auth("__token__", uploadKey).expect(201);
    const staged: request.Response = await sample.attach(request(main.httpServer.application).post(`/transactions/${started.body.id}/pypi/main/`).auth("__token__", uploadKey), sample.wheel());
    expect(staged.status).toBe(200);
    await request(main.httpServer.application).post(`/transactions/${started.body.id}/commit`).auth("__token__", uploadKey).expect(200);
    return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// read one package's current download total straight from the counter table.
async function currentTotal(moduleName: string, repositoryName: string, packageName: string): Promise<number> {
    const rows: TestQueryResult<{total: string}> = await testUtils.testDatabase.query<{total: string}>(
        "SELECT CAST(COALESCE(SUM(download_count), 0) AS TEXT) AS total FROM package_downloads JOIN repositories ON repositories.id = package_downloads.repository_id WHERE repositories.module_name = $1 AND repositories.name = $2 AND package_downloads.package_name = $3",
        [moduleName, repositoryName, packageName]
    );
    const result: number = Number(rows.rows[0].total);
    return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// wait until the fire-and-forget increments have landed before reading the total.
async function waitForTotal(moduleName: string, repositoryName: string, packageName: string, expected: number): Promise<void> {
    let total: number = -1;
    for (let attempt: number = 0; attempt < 40 && total !== expected; attempt += 1) {
        total = await currentTotal(moduleName, repositoryName, packageName);
        if (total !== expected) {
            await new Promise<void>((resolve) => {setTimeout(resolve, 25);});
        }
    }
    expect(total).toBe(expected);
}

// ---------------------------------------------------------------------------------------------------------------------
// give any erroneous increment time to land, then require the total to be unchanged.
async function expectUnchangedTotal(moduleName: string, repositoryName: string, packageName: string, expected: number): Promise<void> {
    await new Promise<void>((resolve) => {setTimeout(resolve, 150);});
    expect(await currentTotal(moduleName, repositoryName, packageName)).toBe(expected);
}

describe("package download counters", () => {
    it("counts Maven release file downloads but not HEAD, checksum, or metadata requests", async () => {
        await publishRelease("1.0.0");
        const jar: string = "/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar";
        await request(main.httpServer.application).get(jar).set("X-NuGet-ApiKey", uploadKey).expect(200);
        await request(main.httpServer.application).get(jar).set("X-NuGet-ApiKey", uploadKey).expect(200);
        await waitForTotal("maven", "releases", "com.example:demo", 2);

        await request(main.httpServer.application).head(jar).set("X-NuGet-ApiKey", uploadKey).expect(200);
        await request(main.httpServer.application).get(`${jar}.sha1`).set("X-NuGet-ApiKey", uploadKey).expect(200);
        await request(main.httpServer.application).get("/maven/releases/com/example/demo/maven-metadata.xml").set("X-NuGet-ApiKey", uploadKey).expect(200);
        await expectUnchangedTotal("maven", "releases", "com.example:demo", 2);
    });

    it("counts NuGet archive downloads and reports the sums in search, but ignores Nuspec downloads", async () => {
        await publishNuget();
        const archive: string = "/nuget/main/v3-flatcontainer/demo/1.0.0/demo.1.0.0.nupkg";
        await request(main.httpServer.application).get(archive).set("X-NuGet-ApiKey", uploadKey).expect(200);
        await request(main.httpServer.application).get(archive).set("X-NuGet-ApiKey", uploadKey).expect(200);
        await waitForTotal("nuget", "main", "Demo", 2);

        await request(main.httpServer.application).get("/nuget/main/v3-flatcontainer/demo/1.0.0/demo.nuspec").set("X-NuGet-ApiKey", uploadKey).expect(200);
        await expectUnchangedTotal("nuget", "main", "Demo", 2);

        const search: request.Response = await request(main.httpServer.application).get("/nuget/main/v3/query?q=demo").set("X-NuGet-ApiKey", uploadKey).expect(200);
        expect(search.body.data[0].totalDownloads).toBe(2);
        expect(search.body.data[0].versions[0].downloads).toBe(2);
    });

    it("counts Python file downloads but not HEAD requests", async () => {
        const apiKey: string = await publishPypi();
        const sample: PypiTestPackage = new PypiTestPackage();
        const route: string = `/pypi/main/files/packrat-sample/1/${sample.fileName}`;
        await request(main.httpServer.application).get(route).auth("__token__", apiKey).expect(200);
        await request(main.httpServer.application).get(route).auth("__token__", apiKey).expect(200);
        await waitForTotal("pypi", "main", "packrat-sample", 2);

        await request(main.httpServer.application).head(route).auth("__token__", apiKey).expect(200);
        await expectUnchangedTotal("pypi", "main", "packrat-sample", 2);
    });

    it("counts generic artifact downloads but not the ZIP bundle or build information", async () => {
        await new GenericPackage(
            "charter",
            "1.0.0",
            new Map([["notes.txt", "artifact-data"]]),
            {
                repo: "https://github.com/example/charter",
                commitSha: "abcdef1234567890",
            },
        ).publish(main.packRatServer);
        const artifact: string = "/artifacts/main/packages/charter/versions/1.0.0/artifacts/notes.txt";
        const browser: Awaited<ReturnType<typeof testUtils.loginTestUser>> = await testUtils.loginTestUser(main.httpServer.application);
        await browser.get(artifact).expect(200);
        await browser.get(artifact).expect(200);
        await waitForTotal("artifacts", "main", "charter", 2);

        await browser.get("/artifacts/main/packages/charter/versions/1.0.0/artifacts.zip").expect(200);
        await browser.get("/artifacts/main/packages/charter/versions/1.0.0/buildinfo").expect(200);
        await expectUnchangedTotal("artifacts", "main", "charter", 2);
    });
});
