// this file checks maven release controller behavior. These tests help catch changes that would break callers or
// stored data. The cases include: deploys pom and jar to the releases repository, serves files and metadata.

import type {Transaction} from "@/core/transactions/transaction";

import * as z from "zod";
import * as crypto from "node:crypto";
import {Dirent} from "node:fs";
import {Express} from "express";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import request from "supertest";
import {afterAll, afterEach, describe, expect, it, onTestFinished, vi} from "vitest";
import * as testUtils from "@/tests/support/test-utils";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";
import {TransactionStore} from "@/core/transactions/transaction-store";
import {BlobStore} from "@/core/storage/blobs/blob-store";
import {TransactionEntity} from "@/core/transactions/transaction-entity";

import * as mavenModule from "@/modules/maven/maven-module";
import type {MavenRelease} from "@/modules/maven/maven-release";
import {MavenReleaseRepository} from "@/modules/maven/persistence/maven-release-repository";
import {MavenCoordinates} from "@/modules/maven/maven-coordinates";
import {CatalogReader} from "@/core/catalog/catalog-reader";
import {Mount} from "@/core/namespace/mount";
import {ServerEnvironment} from "@/server-environment";
import {ServerConfig} from "@/server/server-config";

// maximum time allowed for a test that opens a server or uses the database.
const TEST_TIMEOUT_MS: number = 15000;
// sample Maven build document sent with the test package.
const TEST_POM: string = `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.example</groupId>
  <artifactId>demo</artifactId>
  <version>1.0.0</version>
  <packaging>jar</packaging>
  <name>demo</name>
</project>
`;

// sample build document with a different release version.
const TEST_POM_V2: string = TEST_POM
  .replace("<version>1.0.0</version>", "<version>1.1.0</version>");

// sample Maven dependency-list document that can be published without a JAR.
const TEST_BOM_POM: string = `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.example</groupId>
  <artifactId>demo-bom</artifactId>
  <version>1.0.0</version>
  <packaging>pom</packaging>
  <name>demo-bom</name>
</project>
`;

// =====================================================================================================================
// a server under test, its temporary storage root, and the test database.
type ReleaseRouterTestApp = {
  // temporary directory owned by the current test setup.
  tempRoot: string;
  // the Express application used by a test's HTTP client.
  app: Express;
  // the test database, reset before each test.
  database: typeof testUtils.testDatabase;
};

// =====================================================================================================================
// a test app when the test only sends requests.
type TestAppOnly = Pick<ReleaseRouterTestApp, "app">;

// =====================================================================================================================
// a test app when the test also reads the database.
type TestAppWithDatabase = Pick<ReleaseRouterTestApp, "app" | "database">;

// =====================================================================================================================
// a test app when the test also reads the storage root.
type TestAppWithRoot = Pick<ReleaseRouterTestApp, "app" | "tempRoot">;

// =====================================================================================================================
// a request agent that carries a signed-in session.
type LoggedInAgent = Awaited<ReturnType<typeof testUtils.loginTestUser>>;

// =====================================================================================================================
// the traceability fields a test sends to a transaction.
type TraceabilityPatch = {
  // the Git commit hash identifying the source used to build this package.
  githubCommit?: string;
  // the GitHub repository where the package source lives.
  githubRepo?: string;
};

// upload client key generated per test app and accepted through the test database.
let uploadKey: string;

// ---------------------------------------------------------------------------------------------------------------------
// create the configured server and storage used by this test's HTTP requests.
async function createTestApp(): Promise<ReleaseRouterTestApp> {
  const tempRoot: string = await fs.mkdtemp(path.join(os.tmpdir(), "packrat-maven-test-"));
  process.env.NODE_ENV = "test";
  process.env.PACKRAT_DATA_ROOT = tempRoot;
  testUtils.applyTestEnv();
  await testUtils.testDatabase.reset();
  uploadKey = await uploadKeyFixture.createUploadKey(testUtils.testDatabase);

  const baseConfig: ServerConfig = ServerEnvironment.serverConfig(process.env);
  const testConfig: ServerConfig = new ServerConfig({
    core: {
      ...baseConfig.core,
      isTestLoginEnabled: true,
      isInsecureHttpAllowed: true,
    },
  });
  const serverModule: typeof import("@/main") = await import("@/main.js");
  const applicationServer: InstanceType<typeof serverModule.Main> = new serverModule.Main(
    testConfig,
    {database: testUtils.testDatabase},
  );
  await applicationServer.packRatServer.open();
  onTestFinished(async (): Promise<void> => {
    await applicationServer.close();
  });
  const result: ReleaseRouterTestApp = {
    tempRoot,
    app: applicationServer.httpServer.application,
    database: testUtils.testDatabase,
  };
  return result;
}

