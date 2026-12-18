// serves the signed-in user's account page at /account (with /profile redirecting to /account): displays identity,
// effective RBAC roles, OIDC group -> role traces, and password change for local server accounts.

import * as express from "express";
import type {Request, Response} from "express";
import type {EntityManager} from "@mikro-orm/sql";
import * as requestEntityManagers from "@quantgebra/barnowl-http/RequestEntityManagers.js";
import {AuthError} from "@quantgebra/barnowl-auth/AuthError.js";
import {AuthService} from "@quantgebra/barnowl-auth/AuthService.js";
import type {LocalAuthentication} from "@quantgebra/barnowl-auth/local/LocalAuthentication.js";
import type {LoginSessionRecord} from "@quantgebra/barnowl-auth/LoginSessionRecord.js";
import {OidcProviderRecord} from "@quantgebra/barnowl-auth/oidc/OidcProviderRecord.js";
import {UserRecord} from "@quantgebra/barnowl-auth/UserRecord.js";
import {RoleMappingRecord} from "@quantgebra/barnowl-rbac/RoleMappingRecord.js";
import {RoleRecord} from "@quantgebra/barnowl-rbac/RoleRecord.js";
import {UserRoleRecord} from "@quantgebra/barnowl-rbac/UserRoleRecord.js";
import type {PageRenderer, PageTemplate} from "@/http/pages/page-renderer";

// =====================================================================================================================
// one row explaining how the signed-in user obtained a role (or saw an unmapped provider group).
type AccountAccessTraceView = {
    sourceLabel: string;
    isOidc: boolean;
    groupName: string | null;
    mappedRoleNames: string[];
    isUnmapped: boolean;
};

// =====================================================================================================================
// view model for /account.
type AccountView = {
    displayName: string;
    username: string;
    email: string | null;
    providerName: string;
    isLocalLogin: boolean;
    roleNames: readonly string[];
    hasRoles: boolean;
    traces: AccountAccessTraceView[];
    hasTraces: boolean;
    canChangePassword: boolean;
    csrfToken: string;
    error: string | null;
    isChanged: boolean;
};

