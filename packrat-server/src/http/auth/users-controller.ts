// serves /admin/users, /admin/users/invite, /admin/users/service-accounts/new, and /admin/users/:userId(/roles):
// administrators manage OIDC users, local accounts, and non-interactive service accounts with safe grouped-checkbox
// role pickers, effective access traces, and quick links to mint API keys.

import * as express from "express";
import type {Request, Response} from "express";
import type {EntityManager} from "@mikro-orm/sql";
import * as requestEntityManagers from "@quantgebra/barnowl-http/RequestEntityManagers.js";
import * as requestOrigin from "@quantgebra/barnowl-http/RequestOrigin.js";
import {AuthError} from "@quantgebra/barnowl-auth/AuthError.js";
import {AuthService} from "@quantgebra/barnowl-auth/AuthService.js";
import {ApiKeyRecord} from "@quantgebra/barnowl-auth/apikey/ApiKeyRecord.js";
import type {InviteLink, LocalAuthentication, UserAndInviteLink} from "@quantgebra/barnowl-auth/local/LocalAuthentication.js";
import {OidcProviderRecord} from "@quantgebra/barnowl-auth/oidc/OidcProviderRecord.js";
import {UserRecord} from "@quantgebra/barnowl-auth/UserRecord.js";
import type {ServiceAccountInput} from "@quantgebra/barnowl-auth/UserRecord.js";
import {RoleMappingRecord} from "@quantgebra/barnowl-rbac/RoleMappingRecord.js";
import {RoleRecord} from "@quantgebra/barnowl-rbac/RoleRecord.js";
import type {RoleService, RoleView} from "@quantgebra/barnowl-rbac/RoleService.js";
import {UserRoleRecord} from "@quantgebra/barnowl-rbac/UserRoleRecord.js";
import type {RuleService, RulesView} from "@/core/auth/rule-service";
import type {PageRenderer, PageTemplate} from "@/http/pages/page-renderer";
import * as timeViewModule from "@/http/pages/time-view";
import type {TimeView} from "@/http/pages/time-view";
import * as routeParams from "@/http/route-params";

// =====================================================================================================================
// one checkbox item in a grouped role picker.
type RoleCheckboxView = {
    name: string;
    description: string;
    isChecked: boolean;
    isViaOidc: boolean;
};

// =====================================================================================================================
// one user row in the filterable /admin/users directory.
type UserRowView = {
    id: string;
    username: string;
    displayName: string;
    issuer: string;
    providerName: string | null;
    kindAttr: string;
    statusAttr: string;
    isLocal: boolean;
    isServiceAccount: boolean;
    isDisabled: boolean;
    hasPassword: boolean;
    oidcRoleNames: string[];
    directRoleNames: string[];
    hasAnyRoles: boolean;
    unmappedGroupCount: number;
    hasUnmappedGroups: boolean;
    keyCount: number;
    lastLogin: TimeView | null;
    csrfToken: string;
};

// =====================================================================================================================
// a one-time invitation or password-reset link banner.
type LinkView = {
    url: string;
    expiresAt: string;
    linkFor: string;
};

// =====================================================================================================================
// view model for the /admin/users directory page.
type UsersDirectoryView = {
    users: UserRowView[];
    csrfToken: string;
    notice: string | null;
    error: string | null;
    link: LinkView | null;
};

// =====================================================================================================================
// one OIDC group -> role trace line on the user detail workbench.
type OidcGroupTraceView = {
    groupName: string;
    mappedRoles: string[];
    isMapped: boolean;
};

// =====================================================================================================================
// one effective role -> grants trace line on the user detail workbench.
type EffectiveRoleTraceView = {
    roleName: string;
    sourceLabel: string;
    grantsSummary: string;
};

// =====================================================================================================================
// summary of an API key acting as the inspected user or service account.
type UserKeySummaryView = {
    id: string;
    name: string;
    prefix: string;
    isReadOnly: boolean;
    lastUsed: TimeView | null;
};

