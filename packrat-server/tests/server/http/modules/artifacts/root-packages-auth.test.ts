// this file checks root packages auth behavior. These tests help catch changes that would break callers or stored
// data. The cases include: redirects unauthenticated root browser requests to login; blocks anonymous package api requests.

import request from "supertest";
import {afterAll, describe, expect, it} from "vitest";
import * as testUtils from "@/tests/support/test-utils";
import {TestServer} from "@/tests/support/test-server";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";
import {GenericPackage} from "@/tests/support/artifacts/generic-package";

// maximum time allowed for a test that opens a server or uses the database.
const TEST_TIMEOUT_MS: number = 15000;


// ---------------------------------------------------------------------------------------------------------------------
// create the configured server and storage used by this test's HTTP requests.
async function createTestApp(): Promise<TestServer> {
    const result: TestServer = await TestServer.create(testUtils.testDatabase);
    await new GenericPackage(
        "sample-app",
        "1.0.0",
        new Map([["sample-app-1.0.0.txt", "artifact-data"]]),
        {
            repo: "https://github.com/example/sample-app",
            commitSha: "abcdef1234567890",
        },
    ).publish(result.packRatServer);
    return result;
}

afterAll(async (): Promise<void> => {
  await testUtils.testDatabase.close();
});

describe("root package ui auth", () => {
  it("redirects unauthenticated root browser requests to login without leaking packages", async () => {
    // check this behavior: redirects unauthenticated root browser requests to login without leaking packages.
    const { app }: TestServer = await createTestApp();

    const landing: request.Response = await request(app)
      .get("/")
      .expect(303)
      .expect("Location", "/auth/login?next=%2F");
    expect(landing.text).not.toContain("sample-app");
  }, TEST_TIMEOUT_MS);

  it("blocks anonymous package api requests", async () => {
    // check this behavior: blocks anonymous package api requests.
    const { app }: TestServer = await createTestApp();

    await request(app)
      .get("/artifacts/main/packages")
      .set("Accept", "application/json")
      .expect(401);

    await request(app)
      .get("/artifacts/main/packages/sample-app/versions")
      .set("Accept", "application/json")
      .expect(401);

    await request(app)
      .get("/artifacts/main/packages/sample-app/versions/1.0.0/artifacts")
      .set("Accept", "application/json")
      .expect(401);
  }, TEST_TIMEOUT_MS);

  it("redirects anonymous direct artifact access to Authentik login", async () => {
    // check this behavior: redirects anonymous direct artifact access to Authentik login.
    const { app }: TestServer = await createTestApp();

    await request(app)
      .get("/artifacts/main/packages/sample-app/versions/1.0.0/buildinfo")
      .expect(302)
      .expect("Location", /\/auth\/login\?returnTo=%2Fartifacts%2Fmain%2Fpackages%2Fsample-app%2Fversions%2F1\.0\.0%2Fbuildinfo/);
  }, TEST_TIMEOUT_MS);

  it("allows authenticated users to browse package data and artifacts", async () => {
    // check this behavior: allows authenticated users to browse package data and artifacts.
    const { app }: TestServer = await createTestApp();
    const agent: ReturnType<typeof request.agent> = await testUtils.loginTestUser(
      app,
      { loginName: "package-user" }
    );

    const packageResponse: request.Response = await agent
      .get("/artifacts/main/packages")
      .set("Accept", "application/json")
      .expect(200);
    expect(packageResponse.body.packageNames).toEqual(["sample-app"]);

    const versionResponse: request.Response = await agent
      .get("/artifacts/main/packages/sample-app/versions")
      .set("Accept", "application/json")
      .expect(200);
    expect(versionResponse.body.versions).toEqual(["1.0.0"]);

    const artifactResponse: request.Response = await agent
      .get("/artifacts/main/packages/sample-app/versions/1.0.0/artifacts")
      .set("Accept", "application/json")
      .expect(200);
    expect(artifactResponse.body.artifactFileNames).toEqual(["sample-app-1.0.0.txt"]);

    const buildInfo: request.Response = await agent.get("/artifacts/main/packages/sample-app/versions/1.0.0/buildinfo").expect(200);
    expect(buildInfo.body.repo).toBe("https://github.com/example/sample-app");
  }, TEST_TIMEOUT_MS);

  it("allows api key basic auth to browse package data and artifacts", async () => {
    // check this behavior: allows api key basic auth to browse package data and artifacts.
    const { app }: TestServer = await createTestApp();
    const apiKey: string = await uploadKeyFixture.createPersonalApiKey(testUtils.testDatabase);
    const basicAuth: string = `Basic ${Buffer.from(`ci:${apiKey}`).toString("base64")}`;

    const packageResponse: request.Response = await request(app)
      .get("/artifacts/main/packages")
      .set("Authorization", basicAuth)
      .set("Accept", "application/json")
      .expect(200);
    expect(packageResponse.body.packageNames).toEqual(["sample-app"]);

    const versionResponse: request.Response = await request(app)
      .get("/artifacts/main/packages/sample-app/versions")
      .set("Authorization", basicAuth)
      .set("Accept", "application/json")
      .expect(200);
    expect(versionResponse.body.versions).toEqual(["1.0.0"]);

    const artifactResponse: request.Response = await request(app)
      .get("/artifacts/main/packages/sample-app/versions/1.0.0/artifacts")
      .set("Authorization", basicAuth)
      .set("Accept", "application/json")
      .expect(200);
    expect(artifactResponse.body.artifactFileNames).toEqual(["sample-app-1.0.0.txt"]);

    const buildInfo: request.Response = await request(app)
      .get("/artifacts/main/packages/sample-app/versions/1.0.0/buildinfo")
      .set("Authorization", basicAuth)
      .expect(200);
    expect(buildInfo.body.repo).toBe("https://github.com/example/sample-app");
  }, TEST_TIMEOUT_MS);

});
