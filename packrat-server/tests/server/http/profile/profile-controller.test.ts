// checks /account, the legacy /profile redirect, and self-service personal API key creation on /account/keys,
// including reading private Maven artifacts with a newly minted personal API key.

import * as crypto from "node:crypto";
import request from "supertest";
import {afterAll, describe, expect, it} from "vitest";
import * as testUtils from "@/tests/support/test-utils";
import {TestServer} from "@/tests/support/test-server";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";

// maximum time allowed for a test that opens a server or uses the database.
const TEST_TIMEOUT_MS: number = 15000;

// sample release build document used by the upload and download tests.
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
// a transaction response body before the test checks its id.
type TransactionResponseWire = {
    id?: unknown;
};

// =====================================================================================================================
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
    const result: string = body.id;
    return result;
}

// =====================================================================================================================
// extract the newly minted API key revealed once in the /account/keys HTML banner.
function readMintedKey(html: string): string {
    const match: RegExpExecArray | null = /<code>(yd_[A-Za-z0-9_-]{30,})<\/code>/.exec(html);
    if (match === null) {
        throw new Error("expected minted yd_... key in /account/keys banner");
    }
    const result: string = match[1];
    return result;
}

// =====================================================================================================================
// open a Maven release transaction with the test upload credential.
async function createReleaseTransaction(
    app: Parameters<typeof request>[0],
    uploadKey: string,
): Promise<string> {
    const response: request.Response = await request(app)
        .post("/api/maven/transactions")
        .set("X-NuGet-ApiKey", uploadKey)
        .send({repository: "releases"})
        .expect(201);
    const result: string = readTransactionId(response);
    return result;
}

// =====================================================================================================================
// upload the SHA-1 and MD5 sidecar files that prove the staged artifact's contents.
async function uploadChecksumSidecars(
    app: Parameters<typeof request>[0],
    uploadKey: string,
    artifactPath: string,
    content: string | Buffer,
): Promise<void> {
    const algorithms: Array<"sha1" | "md5"> = ["sha1", "md5"];
    for (const algorithm of algorithms) {
        await request(app)
            .put(`${artifactPath}.${algorithm}`)
            .set("X-NuGet-ApiKey", uploadKey)
            .send(crypto.createHash(algorithm).update(content).digest("hex"))
            .expect(201);
    }
}

// =====================================================================================================================
// collect response bytes without converting them to text, so download tests compare exact contents.
function binaryParser(
    response: request.Response,
    callback: (error: Error | null, body: Buffer) => void,
): void {
    response.setEncoding("binary");
    let data: string = "";
    response.on("data", (chunk) => {
        data += chunk;
    });
    response.on("end", () => {
        callback(null, Buffer.from(data, "binary"));
    });
}

afterAll(async (): Promise<void> => {
    await testUtils.testDatabase.close();
});

