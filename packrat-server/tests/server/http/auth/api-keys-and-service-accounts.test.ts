// checks the unified API key, service-account, RBAC publish-role, and read-only ceiling workflows across
// /account/keys, /account/keys/new, /admin/users, /admin/roles, and /admin/auth.

import * as crypto from "node:crypto";
import type {EntityManager} from "@mikro-orm/sql";
import request from "supertest";
import {afterAll, describe, expect, it} from "vitest";
import {UserRecord} from "@quantgebra/auth/UserRecord.js";
import * as testUtils from "@/tests/support/test-utils";
import {TestServer} from "@/tests/support/test-server";

// maximum time allowed for a test that opens a server or uses the database.
const TEST_TIMEOUT_MS: number = 20000;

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
// extract the key ID associated with a named row in /account/keys so tests can revoke a specific key.
function readRevokePathForName(html: string, keyName: string): string {
    const escapedName: string = keyName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern: RegExp = new RegExp(
        `<strong>${escapedName}</strong>[\\s\\S]*?action="(/account/keys/[0-9a-f-]+/revoke)"`,
    );
    const match: RegExpExecArray | null = pattern.exec(html);
    if (match === null) {
        throw new Error(`expected revoke form for key "${keyName}"`);
    }
    const result: string = match[1];
    return result;
}

afterAll(async (): Promise<void> => {
    await testUtils.testDatabase.close();
});

