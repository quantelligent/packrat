// this answers who is making a request. Browser sessions come from the shared auth package, roles and publish scopes
// come from RBAC and Permissions, and package, CLI, and MCP clients authenticate with personal or service-account API
// keys.

import * as crypto from "node:crypto";
import type {EntityManager} from "@mikro-orm/sql";
import type {Actor} from "@/core/auth/actor";
import type {ApiKeyAndOwner, ApiKeyService} from "@/core/auth/api-key-service";
import {Permissions} from "@/core/auth/permissions";
import {AuthService} from "@quantgebra/barnowl-auth/AuthService.js";
import type {LoginSessionRecord} from "@quantgebra/barnowl-auth/LoginSessionRecord.js";
import {UserRecord} from "@quantgebra/barnowl-auth/UserRecord.js";
import {RoleRecord} from "@quantgebra/barnowl-rbac/RoleRecord.js";
import {UserRoleRecord} from "@quantgebra/barnowl-rbac/UserRoleRecord.js";

// =====================================================================================================================
// who sent a request, the browser login when there is one, and whether a supplied cookie is no longer a login.
export type ActorAndLoginSession = {
    actor: Actor | null;
    loginSession: LoginSessionRecord | null;
    user: UserRecord | null;
    isSessionInvalid: boolean;
};

// =====================================================================================================================
// the person that the test-only sign-in logs in as.
export type TestUserInput = {
    subject: string;
    username: string;
    displayName: string;
    isAdmin: boolean;
};

// =====================================================================================================================
// this answers who is making a request.
export class AuthenticationService {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // who vouches for the users that the test-only sign-in makes, so that they are never accounts of the server.
    public static readonly testIssuer: string = "test";
    // nobody: the request carried no recognized credential.
    private static readonly nobody: ActorAndLoginSession = {
        actor: null,
        loginSession: null,
        user: null,
        isSessionInvalid: false,
    };

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the auth package's login sessions.
    private readonly authService: AuthService;
    // personal and service-account API keys.
    private readonly apiKeyService: ApiKeyService;
    // RBAC permission and publish-scope resolver.
    private readonly permissions: Permissions;
    // whether the special test-only sign-in operation is allowed.
    private readonly isTestLoginEnabled: boolean;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(
        authService: AuthService,
        apiKeyService: ApiKeyService,
        permissions: Permissions = new Permissions(),
        isTestLoginEnabled: boolean = false,
    ) {
        this.authService = authService;
        this.apiKeyService = apiKeyService;
        this.permissions = permissions;
        this.isTestLoginEnabled = isTestLoginEnabled;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the actor for a browser login, combining directly assigned roles with login-time provider-group mappings.
    public async actorOfLogin(
        entityManager: EntityManager,
        user: UserRecord,
        loginSession: LoginSessionRecord,
    ): Promise<Actor> {
        const result: Actor = await this.permissions.actorOfLogin(entityManager, user, loginSession);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the person that the secret of a browser's login stands for, as an actor; a stale cookie is reported for clearing.
    public async resolveLogin(entityManager: EntityManager, token: string | null): Promise<ActorAndLoginSession> {
        let result: ActorAndLoginSession = AuthenticationService.nobody;
        if (token !== null) {
            const loginSession: LoginSessionRecord | null = await this.authService.getLoginSessionForToken(
                entityManager,
                token,
            );
            const user: UserRecord | null = loginSession !== null ? await loginSession.getUser(entityManager) : null;
            if (loginSession !== null && user !== null) {
                result = {
                    actor: await this.actorOfLogin(entityManager, user, loginSession),
                    loginSession,
                    user,
                    isSessionInvalid: false,
                };
            }
            else {
                result = {
                    ...AuthenticationService.nobody,
                    isSessionInvalid: true,
                };
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // resolve the provided API key, or else the secret of the browser's login, into the actor used by permission checks.
    public async authenticate(
        entityManager: EntityManager,
        secret: string | null,
        token: string | null,
    ): Promise<ActorAndLoginSession> {
        const byKey: ActorAndLoginSession | null = secret ? await this.resolveKey(entityManager, secret) : null;
        const result: ActorAndLoginSession = byKey ?? await this.resolveLogin(entityManager, token);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // end the login that the secret of a browser's cookie stands for.
    public async logout(entityManager: EntityManager, token: string): Promise<void> {
        await this.authService.endLoginSession(entityManager, token);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // log in as a test user, made the first time and put in the role of administrators or taken out of it each time,
    // only when the test-login setting is enabled; the caller's transaction stores the user, its roles and the login.
    public async establishTestLogin(entityManager: EntityManager, input: TestUserInput): Promise<LoginSessionRecord> {
        if (!this.isTestLoginEnabled) {
            throw new Error("test_login_disabled");
        }
        const roleNames: string[] = input.isAdmin ? [RoleRecord.ADMINISTRATORS] : [];
        let user: UserRecord | null = await UserRecord.findByIssuerAndSubject(
            entityManager,
            AuthenticationService.testIssuer,
            input.subject,
        );
        if (user === null) {
            user = UserRecord.create(
                entityManager,
                {
                    id: crypto.randomUUID(),
                    issuer: AuthenticationService.testIssuer,
                    subject: input.subject,
                    username: input.username,
                    displayName: input.displayName,
                    email: null,
                    isDisabled: false,
                    createdAt: new Date(),
                },
            );
        }
        await RoleRecord.createMissing(entityManager, roleNames);
        const roles: RoleRecord[] = await RoleRecord.listByNamesOrRefuse(entityManager, roleNames);
        await UserRoleRecord.setUserRoles(entityManager, user, roles);
        const result: LoginSessionRecord = await this.authService.createLoginSession(
            entityManager,
            user,
            AuthenticationService.testIssuer,
            [],
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // authenticate a personal or service-account API key and resolve its RBAC roles and read-only ceiling.
    private async resolveKey(entityManager: EntityManager, secret: string): Promise<ActorAndLoginSession | null> {
        let result: ActorAndLoginSession | null = null;
        const apiKey: ApiKeyAndOwner | null = await this.apiKeyService.authenticateApiKey(entityManager, secret);
        if (apiKey !== null) {
            result = {
                ...AuthenticationService.nobody,
                actor: await this.permissions.actorOfApiKey(entityManager, apiKey.owner, apiKey.apiKey),
            };
        }
        return result;
    }
}
