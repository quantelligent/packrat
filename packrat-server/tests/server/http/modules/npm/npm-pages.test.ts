// this file checks the npm browser pages: the sidebar links the registry; the list shows each package's latest version
// and filters by name, description and keyword; a package page shows the selected version with its versions,
// dependencies, tarball, publisher and install lines, for scoped packages too; links a manifest declares are shown only
// when they are web addresses; and the pages need a signed-in browser user.
import request from "supertest";
import {afterAll, beforeEach, describe, expect, it} from "vitest";
import {TestServer} from "@/tests/support/test-server";
import * as testUtils from "@/tests/support/test-utils";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";
import * as npmTestPackage from "@/tests/support/npm/npm-test-package";

// the server under test.
let server: TestServer;
// a signed-in browser.
let browser: ReturnType<typeof request.agent>;

beforeEach(async () => {
    server = await TestServer.create(testUtils.testDatabase);
    browser = await testUtils.loginTestUser(server.app);
    const token: string = await uploadKeyFixture.createUploadKey(testUtils.testDatabase);
    const packages: {name: string; version: string; packageJson: object}[] = [
        {
            name: "demo",
            version: "1.0.0",
            packageJson: {
                description: "A demo",
            },
        },
        {
            name: "demo",
            version: "1.1.0",
            packageJson: {
                description: "A better demo",
                keywords: ["widgets"],
                license: "MIT",
                author: {name: "Example Team"},
                homepage: "javascript:alert(1)",
                repository: {
                    type: "git",
                    url: "git+https://github.com/example/demo.git",
                },
                dependencies: {"left-pad": "^1.3.0"},
                peerDependencies: {react: ">=18"},
            },
        },
        {
            name: "@example/tools",
            version: "2.0.0-rc.1",
            packageJson: {
                description: "Scoped tools",
            },
        },
    ];
    for (const entry of packages) {
        const manifest: npmTestPackage.NpmTestManifest = {
            name: entry.name,
            version: entry.version,
        };
        const tarball: Buffer = npmTestPackage.npmTarball(
            manifest,
            JSON.stringify({
                ...manifest,
                ...entry.packageJson,
            }),
        );
        await request(server.app)
            .put(`/npm/main/${entry.name.replace("/", "%2f")}`)
            .set("Authorization", `Bearer ${token}`)
            .send(npmTestPackage.publishDocument(manifest, tarball))
            .expect(200);
    }
});
afterAll(async () => {
    await testUtils.testDatabase.close();
});

describe("npm pages", () => {
    it("lists each package's latest version, and filters by name, description and keyword", async () => {
        const list: string = (await browser.get("/npm-ui").expect(200)).text;
        expect(list).toContain('href="/npm-ui"');
        expect(list).toContain('href="/npm-ui/package/demo"');
        expect(list).toContain("A better demo");
        expect(list).toContain('<span class="badge">1.1.0</span>');
        expect(list).toContain('href="/npm-ui/package/@example/tools"');
        expect(list).toContain('<span class="badge">2.0.0-rc.1</span>');

        const byKeyword: string = (await browser.get("/npm-ui?q=widgets").expect(200)).text;
        expect(byKeyword).toContain("/npm-ui/package/demo");
        expect(byKeyword).not.toContain("/npm-ui/package/@example/tools");
        const byDescription: string = (await browser.get("/npm-ui?q=scoped").expect(200)).text;
        expect(byDescription).toContain("/npm-ui/package/@example/tools");
        expect(byDescription).not.toContain('"/npm-ui/package/demo"');
        expect((await browser.get("/npm-ui/repositories").expect(200)).text).toContain('href="/npm-ui"');
    });

    it("shows the latest version of a package with its versions, dependencies, tarball and install lines", async () => {
        const page: string = (await browser.get("/npm-ui/package/demo").expect(200)).text;
        expect(page).toContain('<code class="pkg-version">1.1.0</code>');
        expect(page).toContain('href="/npm-ui/package/demo?version=1.0.0"');
        expect(page).toContain("left-pad");
        expect(page).toContain("Peer dependencies");
        expect(page).toContain('href="/npm/main/demo/-/demo-1.1.0.tgz"');
        expect(page).toContain("sha512-");
        expect(page).toContain("npm install demo@1.1.0");
        expect(page).toContain("registry=http://127.0.0.1");
        expect(page).toContain("MIT");
        expect(page).toContain("Example Team");
        expect(page).toMatch(/service:test-upload-[0-9a-f]{8}/);
        expect(page).toContain('href="https://github.com/example/demo"');
        expect(page).not.toContain("javascript:");

        const older: string = (await browser.get("/npm-ui/package/demo?version=1.0.0").expect(200)).text;
        expect(older).toContain('<code class="pkg-version">1.0.0</code>');
        expect(older).toContain("This package declares no dependencies.");
        await browser.get("/npm-ui/package/demo?version=9.9.9").expect(404);
        await browser.get("/npm-ui/package/missing").expect(404);
        await browser.get("/npm-ui/package/Demo").expect(400);
    });

    it("shows a scoped package, with the registry line for its scope", async () => {
        const page: string = (await browser.get("/npm-ui/package/@example/tools").expect(200)).text;
        expect(page).toContain("Scoped tools");
        expect(page).toContain("@example:registry=http://127.0.0.1");
        expect(page).toContain('href="/npm/main/@example/tools/-/tools-2.0.0-rc.1.tgz"');
    });

    it("needs a signed-in browser user", async () => {
        const anonymous: request.Response = await request(server.app).get("/npm-ui");
        expect(anonymous.status).toBe(303);
        expect(anonymous.headers.location).toContain("/auth/login");
    });
});
