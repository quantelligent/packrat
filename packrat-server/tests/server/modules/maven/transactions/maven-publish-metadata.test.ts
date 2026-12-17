// this file checks publish-time metadata behavior. These tests help catch changes that would break callers or
// stored data. The cases include: POM metadata is read back with the release and shown on the package page; README.md
// publishes with checksums and renders on the About tab with injected HTML escaped.

import * as crypto from "node:crypto";
import request from "supertest";
import {afterAll, describe, expect, it} from "vitest";
import * as testUtils from "@/tests/support/test-utils";
import {MavenCoordinates} from "@/modules/maven/maven-coordinates";
import type {MavenRelease} from "@/modules/maven/maven-release";
import {TestServer} from "@/tests/support/test-server";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";

// maximum time allowed for a test that opens a server or uses the database.
const TEST_TIMEOUT_MS: number = 15000;

// POM carrying every publication metadata field the page can show.
const RICH_POM: string = `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.example</groupId>
  <artifactId>demo</artifactId>
  <version>1.0.0</version>
  <packaging>jar</packaging>
  <name>Demo Library</name>
  <description>Demo description.</description>
  <url>https://example.com/demo</url>
  <licenses>
    <license><name>MIT</name></license>
    <license><name>Apache-2.0</name></license>
  </licenses>
  <scm><url>https://github.com/example/demo.git</url></scm>
  <dependencies>
    <dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId><version>2.0.13</version></dependency>
    <dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><version>5.11.3</version><scope>test</scope></dependency>
  </dependencies>
</project>
`;

// plain POM without optional metadata, used for the README publish.
const PLAIN_POM: string = `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.example</groupId>
  <artifactId>demo</artifactId>
  <version>1.0.0</version>
  <packaging>jar</packaging>
</project>
`;

// README with markdown to render and raw HTML that must stay escaped.
const README: string = "# Demo Guide\n\nInstall with **Maven**.\n\n<script>alert(\"readme\")</script>\n";

// =====================================================================================================================
// a transaction response body before the test checks its id.
type TransactionResponseWire = {
    // the transaction id, unchecked.
    id?: unknown;
};

// ---------------------------------------------------------------------------------------------------------------------
// check the response shape and extract the transaction ID for later test requests.
function readTransactionId(response: request.Response): string {
    const body: TransactionResponseWire = response.body as TransactionResponseWire;
    if (typeof body.id !== "string") {
        throw new Error("transaction response id is invalid");
    }
    return body.id;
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

describe("Maven publish-time metadata", () => {
    it("reads POM metadata back with the release and shows it on the package page", async () => {
        // check this behavior: reads POM metadata back with the release and shows it on the package page.
        const {app, packRatServer: core}: TestServer = await TestServer.create(testUtils.testDatabase);
        uploadKey = await uploadKeyFixture.createUploadKey(testUtils.testDatabase);
        const transactionId: string = await createReleaseTransaction(app);
        const base: string = `/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0`;
        await putFileWithChecksums(app, `${base}/demo-1.0.0.pom`, RICH_POM);
        await putFileWithChecksums(app, `${base}/demo-1.0.0.jar`, Buffer.from("jar-1"));
        await request(app)
            .post(`/api/maven/transactions/${transactionId}/commit`)
            .set("X-NuGet-ApiKey", uploadKey)
            .send({})
            .expect(200);

        const coordinates: MavenCoordinates = new MavenCoordinates("com.example", "demo", "1.0.0");
        const release: MavenRelease | null = await core.maven!.releases("releases")!.release(core.entityManager.fork(), coordinates);
        expect(release?.name).toBe("Demo Library");
        expect(release?.description).toBe("Demo description.");
        expect(release?.url).toBe("https://example.com/demo");
        expect(release?.scmUrl).toBe("https://github.com/example/demo.git");
        expect(release?.licenses).toEqual(["MIT", "Apache-2.0"]);
        expect(release?.dependencies).toEqual([
            {groupId: "org.slf4j", artifactId: "slf4j-api", version: "2.0.13"},
            {groupId: "org.junit.jupiter", artifactId: "junit-jupiter", version: "5.11.3", scope: "test"},
        ]);

        const browser: Awaited<ReturnType<typeof testUtils.loginTestUser>> = await testUtils.loginTestUser(app);
        const page: request.Response = await browser.get("/maven-ui/package/releases/com.example/demo/1.0.0").expect(200);
        expect(page.text).toContain('<span class="rail-label">POM name</span><span class="kv-val">Demo Library</span>');
        expect(page.text).toContain("Demo description.");
        expect(page.text).toContain('href="https://example.com/demo"');
        expect(page.text).toContain('href="https://github.com/example/demo.git"');
        expect(page.text).toContain("MIT, Apache-2.0");
        expect(page.text).toContain("org.slf4j:slf4j-api");
        expect(page.text).toContain("org.junit.jupiter:junit-jupiter");
        expect(page.text).toContain('<span class="badge tag">test</span>');
    }, TEST_TIMEOUT_MS);

    it("publishes README.md with checksums and renders it on the About tab with HTML escaped", async () => {
        // check this behavior: publishes README.md with checksums and renders it on the About tab with HTML escaped.
        const {app}: TestServer = await TestServer.create(testUtils.testDatabase);
        uploadKey = await uploadKeyFixture.createUploadKey(testUtils.testDatabase);
        const transactionId: string = await createReleaseTransaction(app);
        const base: string = `/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0`;
        await putFileWithChecksums(app, `${base}/demo-1.0.0.pom`, PLAIN_POM);
        await putFileWithChecksums(app, `${base}/demo-1.0.0.jar`, Buffer.from("jar-1"));
        // the version-directory README and its sidecars are accepted like any published file.
        await putFileWithChecksums(app, `${base}/README.md`, README);
        await request(app)
            .post(`/api/maven/transactions/${transactionId}/commit`)
            .set("X-NuGet-ApiKey", uploadKey)
            .send({})
            .expect(200);

        const download: request.Response = await request(app)
            .get("/maven/releases/com/example/demo/1.0.0/README.md")
            .set("X-NuGet-ApiKey", uploadKey)
            .expect(200);
        expect(download.headers["content-type"]).toContain("text/markdown");
        expect(download.text).toBe(README);

        const browser: Awaited<ReturnType<typeof testUtils.loginTestUser>> = await testUtils.loginTestUser(app);
        const page: request.Response = await browser.get("/maven-ui/package/releases/com.example/demo/1.0.0").expect(200);
        expect(page.text).toContain("<h1>Demo Guide</h1>");
        expect(page.text).toContain("<strong>Maven</strong>");
        expect(page.text).toContain(">README.md</a>");
        expect(page.text).toContain('id="pkg-tab-about" checked');
        expect(page.text).toContain("&lt;script&gt;");
        expect(page.text).not.toContain('<script>alert("readme")</script>');
    }, TEST_TIMEOUT_MS);
});