// =====================================================================================================================
// view model for the two-column /admin/users/:userId(/roles) workbench.
type UserDetailView = {
    id: string;
    username: string;
    displayName: string;
    email: string;
    issuer: string;
    providerName: string | null;
    isLocal: boolean;
    isServiceAccount: boolean;
    isOidc: boolean;
    isDisabled: boolean;
    customRoles: RoleCheckboxView[];
    generatedRoles: RoleCheckboxView[];
    hasGeneratedRoles: boolean;
    oidcGroups: OidcGroupTraceView[];
    hasOidcGroups: boolean;
    effectiveRoles: EffectiveRoleTraceView[];
    hasEffectiveRoles: boolean;
    keys: UserKeySummaryView[];
    hasKeys: boolean;
    canIssueKeyForUser: boolean;
    csrfToken: string;
    notice: string | null;
    error: string | null;
};

// =====================================================================================================================
// view model for the two-column Invite Local User and New Service Account workbenches.
type NewAccountFormView = {
    username: string;
    displayName: string;
    customRoles: RoleCheckboxView[];
    generatedRoles: RoleCheckboxView[];
    hasGeneratedRoles: boolean;
    csrfToken: string;
    error: string | null;
};

// =====================================================================================================================
// outcome returned by a directory action before rendering /admin/users.
type DirectoryActionOutcome = {
    notice: string | null;
    link: LinkView | null;
};