afterEach(async (): Promise<void> => {
  const root: string | undefined = process.env.PACKRAT_DATA_ROOT;
  if (root) {
    await fs.rm(root, { recursive: true, force: true });
  }
  await testUtils.testDatabase.reset();
  delete process.env.PACKRAT_DATA_ROOT;
});

afterAll(async (): Promise<void> => {
  await testUtils.testDatabase.close();
});

describe("maven router", () => {
  it("deploys pom and jar to the releases repository, serves files and metadata", async () => {
    // check this behavior: deploys pom and jar to the releases repository, serves files and metadata.
    const {app, database}: TestAppWithDatabase = await createTestApp();
    const jarBuffer: Buffer = Buffer.from("jar-content-1");
    const transactionId: string = await createReleaseTransaction(app);

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom`)
      .set("X-NuGet-ApiKey", uploadKey)
      .set("Content-Type", "application/xml")
      .send(TEST_POM)
      .expect(201);
    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom.sha1`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(hashHex("sha1", TEST_POM))
      .expect(201);
    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom.md5`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(hashHex("md5", TEST_POM))
      .expect(201);

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar`)
      .set("X-NuGet-ApiKey", uploadKey)
      .set("Content-Type", "application/java-archive")
      .send(jarBuffer)
      .expect(201);
    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar.sha1`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(hashHex("sha1", jarBuffer))
      .expect(201);
    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar.md5`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(hashHex("md5", jarBuffer))
      .expect(201);

    await request(app)
      .get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar")
      .set("X-NuGet-ApiKey", uploadKey)
      .expect(404);

    await request(app)
      .post(`/api/maven/transactions/${transactionId}/commit`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send({})
      .expect(200)
      .expect((response) => {
        expect(response.body.status).toBe("committed");
      });

    const pomResponse: request.Response = await request(app)
      .get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom")
      .set("X-NuGet-ApiKey", uploadKey)
      .expect(200);
    expect(pomResponse.text).toContain("<artifactId>demo</artifactId>");

    const jarResponse: request.Response = await request(app)
      .get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar")
      .set("X-NuGet-ApiKey", uploadKey)
      .buffer(true)
      .parse(binaryParser)
      .expect(200);
    expect(Buffer.compare(requireBufferBody(jarResponse), jarBuffer)).toBe(0);

    const metadataResponse: request.Response = await request(app)
      .get("/maven/releases/com/example/demo/maven-metadata.xml")
      .set("X-NuGet-ApiKey", uploadKey)
      .expect(200);
    expect(metadataResponse.text).toContain("<version>1.0.0</version>");

    const namedMetadataResponse: request.Response = await request(app)
      .get("/maven/releases/com/example/demo/maven-metadata.xml")
      .set("X-NuGet-ApiKey", uploadKey)
      .expect(200);
    expect(namedMetadataResponse.text).toContain("<version>1.0.0</version>");

    await request(app)
      .get("/maven/unknown/com/example/demo/maven-metadata.xml")
      .set("X-NuGet-ApiKey", uploadKey)
      .expect(404);

    await request(app)
      .head("/maven/unknown/com/example/demo/maven-metadata.xml")
      .set("X-NuGet-ApiKey", uploadKey)
      .expect(404);

    await request(app)
      .put("/maven/unknown/com/example/demo/1.0.0/demo-1.0.0.jar")
      .set("X-NuGet-ApiKey", uploadKey)
      .send(Buffer.from("must-not-be-staged"))
      .expect(404);

    const checksumResponse: request.Response = await request(app)
      .get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar.sha1")
      .set("X-NuGet-ApiKey", uploadKey)
      .expect(200);
    expect(checksumResponse.text).toMatch(/^[a-f0-9]{40}$/);
  }, TEST_TIMEOUT_MS);

  it("deploys a zip-packaged release and serves the zip and pom", async () => {
    // check this behavior: deploys a zip-packaged release and serves the zip and pom.
    const {app}: TestAppOnly = await createTestApp();
    const zipBuffer: Buffer = Buffer.from("zip-content-1");
    const zipPom: string = TEST_POM.replace("<packaging>jar</packaging>", "<packaging>zip</packaging>");
    const transactionId: string = await createReleaseTransaction(app);

    await putFileWithChecksums(app, "com/example/demo/1.0.0/demo-1.0.0.pom", transactionId, zipPom);
    await putFileWithChecksums(app, "com/example/demo/1.0.0/demo-1.0.0.zip", transactionId, zipBuffer);

    await request(app)
      .post(`/api/maven/transactions/${transactionId}/commit`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send({})
      .expect(200);

    const pomResponse: request.Response = await request(app)
      .get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom")
      .set("X-NuGet-ApiKey", uploadKey)
      .expect(200);
    expect(pomResponse.text).toContain("<packaging>zip</packaging>");

    const zipResponse: request.Response = await request(app)
      .get("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.zip")
      .set("X-NuGet-ApiKey", uploadKey)
      .buffer(true)
      .parse(binaryParser)
      .expect(200);
    expect(zipResponse.headers["content-type"]).toContain("application/zip");
    expect(Buffer.compare(requireBufferBody(zipResponse), zipBuffer)).toBe(0);
  }, TEST_TIMEOUT_MS);

  it("rejects release uploads from session users and generated api keys", async () => {
    // check this behavior: rejects release uploads from session users and generated api keys.
    const {app}: TestAppOnly = await createTestApp();
    const agent: LoggedInAgent = await testUtils.loginTestUser(
      app,
      {loginName: "release-uploader"}
    );
    const apiKey: string = await uploadKeyFixture.createPersonalApiKey(testUtils.testDatabase);
    const basicAuth: string = `Basic ${Buffer.from(`ci:${apiKey}`).toString("base64")}`;

    // either can open a transaction, but neither may write a release into it.
    const sessionTransaction: request.Response = await agent.post("/transactions").send({}).expect(201);
    const keyTransaction: request.Response = await request(app).post("/transactions").set("Authorization", basicAuth).expect(201);
    await agent
      .put(`/transactions/${sessionTransaction.body.id}/maven/releases/com/example/demo/1.2.0/demo-1.2.0.pom`)
      .send(TEST_POM_V2.replace(/1\.1\.0/g, "1.2.0"))
      .expect(403)
      .expect((response) => {
        expect(response.body.error).toBe("upload_forbidden");
      });

    await request(app)
      .put(`/transactions/${keyTransaction.body.id}/maven/releases/com/example/demo/1.2.0/demo-1.2.0.jar`)
      .set("Authorization", basicAuth)
      .send(Buffer.from("jar-content-2"))
      .expect(403)
      .expect((response) => {
        expect(response.body.error).toBe("upload_forbidden");
      });
  }, TEST_TIMEOUT_MS);

  it("rejects duplicate release uploads", async () => {
    // check this behavior: rejects duplicate release uploads.
    const {app}: TestAppOnly = await createTestApp();
    await putRelease(app, "1.0.0", TEST_POM, "jar-content-1");

    const transactionId: string = await createReleaseTransaction(app);
    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(Buffer.from("jar-content-1"))
      .expect(409);
  }, TEST_TIMEOUT_MS);

  it("stores and serves a companion bom alongside an existing release", async () => {
    // check this behavior: stores and serves a companion bom alongside an existing release.
    const {app, database, tempRoot}: ReleaseRouterTestApp = await createTestApp();
    await putRelease(app, "1.0.0", TEST_POM, "jar-content-1", TEST_BOM_POM);

    const pomResponse: request.Response = await request(app)
      .get("/maven/releases/com/example/demo/1.0.0/demo-bom-1.0.0.pom")
      .set("X-NuGet-ApiKey", uploadKey)
      .expect(200);
    expect(pomResponse.text).toContain("<packaging>pom</packaging>");

  }, TEST_TIMEOUT_MS);

  it("removes the old staging and prod endpoints", async () => {
    // check this behavior: removes the old staging and prod endpoints.
    const {app}: TestAppOnly = await createTestApp();

    await request(app)
      .put("/maven/staging/com/example/demo/1.0.0/demo-1.0.0.jar")
      .set("X-NuGet-ApiKey", uploadKey)
      .send(Buffer.from("jar"))
      .expect(404);
  }, TEST_TIMEOUT_MS);

  it("rejects direct release uploads outside a transaction", async () => {
    // check this behavior: the repository read URLs never stage uploads; deployment only happens through a
    // transaction URL.
    const {app}: TestAppOnly = await createTestApp();

    await request(app)
      .put("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom")
      .set("X-NuGet-ApiKey", uploadKey)
      .send(TEST_POM)
      .expect(404);

    expect(await readRelease()).toBeNull();
  }, TEST_TIMEOUT_MS);

  it("rejects unknown transaction ids for release uploads", async () => {
    // check this behavior: rejects unknown transaction ids for release uploads.
    const {app}: TestAppOnly = await createTestApp();

    await request(app)
      .put("/transactions/11111111-1111-4111-8111-111111111111/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom")
      .set("X-NuGet-ApiKey", uploadKey)
      .send(TEST_POM)
      .expect(404)
      .expect((response) => {
        expect(response.body.error).toBe("transaction_not_found");
      });
  }, TEST_TIMEOUT_MS);

  it.each([
    ["<version>1.0.0</version>", "<version>${version}</version>", "still contains ${version}"],
    ["<artifactId>demo</artifactId>", "<artifactId>different</artifactId>", "upload URL identifies com.example:demo:1.0.0"],
    ["<packaging>jar</packaging>", "<packaging>rar</packaging>", "packaging is rar"],
    ["<artifactId>demo</artifactId>", "", "missing artifactId"],
  ])("explains an invalid POM and allows correcting it in the same transaction (%s)", async (original, replacement, reason) => {
    const {app}: TestAppOnly = await createTestApp();
    const transactionId: string = await createReleaseTransaction(app);
    const uploadPath: string = `/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom`;
    const rejected: request.Response = await request(app).put(uploadPath).auth("token", uploadKey)
      .set("Content-Type", "application/xml").send(TEST_POM.replace(original, replacement)).expect(400);
    expect(rejected.body.error).toBe("invalid_pom");
    expect(rejected.body.problems.join(" ")).toContain(reason);
    await request(app).put(uploadPath).auth("token", uploadKey).set("Content-Type", "application/xml").send(TEST_POM).expect(201);
    expect((await readTransaction(transactionId)).status).toBe("open");
  }, TEST_TIMEOUT_MS);

  it("fails commit when required artifacts are missing", async () => {
    // check this behavior: fails commit when required artifacts are missing.
    const {app, tempRoot}: TestAppWithRoot = await createTestApp();
    const transactionId: string = await createReleaseTransaction(app);

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(TEST_POM)
      .expect(201);

    await request(app)
      .post(`/api/maven/transactions/${transactionId}/commit`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send({})
      .expect(400)
      .expect((response) => {
        expect(response.body.error).toBe("missing_artifacts");
        expect(response.body.problems).toEqual(["demo-1.0.0.jar"]);
      });

    const transaction: ReturnType<Transaction["toJSON"]> = await readTransaction(transactionId);
    expect(transaction.status).toBe("open");
  }, TEST_TIMEOUT_MS);

  it("fails commit when a staged artifact's checksum was never uploaded", async () => {
    // check this behavior: fails commit when a staged artifact's checksum was never uploaded.
    const {app, tempRoot}: TestAppWithRoot = await createTestApp();
    const transactionId: string = await createReleaseTransaction(app);

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(TEST_POM)
      .expect(201);

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(Buffer.from("jar-content-nocsum"))
      .expect(201);

    await request(app)
      .post(`/api/maven/transactions/${transactionId}/commit`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send({})
      .expect(400)
      .expect((response) => {
        expect(response.body.error).toBe("missing_checksums");
        expect(response.body.problems).toEqual(
          expect.arrayContaining(["demo-1.0.0.pom.sha1"])
        );
      });

    const transaction: ReturnType<Transaction["toJSON"]> = await readTransaction(transactionId);
    expect(transaction.status).toBe("open");
  }, TEST_TIMEOUT_MS);

  it("rejects a checksum upload that doesn't match its already-staged target", async () => {
    // check this behavior: rejects a checksum upload that doesn't match its already-staged target.
    const {app}: TestAppOnly = await createTestApp();
    const transactionId: string = await createReleaseTransaction(app);

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(Buffer.from("jar-content-real"))
      .expect(201);

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar.sha1`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(hashHex("sha1", "not-the-real-jar-content"))
      .expect(400)
      .expect((response) => {
        expect(response.body.error).toBe("checksum_mismatch");
      });
  }, TEST_TIMEOUT_MS);

  it("rejects a checksum upload whose target file was never staged", async () => {
    // check this behavior: rejects a checksum upload whose target file was never staged.
    const {app}: TestAppOnly = await createTestApp();
    const transactionId: string = await createReleaseTransaction(app);

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar.sha1`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(hashHex("sha1", "whatever"))
      .expect(400)
      .expect((response) => {
        expect(response.body.error).toBe("artifact_not_staged");
      });
  }, TEST_TIMEOUT_MS);

  it("updates traceability on an open transaction via the control endpoint", async () => {
    // check this behavior: updates traceability on an open transaction via the control endpoint.
    const {app, tempRoot}: TestAppWithRoot = await createTestApp();
    const transactionId: string = await createReleaseTransaction(app);

    const response: request.Response = await patchTraceability(
      app,
      transactionId,
      {
        githubCommit: "DEADBEEFCAFEBABE",
        githubRepo: "https://github.com/example/demo/",
      },
    );

    expect(response.body.source).toEqual({
      githubCommit: "deadbeefcafebabe",
      githubRepo: "https://github.com/example/demo",
    });

    const stagedTransaction: ReturnType<Transaction["toJSON"]> = await readTransaction(transactionId);
    expect(stagedTransaction.source.githubCommit).toBe("deadbeefcafebabe");
    expect(stagedTransaction.source.githubRepo).toBe("https://github.com/example/demo");
  }, TEST_TIMEOUT_MS);

  it("supports partial traceability updates and last-write-wins while open", async () => {
    // check this behavior: supports partial traceability updates and last-write-wins while open.
    const {app, tempRoot}: TestAppWithRoot = await createTestApp();
    const transactionId: string = await createReleaseTransaction(app);

    await patchTraceability(app, transactionId, { githubCommit: "aaaaaaaa" }).expect(200);
    await patchTraceability(
      app,
      transactionId,
      {
        githubRepo: "https://github.com/example/demo",
      },
    ).expect(200);
    await patchTraceability(
      app,
      transactionId,
      {
        githubCommit: "bbbbbbbb",
      },
    ).expect(200);

    const stagedTransaction: ReturnType<Transaction["toJSON"]> = await readTransaction(transactionId);
    expect(stagedTransaction.source.githubCommit).toBe("bbbbbbbb");
    expect(stagedTransaction.source.githubRepo).toBe("https://github.com/example/demo");
  }, TEST_TIMEOUT_MS);

  it("rejects invalid traceability payloads", async () => {
    // check this behavior: rejects invalid traceability payloads.
    const {app}: TestAppOnly = await createTestApp();
    const transactionId: string = await createReleaseTransaction(app);

    await patchTraceability(app, transactionId, {}).expect(400).expect((response) => {
      expect(response.body.error).toBe("invalid_request");
    });

    await patchTraceability(
      app,
      transactionId,
      {
        githubCommit: "not-a-sha",
      },
    ).expect(400).expect((response) => {
      expect(response.body.error).toBe("invalid_github_commit");
    });

    await patchTraceability(
      app,
      transactionId,
      {
        githubRepo: "https://gitlab.com/example/demo",
      },
    ).expect(400).expect((response) => {
      expect(response.body.error).toBe("invalid_github_repo");
    });
  }, TEST_TIMEOUT_MS);

  it("rejects traceability updates for missing, closed, expired, and unauthorized transactions", async () => {
    // check this behavior: rejects traceability updates for missing, closed, expired, and unauthorized
    // transactions.
    const {app, tempRoot}: TestAppWithRoot = await createTestApp();
    const transactionId: string = await createReleaseTransaction(app);
    const agent: LoggedInAgent = await testUtils.loginTestUser(
      app,
      {loginName: "traceability-viewer"}
    );

    await agent
      .patch(`/api/maven/transactions/${transactionId}/traceability`)
      .send({ githubCommit: "deadbeef" })
      .expect(403)
      .expect((response) => {
        expect(response.body.error).toBe("transaction_forbidden");
      });

    await patchTraceability(
      app,
      "11111111-1111-4111-8111-111111111111",
      {
        githubCommit: "deadbeef",
      },
    ).expect(404).expect((response) => {
      expect(response.body.error).toBe("transaction_not_found");
    });

    await expireTransaction(transactionId);

    await patchTraceability(
      app,
      transactionId,
      {
        githubCommit: "deadbeef",
      },
    ).expect(410).expect((response) => {
      expect(response.body.error).toBe("transaction_expired");
    });

    // a refused request stores nothing; asking for the status stores the expiry it reports.
    await request(app).get(`/transactions/${transactionId}`).set("X-NuGet-ApiKey", uploadKey).expect(200);
    const expired: ReturnType<Transaction["toJSON"]> = await readTransaction(transactionId);
    expect(expired.status).toBe("expired");

    const committedId: string = await createReleaseTransaction(app);
    await patchTraceability(
      app,
      committedId,
      {
        githubCommit: "deadbeefcafebabe",
        githubRepo: "https://github.com/example/demo",
      },
    ).expect(200);

    await putFileWithChecksums(
      app,
      "com/example/demo/1.0.0/demo-1.0.0.pom",
      committedId,
      TEST_POM
    );

    await putFileWithChecksums(
      app,
      "com/example/demo/1.0.0/demo-1.0.0.jar",
      committedId,
      Buffer.from("jar-content-closed")
    );

    await request(app)
      .post(`/api/maven/transactions/${committedId}/commit`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send({})
      .expect(200);

    await patchTraceability(
      app,
      committedId,
      {
        githubCommit: "feedface",
      },
    ).expect(409).expect((response) => {
      expect(response.body.error).toBe("transaction_not_open");
    });
  }, TEST_TIMEOUT_MS);

  it("persists GitHub traceability headers on the open transaction and the committed release", async () => {
    // check this behavior: persists GitHub traceability headers on the open transaction and the committed release.
    const {app, tempRoot}: TestAppWithRoot = await createTestApp();
    const jarBuffer: Buffer = Buffer.from("jar-content-trace");
    const transactionId: string = await createReleaseTransaction(app);

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom`)
      .set("X-NuGet-ApiKey", uploadKey)
      .set("X-PackRat-Github-Commit", "deadbeefcafebabe")
      .set("X-PackRat-Github-Repo", "https://github.com/example/demo")
      .send(TEST_POM)
      .expect(201);
    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom.sha1`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(hashHex("sha1", TEST_POM))
      .expect(201);
    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom.md5`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(hashHex("md5", TEST_POM))
      .expect(201);

    const stagedTransaction: ReturnType<Transaction["toJSON"]> = await readTransaction(transactionId);
    expect(stagedTransaction.source.githubCommit).toBe("deadbeefcafebabe");
    expect(stagedTransaction.source.githubRepo).toBe("https://github.com/example/demo");

    await putFileWithChecksums(
      app,
      "com/example/demo/1.0.0/demo-1.0.0.jar",
      transactionId,
      jarBuffer
    );

    await request(app)
      .post(`/api/maven/transactions/${transactionId}/commit`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send({})
      .expect(200);

    const release: MavenRelease | null = await readRelease();
    expect(release?.githubCommit).toBe("deadbeefcafebabe");
    expect(release?.githubRepo).toBe("https://github.com/example/demo");
  }, TEST_TIMEOUT_MS);

  it("allows endpoint and upload headers to overwrite each other before commit", async () => {
    // check this behavior: allows endpoint and upload headers to overwrite each other before commit.
    const {app, tempRoot}: TestAppWithRoot = await createTestApp();
    const transactionId: string = await createReleaseTransaction(app);

    await patchTraceability(
      app,
      transactionId,
      {
        githubCommit: "aaaaaaaa",
        githubRepo: "https://github.com/example/first",
      },
    ).expect(200);

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom`)
      .set("X-NuGet-ApiKey", uploadKey)
      .set("X-PackRat-Github-Commit", "bbbbbbbb")
      .set("X-PackRat-Github-Repo", "https://github.com/example/second")
      .send(TEST_POM)
      .expect(201);
    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom.sha1`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(hashHex("sha1", TEST_POM))
      .expect(201);
    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom.md5`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(hashHex("md5", TEST_POM))
      .expect(201);

    await patchTraceability(
      app,
      transactionId,
      {
        githubCommit: "cccccccc",
        githubRepo: "https://github.com/example/final",
      },
    ).expect(200);

    const stagedTransaction: ReturnType<Transaction["toJSON"]> = await readTransaction(transactionId);
    expect(stagedTransaction.source.githubCommit).toBe("cccccccc");
    expect(stagedTransaction.source.githubRepo).toBe("https://github.com/example/final");

    await putFileWithChecksums(
      app,
      "com/example/demo/1.0.0/demo-1.0.0.jar",
      transactionId,
      Buffer.from("jar-content-mixed")
    );

    await request(app)
      .post(`/api/maven/transactions/${transactionId}/commit`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send({})
      .expect(200);

    const release: MavenRelease | null = await readRelease();
    expect(release?.githubCommit).toBe("cccccccc");
    expect(release?.githubRepo).toBe("https://github.com/example/final");
  }, TEST_TIMEOUT_MS);

  it("accepts several Maven packages in one transaction", async () => {
    // check this behavior: one transaction can stage files of more than one package version.
    const {app}: TestAppWithRoot = await createTestApp();
    const transactionId: string = await createReleaseTransaction(app);
    const otherPom: string = TEST_POM.replace(
      "<artifactId>demo</artifactId>",
      "<artifactId>other</artifactId>"
    );

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(TEST_POM)
      .expect(201);

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/other/1.0.0/other-1.0.0.pom`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(otherPom)
      .expect(201);

    const transaction: ReturnType<Transaction["toJSON"]> = await readTransaction(transactionId);
    expect(transaction.status).toBe("open");
    expect(transaction.files.map((file) => file.package.name)).toEqual(["com.example/demo", "com.example/other"]);
  }, TEST_TIMEOUT_MS);

  it("cancels a transaction and rejects later reuse", async () => {
    // check this behavior: cancels a transaction and rejects later reuse.
    const {app, tempRoot}: TestAppWithRoot = await createTestApp();
    const transactionId: string = await createReleaseTransaction(app);

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(TEST_POM)
      .expect(201);

    await request(app)
      .post(`/api/maven/transactions/${transactionId}/cancel`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send({})
      .expect(200)
      .expect((response) => {
        expect(response.body.status).toBe("cancelled");
      });

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(Buffer.from("jar-1"))
      .expect(409)
      .expect((response) => {
        expect(response.body.error).toBe("transaction_not_open");
      });

    await expectPathMissing(path.join(tempRoot, "publishing", transactionId));
  }, TEST_TIMEOUT_MS);

  it("expires open transactions on upload", async () => {
    // check this behavior: expires open transactions on upload.
    const {app, tempRoot}: TestAppWithRoot = await createTestApp();
    const transactionId: string = await createReleaseTransaction(app);
    await expireTransaction(transactionId);

    await request(app)
      .put(`/transactions/${transactionId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom`)
      .set("X-NuGet-ApiKey", uploadKey)
      .send(TEST_POM)
      .expect(410)
      .expect((response) => {
        expect(response.body.error).toBe("transaction_expired");
      });

    // a refused request stores nothing; asking for the status stores the expiry it reports.
    await request(app).get(`/transactions/${transactionId}`).set("X-NuGet-ApiKey", uploadKey).expect(200);
    const expired: ReturnType<Transaction["toJSON"]> = await readTransaction(transactionId);
    expect(expired.status).toBe("expired");
  }, TEST_TIMEOUT_MS);




  it("keeps nuget endpoints working for a signed-in client and closed to anonymous readers", async () => {
    // check this behavior: keeps nuget endpoints working for a signed-in client and closed to anonymous readers.
    const {app}: TestAppOnly = await createTestApp();
    await request(app).get("/nuget/main/v3/index.json").expect(401);
    const response: request.Response = await request(app).get("/nuget/main/v3/index.json").set("X-NuGet-ApiKey", uploadKey).expect(200);
    expect(response.body.resources).toBeInstanceOf(Array);
  }, TEST_TIMEOUT_MS);

  it("requires credentials for maven routes and accepts admin basic auth", async () => {
    // check this behavior: requires credentials for maven routes and accepts admin basic auth.
    const {app}: TestAppOnly = await createTestApp();

    await request(app)
      .put("/transactions/11111111-1111-4111-8111-111111111111/maven/releases/com/example/demo/1.0.0/demo-1.0.0.pom")
      .send(TEST_POM)
      .expect(401);

    const authHeader: string = `Basic ${Buffer.from(`user:${uploadKey}`).toString("base64")}`;
    const transactionResponse: request.Response = await request(app)
      .post("/api/maven/transactions")
      .set("Authorization", authHeader)
      .send({repository: "releases"})
      .expect(201);

    await request(app)
      .put(`/transactions/${transactionResponse.body.id}/maven/releases/com/example/demo/1.1.0/demo-1.1.0.pom`)
      .set("Authorization", authHeader)
      .send(TEST_POM_V2)
      .expect(201);
  }, TEST_TIMEOUT_MS);

});

// ---------------------------------------------------------------------------------------------------------------------
// open a Maven release transaction with the test upload credential.
async function createReleaseTransaction(app: Parameters<typeof request>[0]): Promise<string> {
  const response: request.Response = await request(app)
    .post("/api/maven/transactions")
    .set("X-NuGet-ApiKey", uploadKey)
    .send({repository: "releases"})
    .expect(201);
  const responseId: unknown = response.body.id;
  if (typeof responseId !== "string") {
    throw new Error("transaction_id_missing");
  }
  const result: string = responseId;
  return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// update the test transaction's source fields through its HTTP endpoint.
function patchTraceability(
  app: Parameters<typeof request>[0],
  transactionId: string,
  body: TraceabilityPatch
): request.Test {
  const result: request.Test = request(app)
    .patch(`/api/maven/transactions/${transactionId}/traceability`)
    .set("X-NuGet-ApiKey", uploadKey)
    .send(body);
  return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// check whether the supplied value has the h hex form required here.
function hashHex(algo: "sha1" | "md5", content: string | Buffer): string {
  const result: string = crypto.createHash(algo).update(content).digest("hex");
  return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// checksums are validated against staged bytes, and every staged artifact needs both supported checksum files
// upload a test file and the matching checksum sidecars into its transaction through the transaction's Maven URL.
async function putFileWithChecksums(
  app: Parameters<typeof request>[0],
  relativePath: string,
  transactionId: string,
  content: string | Buffer
): Promise<void> {
  const uploadUrl: string = `/transactions/${transactionId}/maven/releases/${relativePath}`;
  await request(app)
    .put(uploadUrl)
    .set("X-NuGet-ApiKey", uploadKey)
    .send(content)
    .expect(201);

  await request(app)
    .put(`${uploadUrl}.sha1`)
    .set("X-NuGet-ApiKey", uploadKey)
    .send(hashHex("sha1", content))
    .expect(201);

  await request(app)
    .put(`${uploadUrl}.md5`)
    .set("X-NuGet-ApiKey", uploadKey)
    .send(hashHex("md5", content))
    .expect(201);
}

// ---------------------------------------------------------------------------------------------------------------------
// upload the release files used by the test and complete the required publication steps.
async function putRelease(
  app: Parameters<typeof request>[0],
  version: string,
  pom: string,
  jarText: string,
  bomPom?: string
): Promise<void> {
  const transactionId: string = await createReleaseTransaction(app);

  await putFileWithChecksums(
    app,
    `com/example/demo/${version}/demo-${version}.pom`,
    transactionId,
    pom
  );

  await putFileWithChecksums(
    app,
    `com/example/demo/${version}/demo-${version}.jar`,
    transactionId,
    Buffer.from(jarText)
  );

  if (bomPom) {
    await putFileWithChecksums(
      app,
      `com/example/demo/${version}/demo-bom-${version}.pom`,
      transactionId,
      bomPom
    );
  }

  await request(app)
    .post(`/api/maven/transactions/${transactionId}/commit`)
    .set("X-NuGet-ApiKey", uploadKey)
    .send({})
    .expect(200);
}

// ---------------------------------------------------------------------------------------------------------------------
// load the saved test transaction record to inspect its state after an HTTP operation.
async function readTransaction(transactionId: string): Promise<ReturnType<Transaction["toJSON"]>> {
  const transactionStore: TransactionStore = new TransactionStore(
    new BlobStore(path.join(process.env.PACKRAT_DATA_ROOT!, "blobs")),
  );
  const result: ReturnType<Transaction["toJSON"]> = (await transactionStore.load(testUtils.testDatabase.entityManager().fork(), transactionId)).toJSON();
  return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// move a transaction's deadline into the past, as if its 24 hours had run out.
async function expireTransaction(transactionId: string): Promise<void> {
  await testUtils.testDatabase.entityManager().fork().nativeUpdate(TransactionEntity, {id: transactionId}, {expiresAt: new Date(Date.now() - 1000)});
}

// ---------------------------------------------------------------------------------------------------------------------
// read the published test release com.example:demo:1.0.0 from the catalog, or null when it is not published.
async function readRelease(): Promise<MavenRelease | null> {
  const catalogReader: CatalogReader = new CatalogReader(
    new BlobStore(path.join(process.env.PACKRAT_DATA_ROOT!, "blobs")),
  );
  const mavenReleaseRepository: MavenReleaseRepository = new MavenReleaseRepository(catalogReader, new Mount("maven", "releases"));
  const result: MavenRelease | null = await mavenReleaseRepository.release(testUtils.testDatabase.entityManager().fork(), new MavenCoordinates("com.example", "demo", "1.0.0"));
  return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// assert that a filesystem path was not created or has been removed.
async function expectPathMissing(filePath: string): Promise<void> {
  await expect(fs.stat(filePath)).rejects.toMatchObject({ code: "ENOENT" });
}

// ---------------------------------------------------------------------------------------------------------------------
// walk the test directory and collect file paths for storage-layout assertions.
async function findFiles(root: string, extension: string): Promise<string[]> {
  const result: string[] = [];
  const entries: Dirent[] = await fs.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath: string = path.join(root, entry.name);
    if (entry.isDirectory()) {
      result.push(...(await findFiles(fullPath, extension)));
    } else if (entry.isFile() && fullPath.endsWith(extension)) {
      result.push(fullPath);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// require a usable buffer body value and stop with an error when it is not accepted.
function requireBufferBody(response: request.Response): Buffer {
  const result: unknown = response.body;
  if (!Buffer.isBuffer(result)) throw new Error("buffer_body_expected");
  return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// collect response bytes without converting them to text, so download tests compare exact contents.
function binaryParser(
  response: request.Response,
  callback: (error: Error | null, body: unknown) => void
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
