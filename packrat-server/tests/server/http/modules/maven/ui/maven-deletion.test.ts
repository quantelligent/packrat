// administrator deletion of Maven releases and packages, with download and same-repository dependency safety checks.
import request from "supertest";
import {afterAll, describe, expect, it} from "vitest";
import {Mount} from "@/core/namespace/mount";
import type {PackageVersionDownloads} from "@/core/stats/download-stats";
import {TestServer} from "@/tests/support/test-server";
import * as testUtils from "@/tests/support/test-utils";
import * as mavenTestRelease from "@/tests/support/maven/maven-test-release";
import type {MavenTestReleaseOptions} from "@/tests/support/maven/maven-test-release";
import {TransactionClient} from "@/tests/support/transactions/transaction-client";

// ---------------------------------------------------------------------------------------------------------------------
// publish through the real transaction lifecycle.
async function publish(version: string, options: MavenTestReleaseOptions = {}): Promise<void> {
    const client: TransactionClient = new TransactionClient(
        testServer.packRatServer.entityManager,
        testServer.packRatServer.transactionService,
    );
    await mavenTestRelease.publishMavenRelease(client, version, options);
}

// ---------------------------------------------------------------------------------------------------------------------
// sign in a browser user with or without the administrators role.
async function login(isAdmin: boolean): Promise<ReturnType<typeof request.agent>> {
    const result: ReturnType<typeof request.agent> = await testUtils.loginTestUser(testServer.app, {
        subject: isAdmin ? "delete-admin" : "delete-viewer",
        loginName: isAdmin ? "delete-admin" : "delete-viewer",
        isAdmin,
    });
    return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// read the CSRF secret shared by the deletion forms.
async function csrfOf(browser: ReturnType<typeof request.agent>, version: string = "1.0.0"): Promise<string> {
    const page: request.Response = await browser.get(`/maven-ui/package/releases/com.example/demo/${version}`).expect(200);
    const result: string = /name="_csrf" value="([^"]+)"/.exec(page.text)?.[1] ?? "";
    expect(result).not.toBe("");
    return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// submit one deletion form with its CSRF secret.