describe("account and personal api key routes", () => {
    it("redirects unauthenticated users from /account and /profile", async () => {
        const {app}: TestServer = await TestServer.create(testUtils.testDatabase);

        await request(app)
            .get("/account")
            .expect(303)
            .expect("Location", /\/auth\/login\?next=%2Faccount/);

        await request(app)
            .get("/profile")
            .expect(303)
            .expect("Location", /\/auth\/login\?next=%2Fprofile/);
    }, TEST_TIMEOUT_MS);

    it("redirects signed-in legacy /profile requests to /account and renders /account inside the shared shell", async () => {
        const {app}: TestServer = await TestServer.create(testUtils.testDatabase);
        const agent: ReturnType<typeof request.agent> = await testUtils.loginTestUser(
            app,
            {loginName: "shell-user"},
        );

        await agent
            .get("/profile")
            .expect(303)
            .expect("Location", "/account");

        const response: request.Response = await agent
            .get("/account")
            .expect(200)
            .expect("Content-Type", /html/);

        expect(response.text).toContain("shell-sidebar");
        expect(response.text).toContain('href="/account" aria-current="page"');
        expect(response.text).toContain('href="/account/keys"');
        expect(response.text).toContain('href="/llm-tools"');
    }, TEST_TIMEOUT_MS);

    it("allows a user to mint multiple named personal keys and reveals each secret only once", async () => {
        const {app}: TestServer = await TestServer.create(testUtils.testDatabase);
        const agent: ReturnType<typeof request.agent> = await testUtils.loginTestUser(
            app,
            {loginName: "profile-user"},
        );

        const initialInventory: request.Response = await agent.get("/account/keys").expect(200);
        expect(initialInventory.text).toContain("You have no personal keys yet");
        const csrfToken: string = (await agent.get("/api/me").expect(200)).body.user.csrfToken;

        await agent
            .post("/account/keys")
            .type("form")
            .send({name: "laptop"})
            .expect(403);

        const firstCreated: request.Response = await agent
            .post("/account/keys")
            .type("form")
            .send({
                _csrf: csrfToken,
                name: "laptop-maven",
                expiresInDays: "90",
            })
            .expect(200);
        const firstToken: string = readMintedKey(firstCreated.text);
        expect(firstCreated.text).toContain("laptop-maven");

        const secondCreated: request.Response = await agent
            .post("/account/keys")
            .type("form")
            .send({
                _csrf: csrfToken,
                name: "codex-mcp",
                expiresInDays: "",
                ceiling: "readonly",
            })
            .expect(200);
        const secondToken: string = readMintedKey(secondCreated.text);
        expect(secondToken).not.toBe(firstToken);

        const afterInventory: request.Response = await agent.get("/account/keys").expect(200);
        expect(afterInventory.text).toContain("laptop-maven");
        expect(afterInventory.text).toContain("codex-mcp");
        expect(afterInventory.text).not.toContain(firstToken);
        expect(afterInventory.text).not.toContain(secondToken);
    }, TEST_TIMEOUT_MS);

    it("allows generated personal api keys to read private maven artifacts", async () => {
        const {app}: TestServer = await TestServer.create(testUtils.testDatabase);
        const uploadKey: string = await uploadKeyFixture.createUploadKey(testUtils.testDatabase);
        const agent: ReturnType<typeof request.agent> = await testUtils.loginTestUser(
            app,
            {loginName: "maven-key-user"},
        );
        const csrfToken: string = (await agent.get("/api/me").expect(200)).body.user.csrfToken;

        const created: request.Response = await agent
            .post("/account/keys")
            .type("form")
            .send({
                _csrf: csrfToken,
                name: "maven-reader",
                expiresInDays: "",
            })
            .expect(200);
        const apiKey: string = readMintedKey(created.text);
        const basicAuth: string = `Basic ${Buffer.from(`ci:${apiKey}`).toString("base64")}`;
        const transactionId: string = await createReleaseTransaction(app, uploadKey);
        const jarBuffer: Buffer = Buffer.from("jar-1");
        const pomPath: string = `/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom`;
        const jarPath: string = `/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar`;

        await request(app)
            .put(pomPath)
            .set("X-NuGet-ApiKey", uploadKey)
            .send(RELEASE_POM)
            .expect(201);
        await uploadChecksumSidecars(app, uploadKey, pomPath, RELEASE_POM);

        await request(app)
            .put(jarPath)
            .set("X-NuGet-ApiKey", uploadKey)
            .send(jarBuffer)
            .expect(201);
        await uploadChecksumSidecars(app, uploadKey, jarPath, jarBuffer);

        await request(app)
            .post(`/api/maven/transactions/${transactionId}/commit`)
            .set("X-NuGet-ApiKey", uploadKey)
            .send({})
            .expect(200);

        await request(app)
            .get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar")
            .set("Authorization", basicAuth)
            .buffer(true)
            .parse(binaryParser)
            .expect(200);
    }, TEST_TIMEOUT_MS);
});
