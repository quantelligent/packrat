// the Maven repositories page lists the configured repositories, offers administrators a create form, and a
// created repository joins the live registry and sidebar without a restart.

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import request from "supertest";
import {afterAll, afterEach, beforeEach, describe, expect, it} from "vitest";
import {Main} from "@/main";
import {ServerConfig} from "@/server/server-config";
import * as testUtils from "@/tests/support/test-utils";
import type {TestQueryResult} from "@/tests/support/test-database";
import {ServerEnvironment} from "@/server-environment";

let root: string;
let main: Main;

beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "packrat-repositories-page-"));
    process.env.NODE_ENV = "test";
    testUtils.applyTestEnv();
    await testUtils.testDatabase.reset();
    const base: ServerConfig = ServerEnvironment.serverConfig(process.env);
    main = new Main(new ServerConfig({
        core: {
            ...base.core,
            dataRoot: root,
            isTestLoginEnabled: true,
            isInsecureHttpAllowed: true,
        },
        modules: {
            maven: {},
            nuget: {},
            pypi: {},
            artifacts: {},
        },
    }), {database: testUtils.testDatabase});
    await main.packRatServer.open();
});
afterEach(async () => {await main.close(); await fs.rm(root, {recursive: true, force: true});});
afterAll(async () => {await testUtils.testDatabase.close();});

describe("Maven repositories page", () => {
    it("lists the configured repositories with their browse links", async () => {
        const browser: Awaited<ReturnType<typeof testUtils.loginTestUser>> = await testUtils.loginTestUser(main.httpServer.application);
        const page: request.Response = await browser.get("/maven-ui/repositories").expect(200);
        expect(page.text).toContain("Maven repositories");
        expect(page.text).toContain(">releases");
        expect(page.text).toContain('href="/maven-ui?repository=releases"');
        // the flat sidebar links the module directly to its primary repository and marks it current.
        expect(page.text).toContain('href="/maven-ui?repository=releases" aria-current="page"');
        // a plain user does not get the create form.
        expect(page.text).not.toContain("Add repository");
    });

    it("shows the create form to administrators and creates repositories through it", async () => {
        const admin: Awaited<ReturnType<typeof testUtils.loginTestUser>> = await testUtils.loginTestUser(main.httpServer.application, {loginName: "admin-user", isAdmin: true});
        const page: request.Response = await admin.get("/maven-ui/repositories").expect(200);
        expect(page.text).toContain("Add repository");
        expect(page.text).toContain('action="/maven-ui/repositories"');
        expect(page.text).not.toContain('name="kind"');
        expect(page.text).not.toContain('name="pipeline"');
        const csrfToken: string = /name="_csrf" value="([^"]+)"/.exec(page.text)?.[1] ?? "";
        expect(csrfToken).not.toBe("");

        const created: request.Response = await admin
            .post("/maven-ui/repositories")
            .type("form")
            .send({_csrf: csrfToken, name: "staging"})
            .expect(303);
        expect(created.headers.location).toBe("/maven-ui/repositories");

        // the repository is saved, and the live registry serves it.
        const saved: TestQueryResult<{name: string}> = await testUtils.testDatabase.query<{name: string}>("SELECT name FROM repositories WHERE module_name = 'maven' ORDER BY name");
        expect(saved.rows.map((row) => row.name)).toEqual(["releases", "staging"]);
        expect(main.packRatServer.maven!.mavenRepositoryRegistry.hasRepository("staging")).toBe(true);
        await admin.get("/maven-ui?repository=staging").expect(200);

        // live navigation: the new repository joins the sidebar without a restart.
        const after: request.Response = await admin.get("/maven-ui/repositories").expect(200);
        expect(after.text).toContain(">staging");
        expect(after.text).toContain('href="/maven-ui?repository=staging"');
        const index: request.Response = await admin.get("/maven-ui").expect(200);
        expect(index.text).toContain('href="/maven-ui?repository=staging"');
    });

    it("rejects non-administrators and explains failed creations through the error banner", async () => {
        const browser: Awaited<ReturnType<typeof testUtils.loginTestUser>> = await testUtils.loginTestUser(main.httpServer.application);
        await browser
            .post("/maven-ui/repositories")
            .type("form")
            .send({name: "staging"})
            .expect(403);

        const admin: Awaited<ReturnType<typeof testUtils.loginTestUser>> = await testUtils.loginTestUser(main.httpServer.application, {loginName: "admin-user", isAdmin: true});
        const page: request.Response = await admin.get("/maven-ui/repositories").expect(200);
        const csrfToken: string = /name="_csrf" value="([^"]+)"/.exec(page.text)?.[1] ?? "";
        const duplicate: request.Response = await admin
            .post("/maven-ui/repositories")
            .type("form")
            .send({_csrf: csrfToken, name: "releases"})
            .expect(303);
        expect(duplicate.headers.location).toContain("/maven-ui/repositories?error=duplicate_maven_repository");
        const banner: request.Response = await admin.get(duplicate.headers.location).expect(200);
        expect(banner.text).toContain("A repository with this name already exists.");

        const badName: request.Response = await admin
            .post("/maven-ui/repositories")
            .type("form")
            .send({_csrf: csrfToken, name: "Bad Name"})
            .expect(303);
        expect(badName.headers.location).toContain("error=invalid_maven_repository_name");
        expect(main.packRatServer.maven!.mavenRepositoryRegistry.names()).toEqual(["releases"]);
    });
});
