// this file checks nuget push behavior. These tests authenticate with generated upload client keys stored in the
// test database. The cases include: publishes multipart and raw-body pushes through transactions and serves them;
// rejects duplicates, archives without a readable Nuspec, personal keys, and missing or wrong credentials.

import {ArtifactFile} from "@/modules/artifacts/artifact-file";
import {NugetManifest} from "@/modules/nuget/nuget-manifest";
import * as nugetTestAppModule from "@/tests/support/nuget-test-app";
import type {NugetTestApp} from "@/tests/support/nuget-test-app";
import {NugetPackage} from "@/modules/nuget/nuget-package";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";
import * as testUtils from "@/tests/support/test-utils";
import AdmZip from "adm-zip";
import type {PublishedVersion} from "@/core/catalog/catalog-reader";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import request from "supertest";
import {afterAll, afterEach, beforeEach, describe, expect, it} from "vitest";
import {Mount} from "@/core/namespace/mount";
import {RepositoryEntity} from "@/core/namespace/repository-entity";
import type {EntityManager} from "@mikro-orm/sql";

// upload client key generated per test and accepted by the test app through the test database.
let pushKey: string;
// temporary test folder removed after the test finishes.
let root: string;

beforeEach(async () => {
    testUtils.applyTestEnv();
    await testUtils.testDatabase.reset();
    root = await fs.mkdtemp(path.join(os.tmpdir(), "packrat-nuget-push-"));
    pushKey = await uploadKeyFixture.createUploadKey(testUtils.testDatabase);
});
afterEach(async () => {await fs.rm(root, {recursive: true, force: true});});
afterAll(async () => {await testUtils.testDatabase.close();});

// =====================================================================================================================
// build a real NuGet archive with the requested identity and one payload file.
function packageBytes(id: string, version: string): Buffer {
    const nugetPackage: NugetPackage = NugetPackage.create(
        new NugetManifest(id, version, "test package", "tester"),
        [new ArtifactFile("lib/net8.0/demo.dll", Buffer.from("dll-bytes"))],
    );
    return nugetPackage.toBuffer();
}

