// this file checks monitoring controller behavior. These tests help catch changes that would break callers or
// stored data. The cases include: restricts monitoring api to admins; shows transfer audit logs to admins and
// supports action filtering.

import type {TestQueryResult} from "@/tests/support/test-database";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import request from "supertest";
import {afterAll, describe, expect, it} from "vitest";
import * as testUtils from "@/tests/support/test-utils";
import {TestServer} from "@/tests/support/test-server";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";

// maximum time allowed for a test that opens a server or uses the database.
const TEST_TIMEOUT_MS: number = 15000;
// sample release build document used by the upload and reporting tests.
const RELEASE_POM: string = `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.example</groupId>
  <artifactId>demo</artifactId>
  <version>1.0.0</version>
  <packaging>jar</packaging>
</project>
`;


// =====================================================================================================================
// this describes the saved audit count fields read from storage.
type AuditCountRow = {
    // number of items represented by this field.
    count: number;
};

// =====================================================================================================================
// a transaction response body before the test checks its id.
type TransactionResponseWire = {
    // the event's sequence number, unchecked.
    id?: unknown;
};

// ---------------------------------------------------------------------------------------------------------------------
// check the response shape and extract the transaction ID for later test requests.
function readTransactionId(response: request.Response): string {
    const bodyValue: unknown = response.body;
    const isObject: boolean = typeof bodyValue === "object" && bodyValue !== null && !Array.isArray(bodyValue);
    if (!isObject) {
        throw new Error("transaction response body is invalid");
    }
    const body: TransactionResponseWire = bodyValue as TransactionResponseWire;
    if (typeof body.id !== "string") {
        throw new Error("transaction response id is invalid");
    }
    return body.id;
}

// ---------------------------------------------------------------------------------------------------------------------
// write a small published package directory tree for listing and access-control tests.
async function seedPackageTree(tempRoot: string): Promise<void> {
    const versionRoot: string = path.join(tempRoot, "packages", "sample-app", "1.0.0");
    const artifactsRoot: string = path.join(versionRoot, "artifacts");

    await fs.mkdir(artifactsRoot, {recursive: true});
    await fs.writeFile(
        path.join(versionRoot, "buildinfo.json"),
        JSON.stringify(
            {
                repo: "https://github.com/example/sample-app",
                commit: "abcdef1234567890",
            },
            null,
            2
        ),
        "utf8"
    );
    await fs.writeFile(path.join(artifactsRoot, "sample-app-1.0.0.txt"), "artifact-data", "utf8");
}