// =====================================================================================================================
// serves /admin/users and its local-invite, service-account, and role-assignment workbenches.
export class UsersController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // extract role names from a form checkbox array or comma/whitespace-separated string.
    private static roleNamesIn(value: unknown): string[] {
        let rawList: string[];
        if (Array.isArray(value)) {
            rawList = value.map((item) => String(item));
        }
        else {
            rawList = [String(value ?? "")];
        }
        const result: string[] = rawList
            .flatMap((entry) => entry.split(/[\s,]+/))
            .filter((name) => name !== "");
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // format a one-time invitation or password-reset link banner against the request's origin.
    private static linkView(req: Request, link: InviteLink, linkFor: string): LinkView {
        return {
            url: `${requestOrigin.originOf(req)}${link.path}`,
            expiresAt: link.expiresAt.toISOString(),
            linkFor,
        };
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // local password invitations and reset links.
    private readonly localAuthentication: LocalAuthentication;
    // RBAC roles and provider-group mappings.
    private readonly roleService: RoleService;
    // custom permission rules.
    private readonly ruleService: RuleService;
    // renders pages inside PackRat's shared shell.
    private readonly pageRenderer: PageRenderer;
    // compiled Mustache templates.
    private readonly directoryTemplate: PageTemplate<UsersDirectoryView>;
    private readonly detailTemplate: PageTemplate<UserDetailView>;
    private readonly inviteTemplate: PageTemplate<NewAccountFormView>;
    private readonly serviceAccountTemplate: PageTemplate<NewAccountFormView>;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(
        localAuthentication: LocalAuthentication,
        roleService: RoleService,
        ruleService: RuleService,
        pageRenderer: PageRenderer,
    ) {
        this.localAuthentication = localAuthentication;
        this.roleService = roleService;
        this.ruleService = ruleService;
        this.pageRenderer = pageRenderer;
        this.directoryTemplate = pageRenderer.template<UsersDirectoryView>("auth/users.html");
        this.detailTemplate = pageRenderer.template<UserDetailView>("auth/user-detail.html");
        this.inviteTemplate = pageRenderer.template<NewAccountFormView>("auth/user-invite.html");
        this.serviceAccountTemplate = pageRenderer.template<NewAccountFormView>("auth/service-account-new.html");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // connect all /admin/users routes and return the Express router.
    public createRouter(): express.Router {
        const result: express.Router = express.Router();
        result.get("/", this.index.bind(this));
        result.get("/invite", this.inviteForm.bind(this));
        result.post("/invite", this.createInvite.bind(this));
        result.get("/service-accounts/new", this.newServiceAccountForm.bind(this));
        result.post("/service-accounts", this.createServiceAccount.bind(this));
        result.get("/:userId", this.viewUser.bind(this));
        result.get("/:userId/roles", this.viewUser.bind(this));
        result.post("/:userId/roles", this.updateUserRoles.bind(this));
        result.post("/:userId/disable", this.disableUser.bind(this));
        result.post("/:userId/enable", this.enableUser.bind(this));
        result.post("/:userId/reset", this.resetPasswordLink.bind(this));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // GET /admin/users: list all local, OIDC, and service accounts.
    private async index(req: Request, res: Response): Promise<void> {
        await this.runDirectoryAction(req, res, async () => null);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // GET /admin/users/invite: render the Invite Local User workbench.
    private async inviteForm(req: Request, res: Response): Promise<void> {
        const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);
        const view: NewAccountFormView = await requestEntityManager.transactional(
            (entityManager: EntityManager) => this.newAccountFormViewOf(
                entityManager,
                req,
                "",
                "",
                [],
                null,
            ),
        );
        this.sendInviteForm(req, res, view, 200);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /admin/users/invite: invite a local user, assign initial roles, and reveal the one-time /invite link.
    private async createInvite(req: Request, res: Response): Promise<void> {
        const currentUser: UserRecord | undefined = req.authUser;
        if (currentUser !== undefined) {
            const username: string = typeof req.body?.username === "string" ? req.body.username : "";
            const displayName: string = typeof req.body?.displayName === "string" ? req.body.displayName : "";
            const rawRoles: string[] = UsersController.roleNamesIn(req.body?.roleNames);
            const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);

            try {
                const view: UsersDirectoryView = await requestEntityManager.transactional(
                    async (entityManager: EntityManager): Promise<UsersDirectoryView> => {
                        const roleNames: string[] = RoleRecord.sanitizeRoleNames(rawRoles);
                        const roles: RoleRecord[] = await RoleRecord.listByNamesOrRefuse(entityManager, roleNames);
                        const invited: UserAndInviteLink = await this.localAuthentication.invite(
                            entityManager,
                            currentUser,
                            {
                                username,
                                displayName,
                            },
                        );
                        await UserRoleRecord.setUserRoles(entityManager, invited.user, roles);
                        return this.directoryViewOf(
                            entityManager,
                            req,
                            null,
                            null,
                            UsersController.linkView(req, invited.link, invited.user.username),
                        );
                    },
                );
                this.sendDirectory(req, res, view, 200);
            }
            catch (error: unknown) {
                if (error instanceof AuthError) {
                    const formView: NewAccountFormView = await requestEntityManager.transactional(
                        (entityManager: EntityManager) => this.newAccountFormViewOf(
                            entityManager,
                            req,
                            username,
                            displayName,
                            rawRoles,
                            error.message,
                        ),
                    );
                    this.sendInviteForm(req, res, formView, 400);
                }
                else {
                    throw error;
                }
            }
        }
        else {
            res.status(403).send("Forbidden");
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // GET /admin/users/service-accounts/new: render the New Service Account workbench.
    private async newServiceAccountForm(req: Request, res: Response): Promise<void> {
        const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);
        const view: NewAccountFormView = await requestEntityManager.transactional(
            (entityManager: EntityManager) => this.newAccountFormViewOf(
                entityManager,
                req,
                "",
                "",
                [],
                null,
            ),
        );
        this.sendServiceAccountForm(req, res, view, 200);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /admin/users/service-accounts: create a non-interactive service account and assign its initial roles.
    private async createServiceAccount(req: Request, res: Response): Promise<void> {
        const username: string = typeof req.body?.username === "string" ? req.body.username : "";
        const displayName: string = typeof req.body?.displayName === "string" ? req.body.displayName : "";
        const rawRoles: string[] = UsersController.roleNamesIn(req.body?.roleNames);
        const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);

        try {
            const view: UsersDirectoryView = await requestEntityManager.transactional(
                async (entityManager: EntityManager): Promise<UsersDirectoryView> => {
                    const roleNames: string[] = RoleRecord.sanitizeRoleNames(rawRoles);
                    const roles: RoleRecord[] = await RoleRecord.listByNamesOrRefuse(entityManager, roleNames);
                    const accountInput: ServiceAccountInput = {
                        username,
                        displayName,
                    };
                    const serviceAccount: UserRecord = await UserRecord.createServiceAccount(
                        entityManager,
                        accountInput,
                    );
                    await UserRoleRecord.setUserRoles(entityManager, serviceAccount, roles);
                    const notice: string = `Service account "${serviceAccount.username}" was created. Click "Issue key" to mint an API key for it.`;
                    return this.directoryViewOf(entityManager, req, notice, null, null);
                },
            );
            this.sendDirectory(req, res, view, 200);
        }
        catch (error: unknown) {
            if (error instanceof AuthError) {
                const formView: NewAccountFormView = await requestEntityManager.transactional(
                    (entityManager: EntityManager) => this.newAccountFormViewOf(
                        entityManager,
                        req,
                        username,
                        displayName,
                        rawRoles,
                        error.message,
                    ),
                );
                this.sendServiceAccountForm(req, res, formView, 400);
            }
            else {
                throw error;
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // GET /admin/users/:userId(/roles): render the User Access & Role Assignment workbench.
    private async viewUser(req: Request, res: Response): Promise<void> {
        const userId: string = routeParams.routeParam(req, "userId");
        const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);
        const view: UserDetailView | null = await requestEntityManager.transactional(
            (entityManager: EntityManager) => this.userDetailViewOf(entityManager, req, userId, null, null),
        );
        if (view !== null) {
            this.sendUserDetail(req, res, view, 200);
        }
        else {
            res.status(404).send("Unknown user.");
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /admin/users/:userId/roles: update direct role assignments for a user or service account.
    private async updateUserRoles(req: Request, res: Response): Promise<void> {
        const userId: string = routeParams.routeParam(req, "userId");
        const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);
        try {
            const view: UserDetailView = await requestEntityManager.transactional(
                async (entityManager: EntityManager): Promise<UserDetailView> => {
                    const user: UserRecord = await UserRecord.findByIdOrRefuse(entityManager, userId);
                    const rawRoles: string[] = UsersController.roleNamesIn(req.body?.roleNames);
                    const roleNames: string[] = RoleRecord.sanitizeRoleNames(rawRoles);
                    const roles: RoleRecord[] = await RoleRecord.listByNamesOrRefuse(entityManager, roleNames);
                    await UserRoleRecord.setUserRoles(entityManager, user, roles);
                    const updatedView: UserDetailView | null = await this.userDetailViewOf(
                        entityManager,
                        req,
                        user.id,
                        `Updated direct role assignments for "${user.username}".`,
                        null,
                    );
                    if (updatedView === null) {
                        throw new AuthError("not_found", "There is no such user.");
                    }
                    return updatedView;
                },
            );
            this.sendUserDetail(req, res, view, 200);
        }
        catch (error: unknown) {
            if (error instanceof AuthError) {
                const detailView: UserDetailView | null = await requestEntityManager.transactional(
                    (entityManager: EntityManager) => this.userDetailViewOf(
                        entityManager,
                        req,
                        userId,
                        null,
                        error.message,
                    ),
                );
                if (detailView !== null) {
                    this.sendUserDetail(req, res, detailView, 400);
                }
                else {
                    const directoryView: UsersDirectoryView = await requestEntityManager.transactional(
                        (entityManager: EntityManager) => this.directoryViewOf(
                            entityManager,
                            req,
                            null,
                            error.message,
                            null,
                        ),
                    );
                    this.sendDirectory(req, res, directoryView, 400);
                }
            }
            else {
                throw error;
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /admin/users/:userId/disable: disable an account (ending its sessions and blocking all its API keys).
    private async disableUser(req: Request, res: Response): Promise<void> {
        await this.runDirectoryAction(
            req,
            res,
            async (entityManager: EntityManager, currentUser: UserRecord): Promise<DirectoryActionOutcome> => {
                const userId: string = routeParams.routeParam(req, "userId");
                const user: UserRecord = await UserRecord.findByIdOrRefuse(entityManager, userId);
                await user.disable(entityManager, currentUser);
                return {
                    notice: `Disabled account "${user.username}".`,
                    link: null,
                };
            },
        );
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /admin/users/:userId/enable: re-enable a disabled account.
    private async enableUser(req: Request, res: Response): Promise<void> {
        await this.runDirectoryAction(
            req,
            res,
            async (entityManager: EntityManager, currentUser: UserRecord): Promise<DirectoryActionOutcome> => {
                const userId: string = routeParams.routeParam(req, "userId");
                const user: UserRecord = await UserRecord.findByIdOrRefuse(entityManager, userId);
                user.enable(entityManager, currentUser);
                return {
                    notice: `Enabled account "${user.username}".`,
                    link: null,
                };
            },
        );
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /admin/users/:userId/reset: generate a one-time password-reset link for a local user.
    private async resetPasswordLink(req: Request, res: Response): Promise<void> {
        await this.runDirectoryAction(
            req,
            res,
            async (entityManager: EntityManager, currentUser: UserRecord): Promise<DirectoryActionOutcome> => {
                const userId: string = routeParams.routeParam(req, "userId");
                const user: UserRecord = await UserRecord.findByIdOrRefuse(entityManager, userId);
                const link: InviteLink = await this.localAuthentication.resetLink(entityManager, currentUser, userId);
                return {
                    notice: null,
                    link: UsersController.linkView(req, link, user.username),
                };
            },
        );
    }

    // -----------------------------------------------------------------------------------------------------------------
    // run a directory action and read the updated directory in one transaction, rendering after commit.
    private async runDirectoryAction(
        req: Request,
        res: Response,
        action: (entityManager: EntityManager, currentUser: UserRecord) => Promise<DirectoryActionOutcome | null>,
    ): Promise<void> {
        const currentUser: UserRecord | undefined = req.authUser;
        if (currentUser !== undefined) {
            const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);
            try {
                const view: UsersDirectoryView = await requestEntityManager.transactional(
                    async (entityManager: EntityManager): Promise<UsersDirectoryView> => {
                        const outcome: DirectoryActionOutcome | null = await action(entityManager, currentUser);
                        return this.directoryViewOf(
                            entityManager,
                            req,
                            outcome?.notice ?? null,
                            null,
                            outcome?.link ?? null,
                        );
                    },
                );
                this.sendDirectory(req, res, view, 200);
            }
            catch (error: unknown) {
                if (error instanceof AuthError) {
                    const view: UsersDirectoryView = await requestEntityManager.transactional(
                        (entityManager: EntityManager) => this.directoryViewOf(
                            entityManager,
                            req,
                            null,
                            error.message,
                            null,
                        ),
                    );
                    this.sendDirectory(req, res, view, 400);
                }
                else {
                    throw error;
                }
            }
        }
        else {
            res.status(403).send("Forbidden");
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build the /admin/users directory view inside the caller's transaction without N+1 queries.
    private async directoryViewOf(
        entityManager: EntityManager,
        req: Request,
        notice: string | null,
        error: string | null,
        link: LinkView | null,
    ): Promise<UsersDirectoryView> {
        const csrfToken: string = req.loginSession?.csrfToken ?? "";
        const users: UserRecord[] = await UserRecord.listAll(entityManager);
        const userIds: string[] = users.map((user) => user.id);
        const directRolesByUser: Map<string, string[]> = await UserRoleRecord.roleNamesByUsers(entityManager, userIds);
        const withPasswords: Set<string> = await this.localAuthentication.withPasswords(entityManager, userIds);
        const providers: OidcProviderRecord[] = await OidcProviderRecord.listAll(entityManager);
        const providerById: Map<string, OidcProviderRecord> = new Map(
            providers.map((provider) => [provider.id, provider]),
        );
        const providerByIssuer: Map<string, OidcProviderRecord> = new Map(
            providers.map((provider) => [provider.toSettings().issuer, provider]),
        );
        const mappings: RoleMappingRecord[] = await RoleMappingRecord.listAll(entityManager);
        const roleRecords: RoleRecord[] = await RoleRecord.listAll(entityManager);
        const roleNameById: Map<string, string> = new Map(roleRecords.map((role) => [role.id, role.name]));
        const allKeys: ApiKeyRecord[] = await ApiKeyRecord.listAll(entityManager);
        const keyCountByUserId: Map<string, number> = new Map();
        for (const key of allKeys) {
            keyCountByUserId.set(key.userId, (keyCountByUserId.get(key.userId) ?? 0) + 1);
        }

        const rows: UserRowView[] = users.map((user) => {
            const isLocal: boolean = user.issuer === AuthService.LOCAL;
            const isServiceAccount: boolean = user.issuer === AuthService.SERVICE;
            let matchedProvider: OidcProviderRecord | null = null;
            if (user.providerId !== null) {
                matchedProvider = providerById.get(user.providerId) ?? null;
            }
            if (matchedProvider === null) {
                matchedProvider = providerByIssuer.get(user.issuer) ?? null;
            }

            const directRoleNames: string[] = [...(directRolesByUser.get(user.id) ?? [])].sort();
            const oidcRoleSet: Set<string> = new Set();
            let unmappedGroupCount: number = 0;
            const groupNames: string[] = user.providerGroupNames ?? [];
            if (!isLocal && !isServiceAccount) {
                for (const groupName of groupNames) {
                    let mappedForGroup: string[] = [];
                    if (matchedProvider !== null) {
                        const providerId: string = matchedProvider.id;
                        mappedForGroup = mappings
                            .filter((mapping) => mapping.providerId === providerId && mapping.providerGroup === groupName)
                            .map((mapping) => roleNameById.get(mapping.roleId) ?? "")
                            .filter((name) => name !== "");
                    }
                    if (mappedForGroup.length === 0) {
                        unmappedGroupCount += 1;
                    }
                    else {
                        for (const mappedName of mappedForGroup) {
                            oidcRoleSet.add(mappedName);
                        }
                    }
                }
            }
            const oidcRoleNames: string[] = [...oidcRoleSet].sort();
            let kindAttr: string = "oidc";
            if (isServiceAccount) {
                kindAttr = "service";
            }
            else if (isLocal) {
                kindAttr = "local";
            }

            return {
                id: user.id,
                username: user.username,
                displayName: user.displayName,
                issuer: user.issuer,
                providerName: matchedProvider?.name ?? null,
                kindAttr,
                statusAttr: user.isDisabled ? "disabled" : "active",
                isLocal,
                isServiceAccount,
                isDisabled: user.isDisabled,
                hasPassword: withPasswords.has(user.id),
                oidcRoleNames,
                directRoleNames,
                hasAnyRoles: oidcRoleNames.length > 0 || directRoleNames.length > 0,
                unmappedGroupCount,
                hasUnmappedGroups: unmappedGroupCount > 0,
                keyCount: keyCountByUserId.get(user.id) ?? 0,
                lastLogin: timeViewModule.formatTime(user.lastLoginAt),
                csrfToken,
            };
        });

        const result: UsersDirectoryView = {
            users: rows,
            csrfToken,
            notice,
            error,
            link,
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build the grouped-checkbox form view for Invite Local User and New Service Account.
    private async newAccountFormViewOf(
        entityManager: EntityManager,
        req: Request,
        username: string,
        displayName: string,
        selectedRoleNames: string[],
        error: string | null,
    ): Promise<NewAccountFormView> {
        const roles: RoleView[] = await this.roleService.list(entityManager);
        const selectedSet: Set<string> = new Set(selectedRoleNames);
        const toCheckbox: (role: RoleView) => RoleCheckboxView = (role: RoleView) => ({
            name: role.name,
            description: role.description,
            isChecked: selectedSet.has(role.name),
            isViaOidc: false,
        });
        const customRoles: RoleCheckboxView[] = roles.filter((role) => !role.isGenerated).map(toCheckbox);
        const generatedRoles: RoleCheckboxView[] = roles.filter((role) => role.isGenerated).map(toCheckbox);
        const result: NewAccountFormView = {
            username,
            displayName,
            customRoles,
            generatedRoles,
            hasGeneratedRoles: generatedRoles.length > 0,
            csrfToken: req.loginSession?.csrfToken ?? "",
            error,
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build the User Access & Role Assignment detail view inside the caller's transaction.
    private async userDetailViewOf(
        entityManager: EntityManager,
        req: Request,
        userId: string,
        notice: string | null,
        error: string | null,
    ): Promise<UserDetailView | null> {
        let result: UserDetailView | null = null;
        const user: UserRecord | null = await UserRecord.findById(entityManager, userId);
        if (user !== null) {
            const roles: RoleView[] = await this.roleService.list(entityManager);
            const rulesView: RulesView = await this.ruleService.view(entityManager);
            const directRoleNames: string[] = await UserRoleRecord.roleNamesByUser(entityManager, user.id);
            const directSet: Set<string> = new Set(directRoleNames);
            const providers: OidcProviderRecord[] = await OidcProviderRecord.listAll(entityManager);
            const providerById: Map<string, OidcProviderRecord> = new Map(
                providers.map((provider) => [provider.id, provider]),
            );
            const providerByIssuer: Map<string, OidcProviderRecord> = new Map(
                providers.map((provider) => [provider.toSettings().issuer, provider]),
            );
            let matchedProvider: OidcProviderRecord | null = null;
            if (user.providerId !== null) {
                matchedProvider = providerById.get(user.providerId) ?? null;
            }
            if (matchedProvider === null) {
                matchedProvider = providerByIssuer.get(user.issuer) ?? null;
            }
            const mappings: RoleMappingRecord[] = await RoleMappingRecord.listAll(entityManager);
            const roleRecords: RoleRecord[] = await RoleRecord.listAll(entityManager);
            const roleNameById: Map<string, string> = new Map(roleRecords.map((role) => [role.id, role.name]));

            const oidcRoleSet: Set<string> = new Set();
            const groupNames: string[] = user.providerGroupNames ?? [];
            const oidcGroups: OidcGroupTraceView[] = groupNames.map((groupName) => {
                let mappedRoles: string[] = [];
                if (matchedProvider !== null) {
                    const providerId: string = matchedProvider.id;
                    mappedRoles = mappings
                        .filter((mapping) => mapping.providerId === providerId && mapping.providerGroup === groupName)
                        .map((mapping) => roleNameById.get(mapping.roleId) ?? "")
                        .filter((name) => name !== "")
                        .sort();
                }
                for (const roleName of mappedRoles) {
                    oidcRoleSet.add(roleName);
                }
                return {
                    groupName,
                    mappedRoles,
                    isMapped: mappedRoles.length > 0,
                };
            });

            const toCheckbox: (role: RoleView) => RoleCheckboxView = (role: RoleView) => ({
                name: role.name,
                description: role.description,
                isChecked: directSet.has(role.name),
                isViaOidc: oidcRoleSet.has(role.name),
            });
            const customRoles: RoleCheckboxView[] = roles.filter((role) => !role.isGenerated).map(toCheckbox);
            const generatedRoles: RoleCheckboxView[] = roles.filter((role) => role.isGenerated).map(toCheckbox);

            const allEffectiveNames: string[] = [...new Set([...oidcRoleSet, ...directSet])].sort();
            const roleByName: Map<string, RoleView> = new Map(roles.map((role) => [role.name, role]));
            const effectiveRoles: EffectiveRoleTraceView[] = allEffectiveNames.map((roleName) => {
                const isDirect: boolean = directSet.has(roleName);
                const isOidc: boolean = oidcRoleSet.has(roleName);
                let sourceLabel: string = "direct";
                if (isDirect && isOidc) {
                    sourceLabel = "OIDC + direct";
                }
                else if (isOidc) {
                    sourceLabel = "via OIDC";
                }

                let grantsSummary: string = "no permission rules";
                const roleInfo: RoleView | undefined = roleByName.get(roleName);
                if (roleName === RoleRecord.ADMINISTRATORS) {
                    grantsSummary = "server administration (browser UI only; does not grant publishing)";
                }
                else if (roleInfo?.isGenerated === true) {
                    grantsSummary = roleInfo.description;
                }
                else {
                    const matchingGrants: string[] = rulesView.rules
                        .filter((rule) => rule.roleName === roleName)
                        .flatMap((rule) => rule.grants);
                    if (matchingGrants.length > 0) {
                        grantsSummary = matchingGrants.join("; ");
                    }
                }
                return {
                    roleName,
                    sourceLabel,
                    grantsSummary,
                };
            });

            const userKeys: ApiKeyRecord[] = await ApiKeyRecord.listByUser(entityManager, user.id);
            const isLocal: boolean = user.issuer === AuthService.LOCAL;
            const isServiceAccount: boolean = user.issuer === AuthService.SERVICE;
            const isOidc: boolean = !isLocal && !isServiceAccount;
            const canIssueKeyForUser: boolean = isServiceAccount || user.id === req.authUser?.id;

            result = {
                id: user.id,
                username: user.username,
                displayName: user.displayName,
                email: user.email ?? "—",
                issuer: user.issuer,
                providerName: matchedProvider?.name ?? null,
                isLocal,
                isServiceAccount,
                isOidc,
                isDisabled: user.isDisabled,
                customRoles,
                generatedRoles,
                hasGeneratedRoles: generatedRoles.length > 0,
                oidcGroups,
                hasOidcGroups: oidcGroups.length > 0,
                effectiveRoles,
                hasEffectiveRoles: effectiveRoles.length > 0,
                keys: userKeys.map((key) => ({
                    id: key.id,
                    name: key.name,
                    prefix: key.prefix,
                    isReadOnly: key.isReadOnly,
                    lastUsed: timeViewModule.formatTime(key.lastUsedAt),
                })),
                hasKeys: userKeys.length > 0,
                canIssueKeyForUser,
                csrfToken: req.loginSession?.csrfToken ?? "",
                notice,
                error,
            };
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // render the /admin/users directory page inside the shared shell.
    private sendDirectory(req: Request, res: Response, view: UsersDirectoryView, status: number): void {
        res.status(status).type("html").send(this.pageRenderer.page({
            title: "Users",
            content: this.directoryTemplate.render(view),
            actor: req.auth,
            current: {moduleName: "admin-users"},
            breadcrumbs: [{label: "Users"}],
        }));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // render the Invite Local User workbench inside the shared shell.
    private sendInviteForm(req: Request, res: Response, view: NewAccountFormView, status: number): void {
        res.status(status).type("html").send(this.pageRenderer.page({
            title: "Invite local user",
            content: this.inviteTemplate.render(view),
            actor: req.auth,
            current: {moduleName: "admin-users"},
            breadcrumbs: [
                {
                    label: "Users",
                    url: "/admin/users",
                },
                {label: "Invite local user"},
            ],
        }));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // render the New Service Account workbench inside the shared shell.
    private sendServiceAccountForm(req: Request, res: Response, view: NewAccountFormView, status: number): void {
        res.status(status).type("html").send(this.pageRenderer.page({
            title: "New service account",
            content: this.serviceAccountTemplate.render(view),
            actor: req.auth,
            current: {moduleName: "admin-users"},
            breadcrumbs: [
                {
                    label: "Users",
                    url: "/admin/users",
                },
                {label: "New service account"},
            ],
        }));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // render the User Access & Role Assignment detail page inside the shared shell.
    private sendUserDetail(req: Request, res: Response, view: UserDetailView, status: number): void {
        res.status(status).type("html").send(this.pageRenderer.page({
            title: `User — ${view.displayName}`,
            content: this.detailTemplate.render(view),
            actor: req.auth,
            current: {moduleName: "admin-users"},
            breadcrumbs: [
                {
                    label: "Users",
                    url: "/admin/users",
                },
                {label: view.displayName},
            ],
        }));
    }
}
