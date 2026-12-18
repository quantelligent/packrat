// this file checks who a request is from: the login that a browser's cookie stands for, which the auth package made,
// and the keys of package clients. It also checks the test-only sign-in and the policy for administration.

import * as path from "node:path";
import {afterAll, beforeEach, describe, expect, it} from "vitest";
import {Actor} from "@/core/auth/actor";
import {ApiKeyService} from "@/core/auth/api-key-service";
import {AuthenticationService, ActorAndLoginSession} from "@/core/auth/authentication-service";
import type {TestUserInput} from "@/core/auth/authentication-service";
import {AuthorizationPolicy} from "@/core/auth/authorization-policy";
import {Permissions} from "@/core/auth/permissions";
import * as testUtils from "@/tests/support/test-utils";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";
import {AuthService} from "@quantgebra/barnowl-auth/AuthService.js";
import type {LoginSessionRecord} from "@quantgebra/barnowl-auth/LoginSessionRecord.js";
import {UserRecord} from "@quantgebra/barnowl-auth/UserRecord.js";
import type {EntityManager} from "@mikro-orm/sql";

// ---------------------------------------------------------------------------------------------------------------------
// the authentication service on the shared test database, with the test-only sign-in allowed or not.
function service(isTestLoginEnabled: boolean): AuthenticationService {
    const result: AuthenticationService = new AuthenticationService(
        new AuthService(480),
        new ApiKeyService(),
        new Permissions(),
        isTestLoginEnabled,
    );
    return result;
}

beforeEach(async () => {
    testUtils.applyTestEnv();
    await testUtils.testDatabase.reset();
});

afterAll(async () => {
    await testUtils.testDatabase.close();
});

describe("AuthenticationService", () => {
    it("knows nobody without a cookie, and reports a cookie that is no login so it can be cleared", async () => {
        const authenticationService: AuthenticationService = service(false);
        const nobody: ActorAndLoginSession = await testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => authenticationService.authenticate(entityManager, null, null),
        );
        const stale: ActorAndLoginSession = await testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => authenticationService.authenticate(entityManager, null, "not-a-login"),
        );
        expect(nobody.actor).toBeNull();
        expect(nobody.isSessionInvalid).toBe(false);
        expect(stale.actor).toBeNull();
        expect(stale.isSessionInvalid).toBe(true);
    });

    it("turns a login into an actor, an administrator only in the group of administrators", async () => {
        const authenticationService: AuthenticationService = service(true);
        const admin: LoginSessionRecord = await testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => authenticationService.establishTestLogin(entityManager, {
                subject: "s-admin",
                username: "root",
                displayName: "Root",
                isAdmin: true,
            }),
        );
        const viewer: LoginSessionRecord = await testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => authenticationService.establishTestLogin(entityManager, {
                subject: "s-viewer",
                username: "look",
                displayName: "Looker",
                isAdmin: false,
            }),
        );
        const asAdmin: ActorAndLoginSession = await testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => authenticationService.resolveLogin(entityManager, admin.token),
        );
        const asViewer: ActorAndLoginSession = await testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => authenticationService.resolveLogin(entityManager, viewer.token),
        );
        expect(asAdmin.actor?.kind).toBe("session_user");
        expect(asAdmin.actor?.loginName).toBe("root");
        expect(asAdmin.actor?.isAdmin).toBe(true);
        expect(asAdmin.actor?.roleNames).toEqual(["administrators"]);
        expect(asAdmin.loginSession?.csrfToken.length).toBeGreaterThan(20);
        expect(asViewer.actor?.isAdmin).toBe(false);

        // a login ends when it is logged out, and is then reported like any other stale cookie
        await testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => authenticationService.logout(entityManager, viewer.token),
        );
        expect((await testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => authenticationService.resolveLogin(entityManager, viewer.token),
        )).isSessionInvalid).toBe(true);
    });

    it("ends the logins of an account that is disabled", async () => {
        const authenticationService: AuthenticationService = service(true);
        const loginSession: LoginSessionRecord = await testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => authenticationService.establishTestLogin(entityManager, {
                subject: "s-gone",
                username: "gone",
                displayName: "Gone",
                isAdmin: false,
            }),
        );
        await testUtils.testDatabase.entityManager().transactional(async (entityManager: EntityManager): Promise<void> => {
            const user: UserRecord | null = await UserRecord.findById(entityManager, loginSession.userId);
            expect(user).not.toBeNull();
            if (user !== null) {
                user.isDisabled = true;
            }
        });
        expect((await testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => authenticationService.resolveLogin(entityManager, loginSession.token),
        )).actor).toBeNull();
    });

    it("prefers a key that the request carries to its cookie", async () => {
        const authenticationService: AuthenticationService = service(true);
        const loginSession: LoginSessionRecord = await testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => authenticationService.establishTestLogin(entityManager, {
                subject: "s-both",
                username: "both",
                displayName: "Both",
                isAdmin: true,
            }),
        );
        const key: string = await uploadKeyFixture.createUploadKey(testUtils.testDatabase);
        const result: ActorAndLoginSession = await testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => authenticationService.authenticate(entityManager, key, loginSession.token),
        );
        expect(result.actor?.kind).toBe("api_key_user");
        expect(result.actor?.isServiceAccount).toBe(true);
        expect(result.loginSession).toBeNull();
    });

    it("keeps a disabled test-login operation inaccessible outside HTTP too", async () => {
        const disabledAuthenticationService: AuthenticationService = service(false);
        const input: TestUserInput = {
            subject: "test",
            username: "test",
            displayName: "Test",
            isAdmin: true,
        };
        await expect(testUtils.testDatabase.entityManager().transactional(
            (entityManager: EntityManager) => disabledAuthenticationService.establishTestLogin(entityManager, input),
        )).rejects.toThrow("test_login_disabled");
    });
});

describe("AuthorizationPolicy and upload key repositories", () => {
    it("lets an upload key publish only to its repositories and keeps administration for administrators", () => {
        // check this behavior: publishing follows the key's repositories; administration needs an administrator.
        const authorizationPolicy: AuthorizationPolicy = new AuthorizationPolicy();
        const administrator: UserRecord = new UserRecord({
            id: "user-one",
            issuer: "local",
            subject: "user-one",
            username: "alice",
            displayName: "Alice",
            email: null,
            isDisabled: false,
            createdAt: new Date(),
        });
        const user: Actor = Actor.fromSessionUser(administrator, ["administrators"]);
        const machine: Actor = uploadKeyFixture.uploadKeyActor();
        const releasesOnly: Actor = uploadKeyFixture.uploadKeyActor(["/maven/releases"]);
        expect(user.canWrite("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar")).toBe(false);
        expect(machine.canWrite("/pypi/main/demo-1.0.0.tar.gz")).toBe(true);
        expect(releasesOnly.canWrite("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar")).toBe(true);
        expect(releasesOnly.canWrite("/maven/releases")).toBe(true);
        expect(releasesOnly.canWrite("/maven/releases-other/demo.jar")).toBe(false);
        expect(releasesOnly.canWrite("/pypi/main/demo-1.0.0.tar.gz")).toBe(false);
        expect(releasesOnly.canWriteWithin("/maven")).toBe(true);
        expect(releasesOnly.canWriteWithin("/pypi/main")).toBe(false);
        expect(authorizationPolicy.canViewAdministration(machine)).toBe(false);
        expect(authorizationPolicy.canViewAdministration(user)).toBe(true);
    });
});