// =====================================================================================================================
// serves /account, /account/password, and redirects /profile to /account.
export class AccountController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // local password authentication for changing a local user's password.
    private readonly localAuthentication: LocalAuthentication;
    // renders templates inside PackRat's shared shell.
    private readonly pageRenderer: PageRenderer;
    // account template.
    private readonly accountTemplate: PageTemplate<AccountView>;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(localAuthentication: LocalAuthentication, pageRenderer: PageRenderer) {
        this.localAuthentication = localAuthentication;
        this.pageRenderer = pageRenderer;
        this.accountTemplate = pageRenderer.template<AccountView>("auth/account.html");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // connect the /account routes (and /profile redirect) and return the Express router.
    public createRouter(): express.Router {
        const result: express.Router = express.Router();
        result.get("/account", this.view.bind(this));
        result.post("/account/password", this.changePassword.bind(this));
        result.get("/profile", (_req: Request, res: Response): void => {
            res.redirect(303, "/account");
        });
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // GET /account: render the signed-in user's account and effective role traces.
    private async view(req: Request, res: Response): Promise<void> {
        await this.show(req, res, null, false, 200);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /account/password: change a local user's password and end their other sessions.
    private async changePassword(req: Request, res: Response): Promise<void> {
        const loginSession: LoginSessionRecord | undefined = req.loginSession;
        const currentUser: UserRecord | undefined = req.authUser;
        if (loginSession !== undefined && currentUser !== undefined) {
            const password: string = typeof req.body?.password === "string" ? req.body.password : "";
            const confirm: string = typeof req.body?.confirm === "string" ? req.body.confirm : "";
            if (password !== confirm) {
                await this.show(req, res, "The two passwords are not the same.", false, 400);
            }
            else {
                try {
                    const currentPassword: string = typeof req.body?.current === "string" ? req.body.current : "";
                    const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(
                        res,
                    );
                    await requestEntityManager.transactional(
                        (entityManager: EntityManager) => this.localAuthentication.changePassword(
                            entityManager,
                            loginSession,
                            currentPassword,
                            password,
                        ),
                    );
                    await this.show(req, res, null, true, 200);
                }
                catch (error: unknown) {
                    if (error instanceof AuthError) {
                        await this.show(req, res, error.message, false, 400);
                    }
                    else {
                        throw error;
                    }
                }
            }
        }
        else {
            res.status(403).send("Forbidden");
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // load the account view in one transaction and render after commit.
    private async show(
        req: Request,
        res: Response,
        error: string | null,
        isChanged: boolean,
        status: number,
    ): Promise<void> {
        const currentUser: UserRecord | undefined = req.authUser;
        const loginSession: LoginSessionRecord | undefined = req.loginSession;
        if (currentUser !== undefined && loginSession !== undefined) {
            const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);
            const view: AccountView = await requestEntityManager.transactional(
                (entityManager: EntityManager) => this.viewOf(
                    entityManager,
                    req,
                    currentUser,
                    loginSession,
                    error,
                    isChanged,
                ),
            );
            res.status(status).type("html").send(this.pageRenderer.page({
                title: "Your account",
                content: this.accountTemplate.render(view),
                actor: req.auth,
                current: {moduleName: "account"},
                breadcrumbs: [{label: "Your account"}],
            }));
        }
        else {
            res.status(403).send("Forbidden");
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // assemble the account view inside the caller's transaction without N+1 queries.
    private async viewOf(
        entityManager: EntityManager,
        req: Request,
        currentUser: UserRecord,
        loginSession: LoginSessionRecord,
        error: string | null,
        isChanged: boolean,
    ): Promise<AccountView> {
        const providerId: string = loginSession.providerId;
        const isLocalLogin: boolean = providerId === AuthService.LOCAL
            || currentUser.issuer === UserRecord.LOCAL_ISSUER;
        let providerName: string = "local";
        if (!isLocalLogin) {
            const provider: OidcProviderRecord | null = await OidcProviderRecord.findById(entityManager, providerId);
            providerName = provider?.name ?? currentUser.issuer;
        }

        const rawDirectRoles: string[] = await UserRoleRecord.roleNamesByUser(entityManager, currentUser.id);
        const directRoles: string[] = [...rawDirectRoles].sort();
        const traces: AccountAccessTraceView[] = [];

        if (!isLocalLogin && loginSession.providerGroupNames.length > 0) {
            const mappings: RoleMappingRecord[] = await RoleMappingRecord.listAll(entityManager);
            const allRoles: RoleRecord[] = await RoleRecord.listAll(entityManager);
            const roleNameById: Map<string, string> = new Map(allRoles.map((role) => [role.id, role.name]));
            for (const groupName of loginSession.providerGroupNames) {
                const mappedRoles: string[] = mappings
                    .filter((mapping) => mapping.providerId === providerId && mapping.providerGroup === groupName)
                    .map((mapping) => roleNameById.get(mapping.roleId) ?? "")
                    .filter((name) => name !== "")
                    .sort();
                traces.push({
                    sourceLabel: providerName,
                    isOidc: true,
                    groupName,
                    mappedRoleNames: mappedRoles,
                    isUnmapped: mappedRoles.length === 0,
                });
            }
        }

        for (const roleName of directRoles) {
            traces.push({
                sourceLabel: "direct assignment",
                isOidc: false,
                groupName: null,
                mappedRoleNames: [roleName],
                isUnmapped: false,
            });
        }

        const roleNames: readonly string[] = req.auth?.roleNames ?? directRoles;
        const canChangePassword: boolean = currentUser.issuer === UserRecord.LOCAL_ISSUER;
        const result: AccountView = {
            displayName: currentUser.displayName,
            username: currentUser.username,
            email: currentUser.email,
            providerName,
            isLocalLogin,
            roleNames,
            hasRoles: roleNames.length > 0,
            traces,
            hasTraces: traces.length > 0,
            canChangePassword,
            csrfToken: loginSession.csrfToken,
            error,
            isChanged,
        };
        return result;
    }
}