function deletePath(
    browser: ReturnType<typeof request.agent>,
    path: string,
    csrfToken: string,
): request.Test {
    const result: request.Test = browser.post(path).type("form").send({_csrf: csrfToken});
    return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// wait for the asynchronous download counters before testing the safety rule.
async function waitForDownloads(expected: number): Promise<void> {
    let total: number = -1;
    for (let attempt: number = 0; attempt < 40 && total !== expected; attempt += 1) {
        const counts: PackageVersionDownloads[] = await testServer.packRatServer.entityManager.transactional(
            (entityManager) => testServer.packRatServer.downloadStats.countsForPackage(
                entityManager,
                new Mount("maven", "releases"),
                "com.example:demo",
            ),
        );
        total = counts.reduce((sum, entry) => sum + entry.downloadCount, 0);
        if (total !== expected) {
            await new Promise<void>((resolve) => {setTimeout(resolve, 25);});
        }
    }
    expect(total).toBe(expected);
}

let testServer: TestServer;

afterAll(async () => {
    await testUtils.testDatabase.close();
});

describe("Maven deletion", () => {
    it("shows deletion only to administrators and requires the session's CSRF token", async () => {
        testServer = await TestServer.create(testUtils.testDatabase);
        await publish("1.0.0");
        const viewer: ReturnType<typeof request.agent> = await login(false);
        const page: request.Response = await viewer.get("/maven-ui/package/releases/com.example/demo/1.0.0").expect(200);
        expect(page.text).not.toContain("Delete the whole package");
        const viewerSession: request.Response = await viewer.get("/api/me").expect(200);
        await deletePath(viewer, "/maven-ui/package/releases/com.example/demo/1.0.0/delete", viewerSession.body.user.csrfToken)
            .expect(403);

        const administrator: ReturnType<typeof request.agent> = await login(true);
        const adminPage: request.Response = await administrator.get("/maven-ui/package/releases/com.example/demo/1.0.0").expect(200);
        expect(adminPage.text).toContain("Delete release 1.0.0");
        expect(adminPage.text).toContain("Delete the whole package");
        expect(adminPage.text).toContain("class=\"maven-delete\"");
        await administrator.post("/maven-ui/package/releases/com.example/demo/1.0.0/delete").type("form").send({}).expect(403);
        await administrator.get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar").expect(200);
    });

    it("deletes one unused release, updates metadata, and allows deliberate republication", async () => {
        testServer = await TestServer.create(testUtils.testDatabase);
        await publish("1.0.0");
        await publish("2.0.0");
        const administrator: ReturnType<typeof request.agent> = await login(true);
        const csrfToken: string = await csrfOf(administrator);
        const deleted: request.Response = await deletePath(
            administrator,
            "/maven-ui/package/releases/com.example/demo/1.0.0/delete",
            csrfToken,
        ).expect(303);
        expect(decodeURIComponent(deleted.headers.location)).toContain("Deleted com.example:demo:1.0.0");
        await administrator.get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar").expect(404);
        await administrator.get("/maven/releases/com/example/demo/2.0.0/demo-2.0.0.jar").expect(200);
        const metadata: request.Response = await administrator.get("/maven/releases/com/example/demo/maven-metadata.xml").expect(200);
        expect(metadata.text).not.toContain("<version>1.0.0</version>");
        expect(metadata.text).toContain("<version>2.0.0</version>");
        const index: request.Response = await administrator.get(deleted.headers.location).expect(200);
        expect(index.text).toContain("Deleted com.example:demo:1.0.0");

        await publish("1.0.0");
        await administrator.get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar").expect(200);
    });

    it("refuses downloads and applies the same safety rule to the whole package", async () => {
        testServer = await TestServer.create(testUtils.testDatabase);
        await publish("1.0.0");
        await publish("2.0.0");
        const administrator: ReturnType<typeof request.agent> = await login(true);
        await administrator.get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar").expect(200);
        await waitForDownloads(1);
        const csrfToken: string = await csrfOf(administrator);

        const releaseRefusal: request.Response = await deletePath(
            administrator,
            "/maven-ui/package/releases/com.example/demo/1.0.0/delete",
            csrfToken,
        ).expect(303);
        expect(decodeURIComponent(releaseRefusal.headers.location)).toContain("recorded downloads");
        const packageRefusal: request.Response = await deletePath(
            administrator,
            "/maven-ui/package/releases/com.example/demo/delete",
            csrfToken,
        ).expect(303);
        expect(decodeURIComponent(packageRefusal.headers.location)).toContain("recorded downloads");
        await administrator.get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar").expect(200);
        await administrator.get("/maven/releases/com/example/demo/2.0.0/demo-2.0.0.jar").expect(200);
    });

    it("refuses known POM dependents until those releases or packages are deleted first", async () => {
        testServer = await TestServer.create(testUtils.testDatabase);
        await publish("1.0.0");
        const dependency: string = "<dependencies><dependency><groupId>com.example</groupId><artifactId>demo</artifactId>"
            + "<version>1.0.0</version></dependency></dependencies>";
        await publish("1.0.0", {artifactId: "consumer", pomExtra: dependency});
        const administrator: ReturnType<typeof request.agent> = await login(true);
        const csrfToken: string = await csrfOf(administrator);

        const releaseRefusal: request.Response = await deletePath(
            administrator,
            "/maven-ui/package/releases/com.example/demo/1.0.0/delete",
            csrfToken,
        ).expect(303);
        expect(decodeURIComponent(releaseRefusal.headers.location)).toContain("declares a dependency");
        const packageRefusal: request.Response = await deletePath(
            administrator,
            "/maven-ui/package/releases/com.example/demo/delete",
            csrfToken,
        ).expect(303);
        expect(decodeURIComponent(packageRefusal.headers.location)).toContain("declares a dependency");
        await administrator.get("/maven-ui/package/releases/com.example/demo/1.0.0").expect(200);

        await deletePath(administrator, "/maven-ui/package/releases/com.example/consumer/delete", csrfToken).expect(303);
        await deletePath(administrator, "/maven-ui/package/releases/com.example/demo/1.0.0/delete", csrfToken).expect(303);
        await administrator.get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar").expect(404);
    });

    it("deletes every unused release of a package and removes its metadata", async () => {
        testServer = await TestServer.create(testUtils.testDatabase);
        await publish("1.0.0");
        await publish("2.0.0");
        const administrator: ReturnType<typeof request.agent> = await login(true);
        const csrfToken: string = await csrfOf(administrator);
        const deleted: request.Response = await deletePath(
            administrator,
            "/maven-ui/package/releases/com.example/demo/delete",
            csrfToken,
        ).expect(303);
        expect(decodeURIComponent(deleted.headers.location)).toContain("2 releases");
        await administrator.get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar").expect(404);
        await administrator.get("/maven/releases/com/example/demo/2.0.0/demo-2.0.0.jar").expect(404);
        await administrator.get("/maven/releases/com/example/demo/maven-metadata.xml").expect(404);
        const index: request.Response = await administrator.get(deleted.headers.location).expect(200);
        expect(index.text).toContain("Deleted com.example:demo and its 2 releases.");
        expect(index.text).not.toContain("<h3><a href=\"/maven-ui/package/releases/com.example/demo");
    });
});
