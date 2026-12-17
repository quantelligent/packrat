// this file checks auth reset behavior. These tests help catch changes that would break callers or stored data.
// the cases include: clears site data and redirects back into Authentik auth.

import request from "supertest";
import {afterAll, afterEach, describe, expect, it, onTestFinished, vi} from "vitest";
import { Express } from "express";
import * as testUtils from "@/tests/support/test-utils";
import {ServerEnvironment} from "@/server-environment";

// ---------------------------------------------------------------------------------------------------------------------
// create the configured server and storage used by this test's HTTP requests.
async function createTestApp(): Promise<Express> {
    process.env.NODE_ENV = "test";
    testUtils.applyTestEnv();
    await testUtils.testDatabase.reset();

    vi.resetModules();
    const serverModule: typeof import("@/main") = await import("@/main.js");
    const applicationServer: InstanceType<typeof serverModule.Main> = new serverModule.Main(
        ServerEnvironment.serverConfig(process.env),
        {database: testUtils.testDatabase},
    );
    onTestFinished(async (): Promise<void> => {
        await applicationServer.close();
    });
    const result: Express = applicationServer.httpServer.application;
    return result;
}

afterEach(async () => {
    await testUtils.testDatabase.reset();
});

afterAll(async (): Promise<void> => {
    await testUtils.testDatabase.close();
});

describe("auth reset site data route", () => {
    it("clears site data and redirects back into Authentik auth", async () => {
        // check this behavior: clears site data and redirects back into Authentik auth.
        const app: Express = await createTestApp();

        const response: request.Response = await request(app)
            .get("/auth/reset-site-data")
            .expect(302);

        expect(response.headers["clear-site-data"]).toBe("\"cookies\", \"storage\"");
        expect(response.headers["cache-control"]).toContain("no-store");
        expect(response.headers.location).toBe("/auth/login");
    });
});
