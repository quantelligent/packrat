// this provides shared environment and sign-in helpers for server tests. Tests use the same setup rules so their
// requests and credentials match the test server configuration.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import request from "supertest";
import {TestDatabase} from "@/tests/support/test-database";

// =====================================================================================================================
// these are the named inputs for the login test user operation.
export type LoginTestUserOptions = {
    // stable user ID assigned by the sign-in provider.
    subject?: string;
    // login name of the test user.
    loginName?: string;
    // display name of the test user.
    name?: string;
    // whether this user or actor has administrator access.
    isAdmin?: boolean;
};

// shared database helper that prepares the schema and clears test rows.
export const testDatabase: TestDatabase = new TestDatabase();

// ---------------------------------------------------------------------------------------------------------------------
// set the process values used by tests before constructing the application.
export function applyTestEnv(): void {
    // a test that names no data folder gets an empty one, never the package data of a local development server.
    process.env.PACKRAT_DATA_ROOT = process.env.PACKRAT_DATA_ROOT || fs.mkdtempSync(path.join(os.tmpdir(), "packrat-test-data-"));
}

// ---------------------------------------------------------------------------------------------------------------------
// use the test-only login endpoint to create a browser session for the requested test identity.
export async function loginTestUser(
    app: Parameters<typeof request>[0],
    options?: LoginTestUserOptions
): Promise<ReturnType<typeof request.agent>> {
    const result: ReturnType<typeof request.agent> = request.agent(app);
    await result
        .post("/__test/login")
        .send(options || {})
        .expect(200);
    return result;
}