// ---------------------------------------------------------------------------------------------------------------------
// create the configured server and storage used by this test's HTTP requests.
async function createTestApp(): Promise<TestServer> {
    const result: TestServer = await TestServer.create(testUtils.testDatabase);
    uploadKey = await uploadKeyFixture.createUploadKey(testUtils.testDatabase);
    await seedPackageTree(result.tempRoot);
    return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// wait until the asynchronous audit write appears, rather than assuming the HTTP response saved it already.
async function waitForAuditLog(database: TestServer["testDatabase"], action: string): Promise<void> {
    let isFound: boolean = false;
    for (let attempt: number = 0; attempt < 20 && !isFound; attempt += 1) {
        const result: TestQueryResult<AuditCountRow> = await database.query<AuditCountRow>(
            "SELECT COUNT(*) AS count FROM audit_logs WHERE action = $1",
            [action]
        );
        isFound = (result.rows[0]?.count || 0) > 0;
        if (!isFound) {
            await new Promise<void>((resolve) => setTimeout(resolve, 25));
        }
    }
    if (!isFound) {
        throw new Error(`Timed out waiting for audit log ${action}`);
    }
}

// upload client key generated per test app and accepted through the test database.
let uploadKey: string;

// ---------------------------------------------------------------------------------------------------------------------
// open a Maven release transaction with the test upload credential.
async function createReleaseTransaction(app: Parameters<typeof request>[0]): Promise<string> {
    const response: request.Response = await request(app)
        .post("/api/maven/transactions")
        .set("X-NuGet-ApiKey", uploadKey)
        .send({repository: "releases"})
        .expect(201);
    return readTransactionId(response);
}

// ---------------------------------------------------------------------------------------------------------------------
// upload a test file and the matching checksum sidecars needed to commit it.
async function putFileWithChecksums(
    app: Parameters<typeof request>[0],
    urlPath: string,
    content: string | Buffer
): Promise<void> {
    await request(app)
        .put(urlPath)
        .set("X-NuGet-ApiKey", uploadKey)
        .send(content)
        .expect(201);

    const algorithms: Array<"sha1" | "md5"> = ["sha1", "md5"];
    for (const algorithm of algorithms) {
        await request(app)
            .put(`${urlPath}.${algorithm}`)
            .set("X-NuGet-ApiKey", uploadKey)
            .send(crypto.createHash(algorithm).update(content).digest("hex"))
            .expect(201);
    }
}

afterAll(async (): Promise<void> => {
    await testUtils.testDatabase.close();
});

describe("monitoring routes and audit logs", () => {
    it("restricts monitoring api to admins", async () => {
        // check this behavior: restricts monitoring api to admins.
        const {app}: TestServer = await createTestApp();
        const nonAdmin: ReturnType<typeof request.agent> = await testUtils.loginTestUser(
            app,
            {loginName: "not-admin"}
        );

        await request(app).get("/api/monitoring/logs").expect(303);
        await nonAdmin.get("/api/monitoring/logs").expect(403);
    }, TEST_TIMEOUT_MS);

    it("shows transfer audit logs to admins and supports action filtering", async () => {
        // check this behavior: shows transfer audit logs to admins and supports action filtering.
        const {app, testDatabase: database}: TestServer = await createTestApp();
        const admin: ReturnType<typeof request.agent> = await testUtils.loginTestUser(
            app,
            {loginName: "admin-user", isAdmin: true}
        );
        const transactionId: string = await createReleaseTransaction(app);

        await putFileWithChecksums(
            app,
            `/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom`,
            RELEASE_POM
        );
        await putFileWithChecksums(
            app,
            `/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar`,
            Buffer.from("jar-1")
        );

        await request(app)
            .post(`/api/maven/transactions/${transactionId}/commit`)
            .set("X-NuGet-ApiKey", uploadKey)
            .send({})
            .expect(200);

        await waitForAuditLog(database, "TRANSACTION_COMMITTED");

        const filtered: request.Response = await admin
            .get("/api/monitoring/logs")
            .query({action: "TRANSACTION_COMMITTED"})
            .expect(200);

        expect(filtered.body.items.length).toBeGreaterThan(0);
        expect(filtered.body.items[0].action).toBe("TRANSACTION_COMMITTED");
        expect(filtered.body.items[0].actorType).toBe("api_key_user");
        expect(filtered.body.items[0].authMethod).toBe("api_key");
        expect(filtered.body.items[0].actorLogin).toMatch(/^test-upload-/);
    }, TEST_TIMEOUT_MS);

    it("serves the monitoring html page to admins", async () => {
        // check this behavior: serves the monitoring html page to admins.
        const {app}: TestServer = await createTestApp();
        const admin: ReturnType<typeof request.agent> = await testUtils.loginTestUser(
            app,
            {loginName: "admin-user", isAdmin: true}
        );

        const response: request.Response = await admin
            .get("/monitoring")
            .expect(200)
            .expect("Content-Type", /html/);

        expect(response.text).toContain("Monitoring");
        expect(response.text).toContain("monitoring-content");
        // the monitoring page renders inside the shared shell, with the utility entry marked current.
        expect(response.text).toContain("shell-sidebar");
        expect(response.text).toContain('href="/monitoring" aria-current="page"');
        expect(response.text).toContain("/js/monitoring/audit-log-page.js");
    }, TEST_TIMEOUT_MS);
});
