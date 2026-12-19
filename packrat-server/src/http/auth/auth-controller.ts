// this is the HTTP side of sign-in and access checks. It reads the login cookie and package credentials, calls the
// authentication service, and sends the required redirect, error, or session response. Signing in, choosing a password
// with a link and changing it are the auth package's accounts of this server, on PackRat's own pages.

import * as crypto from "node:crypto";
import {NextFunction, Request, Response} from "express";
import express from "express";
import {AuthenticationService, ActorAndLoginSession} from "@/core/auth/authentication-service";
import type {TestUserInput} from "@/core/auth/authentication-service";
import type {Actor} from "@/core/auth/actor";
import type {AuthorizationPolicy} from "@/core/auth/authorization-policy";
import type {PageRenderer, PageTemplate} from "@/http/pages/page-renderer";
import * as routeParams from "@/http/route-params";
import {AuthError} from "@quantgebra/barnowl-auth/AuthError.js";
import type {AuthService} from "@quantgebra/barnowl-auth/AuthService.js";
import type {UserRecord} from "@quantgebra/barnowl-auth/UserRecord.js";
import type {InviteInfo, LocalAuthentication, LocalLoginOutcome} from "@quantgebra/barnowl-auth/local/LocalAuthentication.js";
import type {LoginSessionRecord} from "@quantgebra/barnowl-auth/LoginSessionRecord.js";
import {OidcProviderRecord} from "@quantgebra/barnowl-auth/oidc/OidcProviderRecord.js";
import type {OidcProvider} from "@quantgebra/barnowl-auth/oidc/OidcProvider.js";
import type {OidcProviders} from "@quantgebra/barnowl-auth/oidc/OidcProviders.js";
import type {EntityManager} from "@mikro-orm/sql";
import * as tokenSecrets from "@quantgebra/barnowl-auth/TokenSecrets.js";
import {LoginSessionGate} from "@quantgebra/barnowl-http/LoginSessionGate.js";
import type {OidcLoginFlow} from "@quantgebra/barnowl-http/OidcLoginFlow.js";
import type {OidcLoginOutcome} from "@quantgebra/barnowl-http/OidcLoginFlow.js";
import type {SessionCookie} from "@quantgebra/barnowl-http/SessionCookie.js";
import * as requestEntityManagers from "@quantgebra/barnowl-http/RequestEntityManagers.js";
import * as requestOrigin from "@quantgebra/barnowl-http/RequestOrigin.js";
import * as userLoginSessionAndActors from "@quantgebra/barnowl-http/UserLoginSessionAndActors.js";
import type {UserLoginSessionAndActor} from "@quantgebra/barnowl-http/UserLoginSessionAndActors.js";

// =====================================================================================================================
// a link offered on a sign-in info page.
type InfoPageAction = {
    // target address of the displayed link.
    href: string;
    // the link text.
    label: string;
};

// =====================================================================================================================
// one link on an info page; the first is drawn as the main action.
type InfoPageActionView = {
    href: string;
    label: string;
    className: string;
};

// =====================================================================================================================
// what views/auth/info.html is filled from: a standalone page that explains a sign-in outcome.
type InfoPageView = {
    title: string;
    versionDisplay: string;
    versionTooltip: string;
    message: string;
    actions: InfoPageActionView[];
    hasActions: boolean;
};

// =====================================================================================================================
// what views/auth/entry.html is filled from: the standalone page that signs in, or that chooses a password with a link.
type EntryPageView = {
    title: string;
    versionDisplay: string;
    versionTooltip: string;
    message: string | null;
    error: string | null;
    isLogin: boolean;
    returnTo: string;
    returnToEncoded: string;
    username: string;
    isInvite: boolean;
    action: string;
    hasLocalAccounts: boolean;
    providers: {name: string; label: string}[];
    hasProviders: boolean;
};

// =====================================================================================================================
// what views/auth/password.html is filled from: the form that changes the signed-in user's password.
type PasswordPageView = {
    error: string | null;
    notice: string | null;
    csrfToken: string;
};