describe("unified api keys, service accounts, and rbac publish scopes", () => {
    it("supports multiple personal keys, per-key revocation, read-only ceiling, and skills download", async () => {
        const {app}: TestServer = await TestServer.create(testUtils.testDatabase);
        const adminAgent: ReturnType<typeof request.agent> = await testUtils.loginTestUser(
            app,
            {
                loginName: "key-admin",
                isAdmin: true,
            },
        );
        const adminCsrf: string = (await adminAgent.get("/api/me").expect(200)).body.user.csrfToken;

        const newForm: request.Response = await adminAgent.get("/account/keys/new").expect(200);
        expect(newForm.text).toContain("New API key");
        expect(newForm.text).toContain("Permission ceiling");

        const fullCreated: request.Response = await adminAgent
            .post("/account/keys")
            .type("form")
            .send({
                _csrf: adminCsrf,
                name: "admin-full-key",
                expiresInDays: "30",
                ceiling: "full",
            })
            .expect(200);
        const fullKey: string = readMintedKey(fullCreated.text);

        const readOnlyCreated: request.Response = await adminAgent
            .post("/account/keys")
            .type("form")
            .send({
                _csrf: adminCsrf,
                name: "admin-readonly-key",
                expiresInDays: "30",
                ceiling: "readonly",
            })
            .expect(200);
        const readOnlyKey: string = readMintedKey(readOnlyCreated.text);

        // the administrator's full key inherits publish permissions, while the read-only key is capped to reads
        const fullTx: request.Response = await request(app)
            .post("/transactions")
            .set("Authorization", `Bearer ${fullKey}`)
            .expect(201);
        await request(app)
            .put(`/transactions/${fullTx.body.id}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar`)
            .set("Authorization", `Bearer ${fullKey}`)
            .send(Buffer.from("jar-bytes"))
            .expect(201);

        const readOnlyTx: request.Response = await request(app)
            .post("/transactions")
            .set("Authorization", `Bearer ${readOnlyKey}`)
            .expect(201);
        await request(app)
            .put(`/transactions/${readOnlyTx.body.id}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar`)
            .set("Authorization", `Bearer ${readOnlyKey}`)
            .send(Buffer.from("jar-bytes"))
            .expect(403);

        // the read-only key still reads catalog APIs and downloads the skills archive
        await request(app)
            .get("/api/skills")
            .set("Authorization", `Bearer ${readOnlyKey}`)
            .expect(200);

        const skillsDownload: request.Response = await adminAgent
            .get("/account/keys/skills.tar.gz")
            .expect(200);
        expect(skillsDownload.headers["content-type"]).toContain("application/gzip");

        // revoking one key leaves the user's other active key working
        const revokeFullPath: string = readRevokePathForName(readOnlyCreated.text, "admin-full-key");
        await adminAgent
            .post(revokeFullPath)
            .type("form")
            .send({_csrf: adminCsrf})
            .expect(200);

        await request(app)
            .get("/api/skills")
            .set("Authorization", `Bearer ${fullKey}`)
            .expect(401);

        await request(app)
            .get("/api/skills")
            .set("Authorization", `Bearer ${readOnlyKey}`)
            .expect(200);
    }, TEST_TIMEOUT_MS);

    it("manages service accounts, repository publish roles, custom subpath rules, and account disablement", async () => {
        const testServer: TestServer = await TestServer.create(testUtils.testDatabase);
        const app: TestServer["app"] = testServer.app;
        const adminAgent: ReturnType<typeof request.agent> = await testUtils.loginTestUser(
            app,
            {
                loginName: "ops-admin",
                isAdmin: true,
            },
        );
        const adminCsrf: string = (await adminAgent.get("/api/me").expect(200)).body.user.csrfToken;

        const memberAgent: ReturnType<typeof request.agent> = await testUtils.loginTestUser(
            app,
            {loginName: "regular-dev"},
        );
        const memberCsrf: string = (await memberAgent.get("/api/me").expect(200)).body.user.csrfToken;

        // non-administrators cannot access /admin/users, /admin/roles, or /admin/auth
        await memberAgent.get("/admin/users").expect(403);
        await memberAgent.get("/admin/roles").expect(403);
        await memberAgent.get("/admin/auth").expect(403);

        // administrators see auto-generated publish roles on /admin/roles and OIDC settings on /admin/auth
        const rolesPage: request.Response = await adminAgent.get("/admin/roles").expect(200);
        expect(rolesPage.text).toContain("publish:all");
        expect(rolesPage.text).toContain("publish:maven:releases");

        const authPage: request.Response = await adminAgent.get("/admin/auth").expect(200);
        expect(authPage.text).toContain("Authentication");

        // create a service account granted only publish:maven:releases
        const serviceAccountForm: request.Response = await adminAgent
            .get("/admin/users/service-accounts/new")
            .expect(200);
        expect(serviceAccountForm.text).toContain("New service account");
        expect(serviceAccountForm.text).toContain("publish:maven:releases");

        const afterCreateSa: request.Response = await adminAgent
            .post("/admin/users/service-accounts")
            .type("form")
            .send({
                _csrf: adminCsrf,
                username: "github-maven-ci",
                displayName: "GitHub Maven CI",
                roleNames: ["publish:maven:releases"],
            })
            .expect(200);
        expect(afterCreateSa.text).toContain("github-maven-ci");

        const serviceAccount: UserRecord | null = await testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => entityManager.findOne(
                UserRecord,
                {
                    issuer: UserRecord.SERVICE_ISSUER,
                    username: "github-maven-ci",
                },
            ),
        );
        if (serviceAccount === null) {
            throw new Error("expected github-maven-ci service account in database");
        }

        // a non-admin cannot mint a key on behalf of the service account
        await memberAgent
            .post("/account/keys")
            .type("form")
            .send({
                _csrf: memberCsrf,
                name: "unauthorized-sa-key",
                userId: serviceAccount.id,
            })
            .expect(400);

        // the admin inspects the service account detail workbench and issues an API key for it
        const detailPage: request.Response = await adminAgent
            .get(`/admin/users/${serviceAccount.id}/roles`)
            .expect(200);
        expect(detailPage.text).toContain("GitHub Maven CI");
        expect(detailPage.text).toContain("publish:maven:releases");

        const saKeyCreated: request.Response = await adminAgent
            .post("/account/keys")
            .type("form")
            .send({
                _csrf: adminCsrf,
                name: "gh-actions-workflow",
                expiresInDays: "90",
                userId: serviceAccount.id,
                ceiling: "full",
            })
            .expect(200);
        const saToken: string = readMintedKey(saKeyCreated.text);

        // the service-account key can stage files in /maven/releases, but is refused on /artifacts/main
        const openedTx: request.Response = await request(app)
            .post("/transactions")
            .set("Authorization", `Bearer ${saToken}`)
            .expect(201);
        const txId: string = String(openedTx.body.id);

        await request(app)
            .put(`/transactions/${txId}/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar`)
            .set("Authorization", `Bearer ${saToken}`)
            .send(Buffer.from("jar-bytes"))
            .expect(201);

        const artifactBytes: Buffer = Buffer.from("zip-bytes");
        const buildInfoJson: string = JSON.stringify({
            schema: "packrat.v1.buildinfo",
            builder: "github-actions",
            repo: "https://github.com/example/demo",
            commit: "0123456789abcdef0123456789abcdef01234567",
            tools: {node: "24"},
            builtAt: new Date().toISOString(),
            outputs: [
                {
                    name: "bundle.zip",
                    digest: `sha256:${crypto.createHash("sha256").update(artifactBytes).digest("hex")}`,
                    size: artifactBytes.length,
                    mediaType: "application/zip",
                },
            ],
        });

        await request(app)
            .post(`/transactions/${txId}/artifacts/main/demo-bundle/1.0.0`)
            .set("Authorization", `Bearer ${saToken}`)
            .attach("artifacts", Buffer.from(buildInfoJson), "buildinfo.json")
            .attach("artifacts", artifactBytes, "bundle.zip")
            .expect(403);

        // create a custom role with a sub-path publish rule and assign it to the service account
        await adminAgent
            .post("/admin/roles")
            .type("form")
            .send({
                _csrf: adminCsrf,
                name: "artifacts-publisher",
                description: "Publishes demo-bundle under /artifacts/main/demo-bundle",
            })
            .expect(200);

        await adminAgent
            .post("/admin/roles/rules")
            .type("form")
            .send({
                _csrf: adminCsrf,
                roleName: "artifacts-publisher",
                permission: "publish",
                repositoryPath: "/artifacts/main",
                pathPrefix: "demo-bundle",
            })
            .expect(200);

        await adminAgent
            .post(`/admin/users/${serviceAccount.id}/roles`)
            .type("form")
            .send({
                _csrf: adminCsrf,
                roleNames: ["publish:maven:releases", "artifacts-publisher"],
            })
            .expect(200);

        // the existing service-account key immediately reflects the updated sub-path publish rule
        await request(app)
            .post(`/transactions/${txId}/artifacts/main/demo-bundle/1.0.0`)
            .set("Authorization", `Bearer ${saToken}`)
            .attach("artifacts", Buffer.from(buildInfoJson), "buildinfo.json")
            .attach("artifacts", artifactBytes, "bundle.zip")
            .expect(200);

        // staging under a different sub-path (/artifacts/main/other-bundle) is still refused with 403
        await request(app)
            .post(`/transactions/${txId}/artifacts/main/other-bundle/1.0.0`)
            .set("Authorization", `Bearer ${saToken}`)
            .attach("artifacts", Buffer.from(buildInfoJson), "buildinfo.json")
            .attach("artifacts", artifactBytes, "bundle.zip")
            .expect(403);

        // disabling the service account immediately blocks all keys owned by it
        await adminAgent
            .post(`/admin/users/${serviceAccount.id}/disable`)
            .type("form")
            .send({_csrf: adminCsrf})
            .expect(200);

        await request(app)
            .get("/api/skills")
            .set("Authorization", `Bearer ${saToken}`)
            .expect(401);
    }, TEST_TIMEOUT_MS);
});