describe("NuGet push", () => {
    it("advertises the publish endpoint in the service index", async () => {
        // check this behavior: advertises the publish endpoint in the service index.
        const fixture: NugetTestApp = await nugetTestAppModule.createNugetTestApp(root, testUtils.testDatabase);
        const index: request.Response = await request(fixture.app).get("/nuget/main/v3/index.json")
            .set("Host", "internal.test:3000")
            .set("X-Forwarded-Host", "packages.example.test")
            .set("X-Forwarded-Proto", "https")
            .expect(200);
        const resources: {"@id": string; "@type": string}[] = index.body.resources;
        const publish: {"@id": string; "@type": string} | undefined = resources.find((resource) => resource["@type"] === "PackagePublish/2.0.0");
        expect(publish).toBeDefined();
        expect(publish?.["@id"]).toBe("https://packages.example.test/nuget/main/api/v2/package");
    });

    it("publishes a multipart push through a transaction and serves it", async () => {
        // check this behavior: publishes a multipart push through a transaction of its own and serves it.
        const fixture: NugetTestApp = await nugetTestAppModule.createNugetTestApp(root, testUtils.testDatabase);
        const bytes: Buffer = packageBytes("Demo.Push", "1.0.0");
        const pushed: request.Response = await request(fixture.app)
            .put("/nuget/main/api/v2/package")
            .set("X-NuGet-ApiKey", pushKey)
            .attach("package", bytes, "demopush.1.0.0.nupkg")
            .expect(201);
        expect(pushed.body).toMatchObject({id: "Demo.Push", version: "1.0.0"});
        const listed: string[] = (await fixture.nugetRepository.list(fixture.entityManager.fork())).map((pkg) => `${pkg.manifest.id}:${pkg.manifest.version}`);
        expect(listed).toEqual(["Demo.Push:1.0.0"]);
        // the push went through its own committed transaction, which the catalog names as the version's publisher.
        const version: PublishedVersion | null = await fixture.nugetRepository.version(fixture.entityManager.fork(), "demo.push", "1.0.0");
        expect(version?.transactionId).toMatch(/^[0-9a-f-]{36}$/);
        const served: request.Response = await request(fixture.app)
            .get("/nuget/main/v3-flatcontainer/demo.push/1.0.0/demo.push.1.0.0.nupkg")
            .set("X-NuGet-ApiKey", pushKey)
            .buffer(true)
            .parse((response, callback) => {
                const chunks: Buffer[] = [];
                response.on("data", (chunk: Buffer) => chunks.push(chunk));
                response.on("end", () => callback(null, Buffer.concat(chunks)));
            })
            .expect(200);
        expect(served.body).toEqual(bytes);
    });

    it("accepts a raw application/octet-stream push", async () => {
        // check this behavior: accepts a raw application/octet-stream push.
        const fixture: NugetTestApp = await nugetTestAppModule.createNugetTestApp(root, testUtils.testDatabase);
        const bytes: Buffer = packageBytes("Demo.Raw", "2.1.0");
        const pushed: request.Response = await request(fixture.app)
            .put("/nuget/main/api/v2/package")
            .set("X-NuGet-ApiKey", pushKey)
            .set("Content-Type", "application/octet-stream")
            .send(bytes)
            .expect(201);
        expect(pushed.body).toMatchObject({id: "Demo.Raw", version: "2.1.0"});
        expect(await fixture.nugetRepository.find(fixture.entityManager.fork(), "Demo.Raw", "2.1.0")).not.toBeNull();
    });

    it("rejects a duplicate package version with 409", async () => {
        // check this behavior: rejects a duplicate package version with 409.
        const fixture: NugetTestApp = await nugetTestAppModule.createNugetTestApp(root, testUtils.testDatabase);
        const bytes: Buffer = packageBytes("Demo.Dupe", "1.0.0");
        await request(fixture.app)
            .put("/nuget/main/api/v2/package")
            .set("X-NuGet-ApiKey", pushKey)
            .attach("package", bytes, "demodupe.1.0.0.nupkg")
            .expect(201);
        const duplicate: request.Response = await request(fixture.app)
            .put("/nuget/main/api/v2/package")
            .set("X-NuGet-ApiKey", pushKey)
            .attach("package", bytes, "demodupe.1.0.0.nupkg")
            .expect(409);
        expect(duplicate.body.error).toBe("version_exists");
        expect(await fixture.nugetRepository.list(fixture.entityManager.fork())).toHaveLength(1);
    });

    it("rejects garbage bytes and archives without a readable Nuspec with 400", async () => {
        // check this behavior: rejects garbage bytes and archives without a readable Nuspec with 400.
        const fixture: NugetTestApp = await nugetTestAppModule.createNugetTestApp(root, testUtils.testDatabase);
        const garbage: request.Response = await request(fixture.app)
            .put("/nuget/main/api/v2/package")
            .set("X-NuGet-ApiKey", pushKey)
            .set("Content-Type", "application/octet-stream")
            .send(Buffer.from("this is not a zip archive"))
            .expect(400);
        expect(garbage.body.error).toBe("invalid_package");
        const zip: AdmZip = new AdmZip();
        zip.addFile("readme.txt", Buffer.from("no nuspec here"));
        const nuspecless: request.Response = await request(fixture.app)
            .put("/nuget/main/api/v2/package")
            .set("X-NuGet-ApiKey", pushKey)
            .attach("package", zip.toBuffer(), "nonuspec.1.0.0.nupkg")
            .expect(400);
        expect(nuspecless.body.error).toBe("invalid_package");
        expect(await fixture.nugetRepository.list(fixture.entityManager.fork())).toEqual([]);
    });

    it("requires an upload key allowed to publish the package and rejects personal keys", async () => {
        // check this behavior: requires an upload key allowed to publish the package and rejects personal keys.
        const fixture: NugetTestApp = await nugetTestAppModule.createNugetTestApp(root, testUtils.testDatabase);
        const bytes: Buffer = packageBytes("Demo.Auth", "1.0.0");
        await request(fixture.app)
            .put("/nuget/main/api/v2/package")
            .set("Content-Type", "application/octet-stream")
            .send(bytes)
            .expect(401);
        await request(fixture.app)
            .put("/nuget/main/api/v2/package")
            .set("X-NuGet-ApiKey", "wrong-key")
            .set("Content-Type", "application/octet-stream")
            .send(bytes)
            .expect(401);
        // a personal profile key authenticates for reads but may not publish.
        const personalKey: string = await uploadKeyFixture.createPersonalApiKey(testUtils.testDatabase);
        await request(fixture.app)
            .put("/nuget/main/api/v2/package")
            .set("X-NuGet-ApiKey", personalKey)
            .set("Content-Type", "application/octet-stream")
            .send(bytes)
            .expect(403)
            .expect((response) => {
                if (response.body.error !== "upload_forbidden") {
                    throw new Error(`expected upload_forbidden, got ${JSON.stringify(response.body)}`);
                }
            });
        // an upload key may push only when one of its repositories is the NuGet repository or contains the package.
        await fixture.entityManager.transactional(
            (entityManager: EntityManager) => RepositoryEntity.createMissing(entityManager, [new Mount("maven", "releases")]),
        );
        const mavenOnly: string = await uploadKeyFixture.createUploadKey(testUtils.testDatabase, "maven-only", ["/maven/releases"]);
        await request(fixture.app)
            .put("/nuget/main/api/v2/package")
            .set("X-NuGet-ApiKey", mavenOnly)
            .set("Content-Type", "application/octet-stream")
            .send(bytes)
            .expect(403);
        const otherPackage: string = await uploadKeyFixture.createUploadKey(testUtils.testDatabase, "other-package", ["/nuget/main/demo.other"]);
        await request(fixture.app)
            .put("/nuget/main/api/v2/package")
            .set("X-NuGet-ApiKey", otherPackage)
            .set("Content-Type", "application/octet-stream")
            .send(bytes)
            .expect(403);
        expect(await fixture.nugetRepository.list(fixture.entityManager.fork())).toEqual([]);
        const thisPackage: string = await uploadKeyFixture.createUploadKey(testUtils.testDatabase, "this-package", ["/nuget/main/demo.auth"]);
        await request(fixture.app)
            .put("/nuget/main/api/v2/package")
            .set("X-NuGet-ApiKey", thisPackage)
            .set("Content-Type", "application/octet-stream")
            .send(bytes)
            .expect(201);
    });
});