// =====================================================================================================================
// the settings of the sign-in pages.
export type AuthControllerOptions = {
    // whether the test-only sign-in operation is allowed.
    // whether the test-only sign-in operation is allowed.
    isTestLoginEnabled: boolean;
};

// =====================================================================================================================
// the test-login form body as it arrives, before its fields are checked.
type TestLoginBodyWire = {
    // what tells the test user apart.
    subject?: unknown;
    // login name of the user to sign in as.
    loginName?: unknown;
    // display name of the user to sign in as.
    name?: unknown;
    // whether this user or actor has administrator access.
    isAdmin?: unknown;
};

// =====================================================================================================================
// this is the HTTP side of sign-in and access checks.
export class AuthController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the status that a refusal of the auth package is answered with.
    private static readonly statuses: Record<string, number> = {
        invalid_credentials: 401,
        throttled: 429,
        invalid_invite: 404,
        weak_password: 400,
        invalid_request: 400,
        forbidden: 403,
    };

    // -----------------------------------------------------------------------------------------------------------------
    // check whether the caller expects JSON instead of a browser page or redirect.
    private static isJsonRequest(req: Request): boolean {
        const accept: string = (req.get("accept") || "").toLowerCase();
        const result: boolean = req.path.startsWith("/api/") || accept.includes("application/json");
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // recognize package-client requests that need a direct authentication error rather than a login page.
    private static isMachineRequest(req: Request): boolean {
        const userAgent: string = (req.get("user-agent") || "").toLowerCase();
        const result: boolean = Boolean(
            req.originalUrl === "/v2"
            || req.originalUrl.startsWith("/v2/")
            || req.get("authorization")
            || req.get("x-nuget-apikey")
            || userAgent.includes("maven")
            || userAgent.includes("apache-maven")
            || userAgent.includes("gradle")
            || userAgent.includes("nuget")
            || userAgent.includes("octopus")
            || userAgent.includes("pip/")
            || userAgent.includes("twine/")
            || userAgent.includes("npm/")
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // send the not-signed-in response in the form expected by this caller.
    private static sendUnauthorized(req: Request, res: Response): Response {
        if (AuthController.isMachineRequest(req)) {
            res.setHeader("WWW-Authenticate", 'Basic realm="PackRat Artifact Repo"');
        }
        const result: Response = res.status(401).json({error: "Unauthorized"});
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // send the browser to sign-in and keep the original page as its return destination.
    private static redirectToLogin(req: Request, res: Response): void {
        const returnTo: string = encodeURIComponent(req.originalUrl || req.url || "/");
        res.redirect(`/auth/login?returnTo=${returnTo}`);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read the password part of HTTP Basic authentication, which package clients use for API keys.
    private static getBasicPassword(req: Request): string | null {
        let result: string | null = null;
        const authHeader: string | undefined = req.get("Authorization");
        if (authHeader?.startsWith("Basic ")) {
            try {
                const credentials: string = Buffer.from(authHeader.slice("Basic ".length), "base64").toString("utf8");
                const separatorIndex: number = credentials.indexOf(":");
                result = separatorIndex >= 0 ? credentials.slice(separatorIndex + 1) : credentials;
            } catch {
                result = null;
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read a bearer token, which npm sends for the _authToken of its registry.
    private static getBearerToken(req: Request): string | null {
        const authHeader: string | undefined = req.get("Authorization");
        const result: string | null = authHeader?.startsWith("Bearer ") ? authHeader.slice("Bearer ".length) : null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // find the API secret in the supported request headers, Basic authentication fields or bearer token.
    private static getProvidedApiSecret(req: Request): string | null {
        const apiKeyHeader: string | undefined = req.get("X-NuGet-ApiKey");
        const basicPassword: string | null = AuthController.getBasicPassword(req);
        const bearerToken: string | null = AuthController.getBearerToken(req);
        const result: string | null = apiKeyHeader?.trim() || basicPassword?.trim() || bearerToken?.trim() || null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a page of this server to go back to after signing in: a path of its own, never another site.
    private static safeReturnTo(value: unknown): string {
        const text: string = typeof value === "string" ? value : "";
        const isOwnPath: boolean = text.startsWith("/") && !text.startsWith("//") && !text.startsWith("/\\");
        const result: string = isOwnPath ? text : "/";
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a text field of a submitted form, empty when it is not there.
    private static field(req: Request, name: string): string {
        const body: Record<string, unknown> = typeof req.body === "object" && req.body !== null ? req.body : {};
        const value: unknown = body[name];
        const result: string = typeof value === "string" ? value : "";
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // attach who the request is from to the request: the actor, and for a browser user the login and who they are.
    private static attach(req: Request, result: ActorAndLoginSession): void {
        req.auth = result.actor || undefined;
        req.loginSession = result.loginSession || undefined;
        req.authUser = result.user || undefined;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // copy the shared session gate's result to the request fields PackRat's controllers use.
    private static attachGateResult(req: Request, res: Response): void {
        const found: UserLoginSessionAndActor<Actor> | null = userLoginSessionAndActors.userLoginSessionAndActorOf<Actor>(res);
        if (found !== null) {
            AuthController.attach(
                req,
                {
                    actor: found.actor,
                    loginSession: found.loginSession,
                    user: found.user,
                    isSessionInvalid: false,
                },
            );
        }
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // service or settings used to identify the request's user or machine.
    private readonly authenticationService: AuthenticationService;
    // accounts of this server: signing in, links to choose a password, and changing it.
    private readonly localAuthentication: LocalAuthentication;
    // the session cookie configured for this server's HTTP security mode.
    private readonly sessionCookie: SessionCookie;
    // shared OIDC authorization-code flow.
    private readonly oidcLoginFlow: OidcLoginFlow;
    private readonly oidcProviders: OidcProviders;
    // permission rules used before running the requested operation.
    private readonly authorizationPolicy: AuthorizationPolicy;
    // whether test sign-in is allowed.
    private readonly options: AuthControllerOptions;
    // renders pages inside the shared shell.
    private readonly pageRenderer: PageRenderer;
    // shared browser-session gate and its administrator check.
    private readonly browserRequestHandler: express.RequestHandler;
    private readonly administratorRequestHandler: express.RequestHandler;
    // the standalone page that explains a sign-in outcome.
    private readonly infoTemplate: PageTemplate<InfoPageView>;
    // the standalone page that signs in, or that chooses a password with a link.
    private readonly entryTemplate: PageTemplate<EntryPageView>;
    // the form that changes the signed-in user's password, inside the shell.
    private readonly passwordTemplate: PageTemplate<PasswordPageView>;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(
        authenticationService: AuthenticationService,
        authService: AuthService,
        localAuthentication: LocalAuthentication,
        sessionCookie: SessionCookie,
        oidcLoginFlow: OidcLoginFlow,
        oidcProviders: OidcProviders,
        authorizationPolicy: AuthorizationPolicy,
        options: AuthControllerOptions,
        pageRenderer: PageRenderer,
    ) {
        this.authenticationService = authenticationService;
        this.localAuthentication = localAuthentication;
        this.sessionCookie = sessionCookie;
        this.oidcLoginFlow = oidcLoginFlow;
        this.oidcProviders = oidcProviders;
        this.authorizationPolicy = authorizationPolicy;
        this.options = options;
        this.pageRenderer = pageRenderer;
        const loginSessionGate: LoginSessionGate<Actor> = new LoginSessionGate<Actor>(
            authService,
            sessionCookie,
            {
                publicPrefixes: [],
                loginPath: "/auth/login",
                actorOf: (entityManager, user, loginSession) =>
                    this.authenticationService.actorOfLogin(entityManager as EntityManager, user, loginSession),
                canEnter: (actor: Actor) => actor.kind === "session_user",
                isAdministrator: (actor: Actor) => this.authorizationPolicy.canViewAdministration(actor),
                renderRefusal: (_status: number, error: string) => this.renderInfoPage(
                    "Access denied",
                    error === "no_access" ? "Sign in to open this page." : "Only administrators of PackRat may open this page.",
                    [{href: "/", label: "Back to PackRat"}],
                ),
            },
        );
        this.browserRequestHandler = loginSessionGate.createRequestHandler();
        this.administratorRequestHandler = loginSessionGate.createAdministratorRequestHandler();
        this.infoTemplate = pageRenderer.template<InfoPageView>("auth/info.html");
        this.entryTemplate = pageRenderer.template<EntryPageView>("auth/entry.html");
        this.passwordTemplate = pageRenderer.template<PasswordPageView>("auth/password.html");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a small standalone page that explains a sign-in outcome and offers the next steps.
    private renderInfoPage(title: string, message: string, actions: InfoPageAction[] = []): string {
        const result: string = this.infoTemplate.render({
            title,
            versionDisplay: this.pageRenderer.serverVersion.displayVersion(),
            versionTooltip: this.pageRenderer.serverVersion.tooltipText(),
            message,
            actions: actions.map((action, index) => ({
                href: action.href,
                label: action.label,
                className: index === 0 ? "button primary" : "button",
            })),
            hasActions: actions.length > 0,
        });
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // send the access-denied response in the form expected by this caller.
    private sendForbidden(req: Request, res: Response, message: string): Response {
        let result: Response;
        if (AuthController.isJsonRequest(req)) {
            result = res.status(403).json({
                error: "Forbidden",
                message,
            });
        } else {
            result = res.status(403).send(this.renderInfoPage(
                "Access denied",
                message,
                [
                    {
                        href: "/",
                        label: "Back to PackRat",
                    },
                    {
                        href: "/auth/logout",
                        label: "Sign out",
                    },
                ],
            ));
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // take the cookie of a login that has ended away.
    private clearInvalidLogin(_req: Request, res: Response, result: ActorAndLoginSession): void {
        if (result.isSessionInvalid) {
            this.sessionCookie.clear(res);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // resolve the request credentials, attach the actor to the request, and continue to the next handler.
    async authenticateRequestActor(req: Request, res: Response, next: NextFunction): Promise<void> {
        try {
            const result: ActorAndLoginSession = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.authenticationService.authenticate(
                    entityManager,
                    AuthController.getProvidedApiSecret(req),
                    this.sessionCookie.tokenOf(req) ?? null,
                ),
            );
            AuthController.attach(req, result);
            next();
        } catch (error: unknown) {
            next(error);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // allow a signed-in browser user and otherwise send the appropriate login response.
    requireBrowserUser(req: Request, res: Response, next: NextFunction): void {
        this.browserRequestHandler(req, res, (error?: unknown) => {
            if (error !== undefined) {
                next(error);
            }
            else {
                AuthController.attachGateResult(req, res);
                next();
            }
        });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // allow a signed-in browser or accepted machine credential before serving package data.
    async requireBrowserOrMachineUser(req: Request, res: Response, next: NextFunction): Promise<void> {
        try {
            const result: ActorAndLoginSession = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.authenticationService.authenticate(
                    entityManager,
                    AuthController.getProvidedApiSecret(req),
                    this.sessionCookie.tokenOf(req) ?? null,
                ),
            );
            if (result.actor) {
                AuthController.attach(req, result);
                next();
            } else {
                this.clearInvalidLogin(req, res, result);
                if (AuthController.isMachineRequest(req) || AuthController.isJsonRequest(req)) {
                    AuthController.sendUnauthorized(req, res);
                } else {
                    AuthController.redirectToLogin(req, res);
                }
            }
        } catch (error: unknown) {
            next(error);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // allow an authenticated package client or browser user and reject missing credentials directly.
    async requirePackageActor(req: Request, res: Response, next: NextFunction): Promise<void> {
        try {
            const result: ActorAndLoginSession = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.authenticationService.authenticate(
                    entityManager,
                    AuthController.getProvidedApiSecret(req),
                    this.sessionCookie.tokenOf(req) ?? null,
                ),
            );
            if (result.actor) {
                AuthController.attach(req, result);
                next();
            } else {
                this.clearInvalidLogin(req, res, result);
                AuthController.sendUnauthorized(req, res);
            }
        } catch (error: unknown) {
            next(error);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // allow only an API-key credential (personal key or upload key), refusing missing credentials and browser cookies.
    async requireApiKeyActor(req: Request, res: Response, next: NextFunction): Promise<void> {
        try {
            const apiSecret: string | null = AuthController.getProvidedApiSecret(req);
            let recognized: ActorAndLoginSession | null = null;
            if (apiSecret !== null) {
                recognized = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                    (entityManager: EntityManager) => this.authenticationService.authenticate(
                        entityManager,
                        apiSecret,
                        null,
                    ),
                );
            }
            if (recognized !== null && recognized.actor !== null) {
                AuthController.attach(req, recognized);
                next();
            }
            else {
                res.status(401).json({error: "Unauthorized"});
            }
        }
        catch (error: unknown) {
            next(error);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // allow only a signed-in administrator to continue.
    requireAdminBrowserUser(req: Request, res: Response, next: NextFunction): void {
        this.browserRequestHandler(req, res, (browserError?: unknown) => {
            if (browserError !== undefined) {
                next(browserError);
            }
            else {
                this.administratorRequestHandler(req, res, (administratorError?: unknown) => {
                    if (administratorError !== undefined) {
                        next(administratorError);
                    }
                    else {
                        AuthController.attachGateResult(req, res);
                        next();
                    }
                });
            }
        });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // return the signed-in browser user, or null when the request carries no login that is still going on.
    private async currentSession(req: Request, res: Response): Promise<void> {
        try {
            const result: ActorAndLoginSession = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.authenticationService.resolveLogin(entityManager, this.sessionCookie.tokenOf(req) ?? null),
            );
            if (result.actor !== null && result.user !== null && result.loginSession !== null) {
                res.json({
                    user: {
                        userId: result.user.id,
                        loginName: result.user.username,
                        name: result.user.displayName,
                        isAdmin: result.actor.isAdmin,
                        csrfToken: result.loginSession.csrfToken,
                        authenticatedAt: result.loginSession.createdAt.toISOString(),
                        expiresAt: result.loginSession.expiresAt.toISOString(),
                    },
                });
            } else {
                this.clearInvalidLogin(req, res, result);
                res.json({user: null});
            }
        } catch (error: unknown) {
            res.status(500).json({
                error: "Failed to load session",
                details: error instanceof Error ? error.message : String(error),
            });
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // end the login, take its cookie away and go back to the start.
    private async logout(req: Request, res: Response): Promise<void> {
        const token: string | null = this.sessionCookie.tokenOf(req) ?? null;
        let destination: string = "/";
        if (token !== null) {
            const recognized: ActorAndLoginSession = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.authenticationService.resolveLogin(entityManager, token),
            );
            await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.authenticationService.logout(entityManager, token),
            );
            const providerId: string | undefined = recognized.loginSession?.providerId;
            if (providerId !== undefined) {
                const provider: OidcProvider | undefined = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                    (entityManager: EntityManager) => this.oidcProviders.findById(entityManager, providerId),
                );
                if (provider !== undefined) {
                    const loginAddress: string = `${requestOrigin.originOf(req)}/auth/login`;
                    const address: string | null = await provider.logoutUrl(loginAddress);
                    if (address !== null) {
                        destination = address;
                    }
                }
            }
        }
        this.sessionCookie.clear(res);
        res.redirect(destination);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // end the login, clear the cookies and browser storage, and start a fresh sign-in.
    private async resetSiteData(req: Request, res: Response): Promise<void> {
        const token: string | null = this.sessionCookie.tokenOf(req) ?? null;
        if (token !== null) {
            await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.authenticationService.logout(entityManager, token),
            );
        }
        this.sessionCookie.clear(res);
        res.setHeader("Clear-Site-Data", '"cookies", "storage"');
        res.setHeader("Cache-Control", "no-store");
        res.redirect("/auth/login");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the page that signs in with the user name and password of an account of this server.
    private async renderLogin(res: Response, returnTo: string, username: string, error: string | null): Promise<string> {
        const methods: {providers: {name: string; label: string}[]; hasLocalAccounts: boolean} = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
            async (entityManager: EntityManager) => {
                const providers: OidcProviderRecord[] = await OidcProviderRecord.listAll(entityManager);
                return {
                    providers: providers.map((provider) => ({
                        name: provider.name,
                        label: provider.label,
                    })),
                    hasLocalAccounts: await this.localAuthentication.hasAccounts(entityManager),
                };
            },
        );
        const result: string = this.entryTemplate.render({
            title: "Sign in",
            versionDisplay: this.pageRenderer.serverVersion.displayVersion(),
            versionTooltip: this.pageRenderer.serverVersion.tooltipText(),
            message: "Sign in to PackRat.",
            error,
            isLogin: true,
            returnTo,
            returnToEncoded: encodeURIComponent(returnTo),
            username,
            isInvite: false,
            action: "",
            hasLocalAccounts: methods.hasLocalAccounts,
            providers: methods.providers,
            hasProviders: methods.providers.length > 0,
        });
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // show the sign-in page, which returns to the page that asked for it.
    private async showLogin(req: Request, res: Response): Promise<void> {
        const returnTo: string = AuthController.safeReturnTo(req.query.next ?? req.query.returnTo);
        res.set("Cache-Control", "no-store").type("html").send(await this.renderLogin(
            res,
            returnTo,
            "",
            null,
        ));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // sign in with the user name and password, put the login in its cookie and go back to the page that asked for it;
    // a refusal shows the page again with why, and the user name that was entered.
    private async login(req: Request, res: Response, next: NextFunction): Promise<void> {
        const username: string = AuthController.field(req, "username");
        const returnTo: string = AuthController.safeReturnTo(AuthController.field(req, "returnTo"));
        const userAgent: string | null = req.get("user-agent") ?? null;
        try {
            const outcome: LocalLoginOutcome = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.localAuthentication.login(
                    entityManager,
                    username,
                    AuthController.field(req, "password"),
                    req.ip ?? "unknown",
                    userAgent,
                ),
            );
            if (outcome.kind === "logged-in") {
                this.sessionCookie.set(res, outcome.loginSession);
                res.redirect(303, returnTo);
            }
            else if (outcome.kind === "throttled") {
                res.setHeader("Retry-After", String(outcome.retryAfterSeconds));
                res.status(429)
                    .type("html")
                    .send(await this.renderLogin(res, returnTo, username, outcome.message));
            }
            else {
                res.status(401)
                    .type("html")
                    .send(await this.renderLogin(res, returnTo, username, outcome.message));
            }
        } catch (error: unknown) {
            if (error instanceof AuthError) {
                res.status(AuthController.statuses[error.reason] ?? 400)
                    .type("html")
                    .send(await this.renderLogin(res, returnTo, username, error.message));
            } else {
                next(error);
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the page that chooses the password of an account with the link that an administrator or the server made.
    private renderInvite(token: string, info: InviteInfo, error: string | null): string {
        const isReset: boolean = info.purpose === "reset";
        const result: string = this.entryTemplate.render({
            title: isReset ? "Choose a new password" : "Welcome to PackRat",
            versionDisplay: this.pageRenderer.serverVersion.displayVersion(),
            versionTooltip: this.pageRenderer.serverVersion.tooltipText(),
            message: `Choose the password of the account ${info.username} (${info.displayName}). It is at least 12 `
                + "characters, and not the user name.",
            error,
            isLogin: false,
            returnTo: "/",
            returnToEncoded: encodeURIComponent("/"),
            username: info.username,
            isInvite: true,
            action: `/invite/${encodeURIComponent(token)}`,
            hasLocalAccounts: true,
            providers: [],
            hasProviders: false,
        });
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the page of a link that cannot be used: it was used, it has run out, or it is no link.
    private sendUnusableLink(res: Response): void {
        res.status(404).send(this.renderInfoPage(
            "This link cannot be used",
            "It has been used, it has expired, or it is not right. Ask an administrator for a new one.",
            [
                {
                    href: "/auth/login",
                    label: "Sign in",
                },
            ],
        ));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // show the page of an invitation or a reset link.
    private async showInvite(req: Request, res: Response): Promise<void> {
        const token: string = routeParams.routeParam(req, "token");
        const info: InviteInfo | null = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
            (entityManager: EntityManager) => this.localAuthentication.inviteInfo(entityManager, token),
        );
        res.set("Cache-Control", "no-store");
        if (info !== null) {
            res.type("html").send(this.renderInvite(token, info, null));
        } else {
            this.sendUnusableLink(res);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // choose the password with the link, which uses it up and signs the person in; a password that will not do, or
    // two that differ, show the page again with why.
    private async acceptInvite(req: Request, res: Response, next: NextFunction): Promise<void> {
        const token: string = routeParams.routeParam(req, "token");
        const password: string = AuthController.field(req, "password");
        const info: InviteInfo | null = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
            (entityManager: EntityManager) => this.localAuthentication.inviteInfo(entityManager, token),
        );
        try {
            if (info === null) {
                this.sendUnusableLink(res);
            } else if (password !== AuthController.field(req, "confirmation")) {
                res.status(400).type("html").send(this.renderInvite(token, info, "The two passwords differ."));
            } else {
                const loginSession: LoginSessionRecord = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                    (entityManager: EntityManager) => this.localAuthentication.acceptInvite(
                        entityManager,
                        token,
                        password,
                        {
                            address: req.ip ?? null,
                            userAgent: req.get("user-agent") ?? null,
                        },
                    ),
                );
                this.sessionCookie.set(res, loginSession);
                res.redirect(303, "/");
            }
        } catch (error: unknown) {
            if (error instanceof AuthError && info !== null) {
                res.status(AuthController.statuses[error.reason] ?? 400)
                    .type("html")
                    .send(this.renderInvite(token, info, error.message));
            } else {
                next(error);
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the page that changes the signed-in user's password, inside the shell.
    private renderPassword(req: Request, error: string | null, notice: string | null): string {
        const result: string = this.pageRenderer.page({
            title: "Change your password",
            content: this.passwordTemplate.render({
                error,
                notice,
                csrfToken: req.loginSession?.csrfToken ?? "",
            }),
            actor: req.auth,
            current: {moduleName: "account"},
            breadcrumbs: [
                {
                    label: "Your account",
                    url: "/account",
                },
                {label: "Password"},
            ],
        });
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // show the page that changes the password.
    private showPassword(req: Request, res: Response): void {
        res.set("Cache-Control", "no-store").type("html").send(this.renderPassword(req, null, null));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // change the signed-in user's password with the present one, which ends their other logins; the form must carry
    // the secret of this login, so that no other site can submit it.
    private async changePassword(req: Request, res: Response, next: NextFunction): Promise<void> {
        const session: LoginSessionRecord | undefined = req.loginSession;
        const user: UserRecord | undefined = req.authUser;
        const password: string = AuthController.field(req, "password");
        const csrfToken: string = session?.csrfToken ?? "";
        const doesTokenMatch: boolean = tokenSecrets.isSameToken(AuthController.field(req, "_csrf"), csrfToken);
        const isFromOurPage: boolean = csrfToken !== "" && doesTokenMatch;
        try {
            if (session === undefined || user === undefined) {
                this.sendForbidden(req, res, "Sign in to change your password.");
            } else if (!isFromOurPage) {
                this.sendForbidden(req, res, "The form did not come from this page; open it again.");
            } else if (password !== AuthController.field(req, "confirmation")) {
                res.status(400).type("html").send(this.renderPassword(req, "The two new passwords differ.", null));
            } else {
                const current: string = AuthController.field(req, "current");
                await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                    (entityManager: EntityManager) => this.localAuthentication.changePassword(entityManager, session, current, password),
                );
                res.type("html").send(this.renderPassword(req, null, "Your password was changed."));
            }
        } catch (error: unknown) {
            if (error instanceof AuthError) {
                res.status(AuthController.statuses[error.reason] ?? 400)
                    .type("html")
                    .send(this.renderPassword(req, error.message, null));
            } else {
                next(error);
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read test identity fields and sign in as that test user when the test-only endpoint is enabled.
    private async testLogin(req: Request, res: Response): Promise<void> {
        try {
            const raw: unknown = req.body;
            const body: TestLoginBodyWire = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {};
            const subject: string = String(body.subject || crypto.randomUUID());
            const username: string = String(body.loginName || "test-user-" + subject);
            const input: TestUserInput = {
                subject,
                username,
                displayName: typeof body.name === "string" ? body.name : "Test User",
                isAdmin: body.isAdmin === true,
            };
            const loginSession: LoginSessionRecord = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.authenticationService.establishTestLogin(entityManager, input),
            );
            this.sessionCookie.set(res, loginSession);
            res.json({
                user: {
                    userId: loginSession.userId,
                    loginName: username,
                    isAdmin: body.isAdmin === true,
                },
            });
        } catch (error: unknown) {
            res.status(500).json({error: error instanceof Error ? error.message : String(error)});
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // send the browser to an OIDC provider to start a shared authorization-code login.
    private async oidcBegin(req: Request, res: Response, next: NextFunction): Promise<void> {
        try {
            const providerName: string = routeParams.routeParam(req, "provider");
            const address: string | null = await this.oidcLoginFlow.begin(
                req,
                res,
                providerName,
                AuthController.safeReturnTo(req.query.next),
            );
            if (address !== null) {
                res.redirect(303, address);
            }
            else {
                res.status(404).send(this.renderInfoPage("Unknown login method", "That OIDC provider is not configured."));
            }
        }
        catch (error: unknown) {
            next(error);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // finish an OIDC login and return to its destination, or show the shared flow's generic refusal.
    private async oidcFinish(req: Request, res: Response, next: NextFunction): Promise<void> {
        try {
            const outcome: OidcLoginOutcome = await this.oidcLoginFlow.finish(req, res, routeParams.routeParam(req, "provider"));
            if (outcome.kind === "logged-in") {
                res.redirect(303, outcome.nextPath);
            }
            else if (outcome.kind === "failed") {
                res.status(400).send(this.renderInfoPage("Sign-in failed", outcome.message, [
                    {href: "/auth/login", label: "Try again"},
                ]));
            }
            else if (outcome.kind === "inspect-failed") {
                res.status(400).send(this.renderInfoPage("Claim inspection failed", outcome.detail, [
                    {href: "/admin/auth", label: "Back to Authentication"},
                ]));
            }
            else {
                res.redirect(303, "/admin/auth");
            }
        }
        catch (error: unknown) {
            next(error);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // connect this controller's URL paths to its request handlers and return the Express router.
    createRouter(): express.Router {
        const result: express.Router = express.Router();
        const form: express.RequestHandler = express.urlencoded({
            extended: false,
            limit: "4kb",
        });
        const signedIn: express.RequestHandler = this.requireBrowserUser.bind(this);
        result.get("/api/me", this.currentSession.bind(this));
        result.get("/auth/logout", this.logout.bind(this));
        result.get("/auth/reset-site-data", this.resetSiteData.bind(this));
        result.get("/auth/login", this.showLogin.bind(this));
        result.post("/auth/login", form, this.login.bind(this));
        result.get("/auth/oidc/:provider/login", this.oidcBegin.bind(this));
        result.get("/auth/oidc/:provider/callback", this.oidcFinish.bind(this));
        result.get("/invite/:token", this.showInvite.bind(this));
        result.post("/invite/:token", form, this.acceptInvite.bind(this));
        result.get("/auth/password", signedIn, this.showPassword.bind(this));
        result.post("/auth/password", signedIn, form, this.changePassword.bind(this));
        if (this.options.isTestLoginEnabled) {
            result.post("/__test/login", this.testLogin.bind(this));
        }
        return result;
    }
}
