// serves /account/keys and the two-column New API Key workbench at /account/keys/new: signed-in users create and revoke
// multiple named API keys (with optional expiration and optional read-only ceiling), while administrators also view all
// keys on the server and issue keys for non-interactive service accounts.

import * as express from "express";
import type {Request, Response} from "express";
import type {EntityManager} from "@mikro-orm/sql";
import * as requestEntityManagers from "@quantgebra/auth-http/RequestEntityManagers.js";
import * as requestOrigin from "@quantgebra/auth-http/RequestOrigin.js";
import {AuthError} from "@quantgebra/auth/AuthError.js";
import type {ApiKeyRequest, NewApiKey} from "@quantgebra/auth/apikey/ApiKeyAuthentication.js";
import {ApiKeyRecord} from "@quantgebra/auth/apikey/ApiKeyRecord.js";
import {UserRecord} from "@quantgebra/auth/UserRecord.js";
import type {ServiceAccountInput} from "@quantgebra/auth/UserRecord.js";
import {RoleRecord} from "@quantgebra/rbac/RoleRecord.js";
import {UserRoleRecord} from "@quantgebra/rbac/UserRoleRecord.js";
import type {ApiKeyService} from "@/core/auth/api-key-service";
import {GrantRule} from "@/core/auth/grant-rule";
import type {GrantRuleJsonType} from "@/core/auth/grant-rule";
import {GrantRuleRecord} from "@/core/auth/persistence/grant-rule-record";
import {Permissions} from "@/core/auth/permissions";
import type {ResolvedRoleAccess} from "@/core/auth/permissions";
import type {PageRenderer, PageTemplate} from "@/http/pages/page-renderer";
import * as timeViewModule from "@/http/pages/time-view";
import type {TimeView} from "@/http/pages/time-view";
import * as routeParams from "@/http/route-params";
import type {SkillsArchive} from "@/http/skills/skills-archive";
import {SkillsController} from "@/http/skills/skills-controller";

// =====================================================================================================================
// one API key row in the inventory tables: never its secret, only its prefix, owner, effective access, and timestamps.
type KeyRowView = {
    id: string;
    prefix: string;
    name: string;
    ownerName: string;
    ownerUsername: string;
    isOwnerServiceAccount: boolean;
    ownerKindAttr: string;
    statusAttr: string;
    isReadOnly: boolean;
    ownerRoleNames: string[];
    hasOwnerRoles: boolean;
    created: TimeView | null;
    expires: TimeView | null;
    isExpired: boolean;
    lastUsed: TimeView | null;
    csrfToken: string;
};

// =====================================================================================================================
// one selectable owner card on /account/keys/new (the signed-in user, plus active service accounts for administrators).
type OwnerCardView = {
    id: string;
    displayName: string;
    username: string;
    kindBadge: string;
    rolesSummary: string;
    publishPathsSummary: string;
    canPublish: boolean;
    canAdmin: boolean;
    isSelected: boolean;
};

// =====================================================================================================================
// a newly created API key revealed once right after minting.
type NewKeyView = {
    name: string;
    token: string;
    isReadOnly: boolean;
    installCommand: string;
};

// =====================================================================================================================
// view model for the /account/keys inventory page.
type KeysInventoryView = {
    isAdministrator: boolean;
    ownKeys: KeyRowView[];
    hasOwnKeys: boolean;
    allKeys: KeyRowView[];
    hasAllKeys: boolean;
    newKey: NewKeyView | null;
    address: string;
    csrfToken: string;
    error: string | null;
};

// =====================================================================================================================
// view model for the two-column /account/keys/new workbench.
type NewKeyFormView = {
    isAdministrator: boolean;
    name: string;
    expiresInDaysText: string;
    isReadOnly: boolean;
    owners: OwnerCardView[];
    address: string;
    csrfToken: string;
    error: string | null;
};

