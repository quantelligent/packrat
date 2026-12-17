// this file checks the NuGet repository over the catalog: published versions are read back with their original Nuspec
// and bytes, versions are named in their normalized form, and discovery, registration and downloads, including byte
// ranges and the Nuspec, are served from the catalog and blobs.

import {NugetPackage} from "@/modules/nuget/nuget-package";
import {NugetManifest} from "@/modules/nuget/nuget-manifest";
import {NugetVersion} from "@/modules/nuget/nuget-version";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import request from "supertest";
import {afterAll, afterEach, beforeEach, describe, expect, it} from "vitest";
import * as nugetTestAppModule from "@/tests/support/nuget-test-app";
import type {NugetTestApp} from "@/tests/support/nuget-test-app";
import * as testUtils from "@/tests/support/test-utils";

// temporary test folder removed after the test finishes.
let root: string;
// the app and repository under test.
let fixture: NugetTestApp;

beforeEach(async () => {
    await testUtils.testDatabase.reset();
    root = await fs.mkdtemp(path.join(os.tmpdir(), "packrat-nuget-"));
    fixture = await nugetTestAppModule.createNugetTestApp(root, testUtils.testDatabase);
});
afterEach(async () => {
    await fs.rm(root, {recursive: true, force: true});
});
afterAll(async () => {
    await testUtils.testDatabase.close();
});

describe("NugetVersion", () => {
    it("normalizes a version the way NuGet names it in URLs", () => {
        // check this behavior: normalizes a version the way NuGet names it in URLs.
        expect(new NugetVersion("1.0").key).toBe("1.0.0");
        expect(new NugetVersion("01.002.3").key).toBe("1.2.3");
        expect(new NugetVersion("1.2.3.0").key).toBe("1.2.3");
        expect(new NugetVersion("1.2.3.4").key).toBe("1.2.3.4");
        expect(new NugetVersion("1.0.0-Beta.1+build.5").key).toBe("1.0.0-beta.1");
        expect(new NugetVersion("1.0.0/../x").isValid).toBe(false);
    });
});

describe("NugetRepository", () => {
    it("reads a published version back with its original Nuspec and bytes", async () => {
        // check this behavior: reads a published version back with its original Nuspec and bytes.
        expect(await fixture.nugetRepository.list(fixture.entityManager.fork())).toEqual([]);
        const original: NugetPackage = NugetPackage.create(new NugetManifest("Demo", "1.0.0", "", "original"), []);
        await nugetTestAppModule.publish(fixture.transactionClient, original);
        const found: NugetPackage | null = await fixture.nugetRepository.find(fixture.entityManager.fork(), "DEMO", "1.0");
        if (found === null) {
            throw new Error("missing_test_package");
        }
        expect(found.manifest).toMatchObject({id: "Demo", version: "1.0.0", authors: "original"});
        expect(found.nuspec).toBe(original.nuspec);
        expect(found.size).toBe(original.toBuffer().length);
        expect(found.publishedAt).not.toBe("");
        expect(await fixture.nugetRepository.download(found)).toEqual(original.toBuffer());
    });

    it("lists each package's versions from lowest to highest and names them in normalized form", async () => {
        // check this behavior: lists each package's versions from lowest to highest and names them in normalized form.
        await nugetTestAppModule.publish(fixture.transactionClient, NugetPackage.create(new NugetManifest("Demo", "2.0", "", "test"), []));
        await nugetTestAppModule.publish(fixture.transactionClient, NugetPackage.create(new NugetManifest("Demo", "1.0.0-Beta", "", "test"), []));
        await nugetTestAppModule.publish(fixture.transactionClient, NugetPackage.create(new NugetManifest("Demo", "1.0.0", "", "test"), []));
        const versions: NugetPackage[] = await fixture.nugetRepository.versions(fixture.entityManager.fork(), "demo");
        expect(versions.map((pkg) => pkg.manifest.version)).toEqual(["1.0.0-Beta", "1.0.0", "2.0"]);
        expect(versions.map((pkg) => pkg.archivePath)).toEqual([
            "demo/1.0.0-beta/demo.1.0.0-beta.nupkg",
            "demo/1.0.0/demo.1.0.0.nupkg",
            "demo/2.0.0/demo.2.0.0.nupkg",
        ]);
    });

    it("serves discovery, registration and package downloads including ranges", async () => {
        // check this behavior: serves discovery, registration and package downloads including ranges.
        await nugetTestAppModule.publish(fixture.transactionClient, NugetPackage.create(new NugetManifest("Demo", "1.0.0", "", "test"), []));
        await nugetTestAppModule.publish(fixture.transactionClient, NugetPackage.create(new NugetManifest("Demo", "2.0.0-RC", "", "test"), []));
        const search: request.Response = await request(fixture.app).get("/nuget/main/v3/query?q=demo").expect(200);
        expect(search.body).toMatchObject({totalHits: 1, data: [{id: "Demo", version: "2.0.0-RC"}]});
        await request(fixture.app).get("/nuget/main/v3-flatcontainer/demo/index.json").expect(200).expect({versions: ["1.0.0", "2.0.0-rc"]});
        const registration: request.Response = await request(fixture.app).get("/nuget/main/v3/registration/demo/2.0.0-rc.json").expect(200);
        expect(registration.body.catalogEntry).toMatchObject({id: "Demo", version: "2.0.0-RC", listed: true});
        expect(registration.body.packageContent).toMatch(/\/nuget\/main\/v3-flatcontainer\/demo\/2\.0\.0-rc\/demo\.2\.0\.0-rc\.nupkg$/);
        // a file name with no characters that need quoting is sent without quotes, which RFC 6266 allows
        await request(fixture.app).get("/nuget/main/v3-flatcontainer/demo/1.0.0/demo.1.0.0.nupkg").expect(200)
            .expect("Content-Disposition", "attachment; filename=demo.1.0.0.nupkg");
        await request(fixture.app).get("/nuget/main/v3-flatcontainer/demo/1.0.0/demo.1.0.0.nupkg").set("Range", "bytes=0-3").expect(206)
            .expect("Content-Range", /^bytes 0-3\/\d+$/)
            .expect((response) => {
                if (response.body.length !== 4) {
                    throw new Error(`expected 4 bytes, got ${response.body.length}`);
                }
            });
        const nuspec: request.Response = await request(fixture.app).get("/nuget/main/v3-flatcontainer/demo/1.0.0/demo.nuspec").expect(200);
        expect(nuspec.text).toContain("<id>Demo</id>");
        await request(fixture.app).get("/nuget/main/v3-flatcontainer/demo/1.0.0/other.1.0.0.nupkg").expect(404);
        await request(fixture.app).get("/nuget/main/v3-flatcontainer/missing/index.json").expect(404);
    });
});