// =====================================================================================================================
// serves /account/keys, /account/keys/new, key creation, revocation, and service-account creation.
export class ApiKeysController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // build the one-line command that saves a minted key to ~/.config/packrat/credentials.env with 0600 permissions.
    private static installCommandFor(token: string): string {
        const result: string = "mkdir -p ~/.config/packrat && install -m 600 /dev/null "
            + `~/.config/packrat/credentials.env && printf 'PACKRAT_API_KEY=%s\\n' '${token}' `
            + "> ~/.config/packrat/credentials.env";
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // parse the optional day count from a form input; empty means non-expiring.
    private static daysIn(text: string): number | null {
        let result: number | null = null;
        if (text !== "") {
            result = Number(text);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // extract role names from a single form string or checkbox array.
    private static roleNamesIn(value: unknown): string[] {
        let rawItems: string[];
        if (Array.isArray(value)) {
            rawItems = value.map((item) => String(item));
        }
        else {
            rawItems = [String(value ?? "")];
        }
        const result: string[] = rawItems
            .flatMap((entry) => entry.split(/[\s,]+/))
            .filter((name) => name !== "");
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // format one key row for the personal or server-wide inventory table.
    private static rowOf(
        key: ApiKeyRecord,
        owner: UserRecord | null,
        ownerRoleNames: string[],
        now: Date,
        csrfToken: string,
    ): KeyRowView {
        const isOwnerServiceAccount: boolean = owner?.issuer === UserRecord.SERVICE_ISSUER;
        const isExpired: boolean = key.isExpired(now);
        const result: KeyRowView = {
            id: key.id,
            prefix: key.prefix,
            name: key.name,
            ownerName: owner?.displayName ?? "unknown user",
            ownerUsername: owner?.username ?? "",
            isOwnerServiceAccount,
            ownerKindAttr: isOwnerServiceAccount ? "service" : "personal",
            statusAttr: isExpired ? "expired" : "active",
            isReadOnly: key.isReadOnly,
            ownerRoleNames,
            hasOwnerRoles: ownerRoleNames.length > 0,
            created: timeViewModule.formatTime(key.createdAt),
            expires: timeViewModule.formatTime(key.expiresAt),
            isExpired,
            lastUsed: timeViewModule.formatTime(key.lastUsedAt),
            csrfToken,
        };
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // creates and revokes API keys.
    private readonly apiKeyService: ApiKeyService;
    // shipped agent skills archive offered for download from /account/keys/skills.tar.gz.
    private readonly skillsArchive: SkillsArchive;
    // renders templates inside PackRat's shared shell.
    private readonly pageRenderer: PageRenderer;
    // inventory and new-key workbench templates.
    private readonly inventoryTemplate: PageTemplate<KeysInventoryView>;
    private readonly newKeyTemplate: PageTemplate<NewKeyFormView>;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(apiKeyService: ApiKeyService, skillsArchive: SkillsArchive, pageRenderer: PageRenderer) {
        this.apiKeyService = apiKeyService;
        this.skillsArchive = skillsArchive;
        this.pageRenderer = pageRenderer;
        this.inventoryTemplate = pageRenderer.template<KeysInventoryView>("auth/account-keys.html");
        this.newKeyTemplate = pageRenderer.template<NewKeyFormView>("auth/account-key-new.html");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // connect the /account/keys routes and return the Express router.
    public createRouter(): express.Router {
        const result: express.Router = express.Router();
        result.get("/account/keys", this.index.bind(this));
        result.get("/account/keys/new", this.newKeyForm.bind(this));
        result.get("/account/keys/skills.tar.gz", this.downloadSkills.bind(this));
        result.post("/account/keys", this.create.bind(this));
        result.post("/account/keys/service-accounts", this.createServiceAccount.bind(this));
        result.post("/account/keys/:keyId/revoke", this.revoke.bind(this));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // GET /account/keys: render the signed-in user's keys and (for administrators) every key on the server.
    private async index(req: Request, res: Response): Promise<void> {
        await this.runInventoryAction(req, res, async () => null);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // GET /account/keys/new: render the two-column New API Key workbench.
    private async newKeyForm(req: Request, res: Response): Promise<void> {
        const currentUser: UserRecord | undefined = req.authUser;
        if (currentUser !== undefined) {
            const requestedUserId: string = typeof req.query.userId === "string" && req.query.userId.trim() !== ""
                ? req.query.userId.trim()
                : currentUser.id;
            const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);
            const view: NewKeyFormView = await requestEntityManager.transactional(
                (entityManager: EntityManager) => this.newKeyFormViewOf(
                    entityManager,
                    req,
                    currentUser,
                    "",
                    "90",
                    requestedUserId,
                    false,
                    null,
                ),
            );
            this.sendNewKeyForm(req, res, view, 200);
        }
        else {
            res.status(403).send("Forbidden");
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // GET /account/keys/skills.tar.gz: download the shipped agent skills archive for a signed-in browser user.
    private downloadSkills(_req: Request, res: Response): void {
        SkillsController.sendArchive(res, this.skillsArchive);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /account/keys: mint a personal or service-account key and reveal its secret once.
    private async create(req: Request, res: Response): Promise<void> {
        const currentUser: UserRecord | undefined = req.authUser;
        if (currentUser !== undefined) {
            const isAdministrator: boolean = req.auth?.isAdmin === true;
            const rawName: string = typeof req.body?.name === "string" ? req.body.name : "";
            const rawDays: string = typeof req.body?.expiresInDays === "string" ? req.body.expiresInDays.trim() : "";
            const chosenUserId: string = typeof req.body?.userId === "string" ? req.body.userId.trim() : "";
            const isReadOnly: boolean = req.body?.ceiling === "readonly" || req.body?.isReadOnly === "on";
            const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);

            try {
                const view: KeysInventoryView = await requestEntityManager.transactional(
                    async (entityManager: EntityManager): Promise<KeysInventoryView> => {
                        let owner: UserRecord = currentUser;
                        if (chosenUserId !== "") {
                            owner = await UserRecord.findByIdOrRefuse(entityManager, chosenUserId);
                        }
                        const keyRequest: ApiKeyRequest = {
                            name: rawName,
                            expiresInDays: ApiKeysController.daysIn(rawDays),
                            isReadOnly,
                        };
                        const newApiKey: NewApiKey = this.apiKeyService.createKey(
                            entityManager,
                            currentUser,
                            owner,
                            isAdministrator,
                            keyRequest,
                        );
                        const newKeyView: NewKeyView = {
                            name: newApiKey.key.name,
                            token: newApiKey.token,
                            isReadOnly: newApiKey.key.isReadOnly,
                            installCommand: ApiKeysController.installCommandFor(newApiKey.token),
                        };
                        return this.inventoryViewOf(entityManager, req, currentUser, null, newKeyView);
                    },
                );
                this.sendInventory(req, res, view, 200);
            }
            catch (error: unknown) {
                if (error instanceof AuthError) {
                    const selectedId: string = chosenUserId !== "" ? chosenUserId : currentUser.id;
                    const formView: NewKeyFormView = await requestEntityManager.transactional(
                        (entityManager: EntityManager) => this.newKeyFormViewOf(
                            entityManager,
                            req,
                            currentUser,
                            rawName,
                            rawDays,
                            selectedId,
                            isReadOnly,
                            error.message,
                        ),
                    );
                    this.sendNewKeyForm(req, res, formView, 400);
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
    // POST /account/keys/service-accounts: create a service account with optional initial roles.
    private async createServiceAccount(req: Request, res: Response): Promise<void> {
        await this.runInventoryAction(req, res, async (entityManager: EntityManager): Promise<NewKeyView | null> => {
            const isAdministrator: boolean = req.auth?.isAdmin === true;
            if (!isAdministrator) {
                throw new AuthError("forbidden", "Only administrators may create service accounts.");
            }
            const rawRoles: string[] = ApiKeysController.roleNamesIn(req.body?.roleNames);
            const roleNames: string[] = RoleRecord.sanitizeRoleNames(rawRoles);
            const roles: RoleRecord[] = await RoleRecord.listByNamesOrRefuse(entityManager, roleNames);
            const accountInput: ServiceAccountInput = {
                username: typeof req.body?.username === "string" ? req.body.username : "",
                displayName: typeof req.body?.displayName === "string" ? req.body.displayName : "",
            };
            const serviceAccount: UserRecord = await UserRecord.createServiceAccount(entityManager, accountInput);
            await UserRoleRecord.setUserRoles(entityManager, serviceAccount, roles);
            return null;
        });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /account/keys/:keyId/revoke: revoke an API key.
    private async revoke(req: Request, res: Response): Promise<void> {
        await this.runInventoryAction(
            req,
            res,
            async (entityManager: EntityManager, currentUser: UserRecord): Promise<NewKeyView | null> => {
                const keyId: string = routeParams.routeParam(req, "keyId");
                const isAdministrator: boolean = req.auth?.isAdmin === true;
                await this.apiKeyService.revokeKey(entityManager, currentUser, isAdministrator, keyId);
                return null;
            },
        );
    }

    // -----------------------------------------------------------------------------------------------------------------
    // run an inventory mutation and read the updated inventory in one transaction, rendering after commit.
    private async runInventoryAction(
        req: Request,
        res: Response,
        action: (entityManager: EntityManager, currentUser: UserRecord) => Promise<NewKeyView | null>,
    ): Promise<void> {
        const currentUser: UserRecord | undefined = req.authUser;
        if (currentUser !== undefined) {
            const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);
            try {
                const view: KeysInventoryView = await requestEntityManager.transactional(
                    async (entityManager: EntityManager): Promise<KeysInventoryView> => {
                        const newKey: NewKeyView | null = await action(entityManager, currentUser);
                        return this.inventoryViewOf(entityManager, req, currentUser, null, newKey);
                    },
                );
                this.sendInventory(req, res, view, 200);
            }
            catch (error: unknown) {
                if (error instanceof AuthError) {
                    const view: KeysInventoryView = await requestEntityManager.transactional(
                        (entityManager: EntityManager) => this.inventoryViewOf(
                            entityManager,
                            req,
                            currentUser,
                            error.message,
                            null,
                        ),
                    );
                    this.sendInventory(req, res, view, 400);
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
    // build the /account/keys inventory view inside the caller's transaction with batch queries (no N+1).
    private async inventoryViewOf(
        entityManager: EntityManager,
        req: Request,
        currentUser: UserRecord,
        error: string | null,
        newKey: NewKeyView | null,
    ): Promise<KeysInventoryView> {
        const csrfToken: string = req.loginSession?.csrfToken ?? "";
        const isAdministrator: boolean = req.auth?.isAdmin === true;
        const ownKeys: ApiKeyRecord[] = await ApiKeyRecord.listByUser(entityManager, currentUser.id);
        let allKeys: ApiKeyRecord[] = [];
        if (isAdministrator) {
            allKeys = await ApiKeyRecord.listAll(entityManager);
        }

        const listedKeys: ApiKeyRecord[] = isAdministrator ? allKeys : ownKeys;
        const listedOwnerIds: string[] = listedKeys.map((key) => key.userId);
        const keyOwners: Map<string, UserRecord> = await UserRecord.listByIds(entityManager, listedOwnerIds);
        const distinctOwners: UserRecord[] = [...keyOwners.values()];
        const ownerRolesByUserId: Map<string, string[]> = await Permissions.roleNamesByUsers(
            entityManager,
            distinctOwners,
        );

        const now: Date = new Date();
        const ownRows: KeyRowView[] = ownKeys.map((key) => ApiKeysController.rowOf(
            key,
            keyOwners.get(key.userId) ?? null,
            ownerRolesByUserId.get(key.userId) ?? [],
            now,
            csrfToken,
        ));
        const allRows: KeyRowView[] = allKeys.map((key) => ApiKeysController.rowOf(
            key,
            keyOwners.get(key.userId) ?? null,
            ownerRolesByUserId.get(key.userId) ?? [],
            now,
            csrfToken,
        ));
        const result: KeysInventoryView = {
            isAdministrator,
            ownKeys: ownRows,
            hasOwnKeys: ownRows.length > 0,
            allKeys: allRows,
            hasAllKeys: allRows.length > 0,
            newKey,
            address: requestOrigin.originOf(req),
            csrfToken,
            error,
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build the /account/keys/new workbench view inside the caller's transaction with batch queries (no N+1).
    private async newKeyFormViewOf(
        entityManager: EntityManager,
        req: Request,
        currentUser: UserRecord,
        name: string,
        expiresInDaysText: string,
        selectedUserId: string,
        isReadOnly: boolean,
        error: string | null,
    ): Promise<NewKeyFormView> {
        const isAdministrator: boolean = req.auth?.isAdmin === true;
        const candidateUsers: UserRecord[] = [currentUser];
        if (isAdministrator) {
            const allUsers: UserRecord[] = await UserRecord.listAll(entityManager);
            for (const candidate of allUsers) {
                const isActiveServiceAccount: boolean = candidate.issuer === UserRecord.SERVICE_ISSUER
                    && !candidate.isDisabled;
                if (isActiveServiceAccount) {
                    candidateUsers.push(candidate);
                }
            }
        }

        const hasMatchingSelection: boolean = candidateUsers.some((candidate) => candidate.id === selectedUserId);
        const effectiveSelectedId: string = hasMatchingSelection ? selectedUserId : currentUser.id;
        const roleNamesByUser: Map<string, string[]> = await Permissions.roleNamesByUsers(
            entityManager,
            candidateUsers,
        );
        const ruleJsons: GrantRuleJsonType[] = await GrantRuleRecord.listRules(entityManager);
        const rules: GrantRule[] = ruleJsons.map((item) => GrantRule.fromJson(item));
        const allRoles: RoleRecord[] = await RoleRecord.listAll(entityManager);
        const generatedList: RoleRecord[] = allRoles.filter((role) => role.isGenerated());
        const generatedByName: Map<string, RoleRecord> = new Map(generatedList.map((role) => [role.name, role]));

        const owners: OwnerCardView[] = candidateUsers.map((candidate) => {
            const roleNames: string[] = roleNamesByUser.get(candidate.id) ?? [];
            const access: ResolvedRoleAccess = Permissions.resolveFromLoaded(roleNames, rules, generatedByName);
            const isServiceAccount: boolean = candidate.issuer === UserRecord.SERVICE_ISSUER;
            let kindBadge: string = "local";
            if (isServiceAccount) {
                kindBadge = "service account";
            }
            else if (candidate.issuer !== UserRecord.LOCAL_ISSUER) {
                kindBadge = "OIDC";
            }
            const displayName: string = candidate.id === currentUser.id
                ? `Myself (${candidate.username})`
                : candidate.displayName;
            const rolesSummary: string = roleNames.length > 0 ? roleNames.join(", ") : "no publish roles";
            const publishPathsSummary: string = access.repositoryPaths.includes("/")
                ? "all repositories (/)"
                : access.repositoryPaths.join(", ");
            return {
                id: candidate.id,
                displayName,
                username: candidate.username,
                kindBadge,
                rolesSummary,
                publishPathsSummary,
                canPublish: access.repositoryPaths.length > 0,
                canAdmin: access.isAdmin,
                isSelected: candidate.id === effectiveSelectedId,
            };
        });

        const result: NewKeyFormView = {
            isAdministrator,
            name,
            expiresInDaysText,
            isReadOnly,
            owners,
            address: requestOrigin.originOf(req),
            csrfToken: req.loginSession?.csrfToken ?? "",
            error,
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // render the /account/keys inventory page inside the shared shell.
    private sendInventory(req: Request, res: Response, view: KeysInventoryView, status: number): void {
        res.status(status).type("html").send(this.pageRenderer.page({
            title: "API keys",
            content: this.inventoryTemplate.render(view),
            actor: req.auth,
            current: {moduleName: "account-keys"},
            breadcrumbs: [{label: "API keys"}],
        }));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // render the /account/keys/new workbench inside the shared shell.
    private sendNewKeyForm(req: Request, res: Response, view: NewKeyFormView, status: number): void {
        res.status(status).type("html").send(this.pageRenderer.page({
            title: "New API key",
            content: this.newKeyTemplate.render(view),
            actor: req.auth,
            current: {moduleName: "account-keys"},
            breadcrumbs: [
                {
                    label: "API keys",
                    url: "/account/keys",
                },
                {label: "New API key"},
            ],
        }));
    }
}
