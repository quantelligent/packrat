// serves /admin/roles, /admin/roles/new, and /admin/roles/rules/new: administrators manage custom roles, inspect
// server-made publish:* repository roles, attach repository or package-prefix permission rules, and map OIDC provider
// groups to PackRat roles.

import * as express from "express";
import type {Request, Response} from "express";
import type {EntityManager} from "@mikro-orm/sql";
import * as requestEntityManagers from "@quantgebra/barnowl-http/RequestEntityManagers.js";
import {AuthError} from "@quantgebra/barnowl-auth/AuthError.js";
import {OidcProviderRecord} from "@quantgebra/barnowl-auth/oidc/OidcProviderRecord.js";
import {RoleRecord} from "@quantgebra/barnowl-rbac/RoleRecord.js";
import type {MappingInput, ProviderGroupView, RoleService, RoleView} from "@quantgebra/barnowl-rbac/RoleService.js";
import type {RuleInput, RuleService, RulesView, RuleView} from "@/core/auth/rule-service";
import type {PageRenderer, PageTemplate} from "@/http/pages/page-renderer";
import * as timeViewModule from "@/http/pages/time-view";
import type {TimeView} from "@/http/pages/time-view";
import * as routeParams from "@/http/route-params";

// =====================================================================================================================
// one OIDC provider group mapping displayed on a role row.
type MappedFromRowView = {
    providerName: string;
    providerGroup: string;
    roleName: string;
    csrfToken: string;
};

// =====================================================================================================================
// one permission rule displayed on a custom role row, with its index for removal.
type RoleGrantRuleRowView = {
    index: number;
    summary: string;
    csrfToken: string;
};

// =====================================================================================================================
// one role row in the custom or server-made tables on /admin/roles.
type RoleRowView = {
    name: string;
    description: string;
    isAdministrators: boolean;
    memberCount: number;
    ruleCount: number;
    grantRules: RoleGrantRuleRowView[];
    hasGrantRules: boolean;
    mappedFrom: MappedFromRowView[];
    hasMappings: boolean;
    isRemovable: boolean;
    csrfToken: string;
};

// =====================================================================================================================
// one observed OIDC provider group row in the Seen OIDC Provider Groups inbox.
type ProviderGroupRowView = {
    providerName: string;
    name: string;
    lastSeen: TimeView | null;
    mappedRoleNames: string[];
    isMapped: boolean;
    statusAttr: string;
    roleNames: string[];
    csrfToken: string;
};

// =====================================================================================================================
// view model for the /admin/roles hub.
type RolesHubView = {
    roles: RoleRowView[];
    hasRoles: boolean;
    generatedRoles: RoleRowView[];
    generatedRoleCount: number;
    hasGeneratedRoles: boolean;
    providerGroups: ProviderGroupRowView[];
    hasProviderGroups: boolean;
    unmappedGroupCount: number;
    hasUnmappedGroups: boolean;
    hasProviders: boolean;
    providerNames: string[];
    roleNames: string[];
    csrfToken: string;
    notice: string | null;
    error: string | null;
};

// =====================================================================================================================
// view model for /admin/roles/new.
type NewRoleFormView = {
    name: string;
    description: string;
    generatedRoleCount: number;
    csrfToken: string;
    error: string | null;
};

// =====================================================================================================================
// one selectable custom role option on /admin/roles/rules/new.
type RuleRoleChoiceView = {
    name: string;
    isSelected: boolean;
};

// =====================================================================================================================
// view model for /admin/roles/rules/new.
type NewRuleFormView = RulesView & {
    roleChoices: RuleRoleChoiceView[];
    hasSelectableRoles: boolean;
    csrfToken: string;
    error: string | null;
};

// =====================================================================================================================
// serves /admin/roles and its role-creation, permission-rule, and OIDC group-mapping actions.
export class RolesController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // extract a provider-group mapping input from a submitted form body.
    private static mappingIn(req: Request): MappingInput {
        return {
            providerName: typeof req.body?.providerName === "string" ? req.body.providerName : "",
            providerGroup: typeof req.body?.providerGroup === "string" ? req.body.providerGroup : "",
            roleName: typeof req.body?.roleName === "string" ? req.body.roleName : "",
        };
    }

    // -----------------------------------------------------------------------------------------------------------------
    // format a role record together with its permission rules and OIDC group mappings.
    private static rowOf(role: RoleView, rules: RuleView[], csrfToken: string): RoleRowView {
        const isAdministrators: boolean = role.name === RoleRecord.ADMINISTRATORS;
        const matchingRules: RuleView[] = rules.filter((rule) => rule.roleName === role.name);
        const grantRules: RoleGrantRuleRowView[] = matchingRules.map((rule) => ({
            index: rule.index,
            summary: rule.grants.join(", "),
            csrfToken,
        }));
        const mappedFrom: MappedFromRowView[] = role.mappedFrom.map((from) => ({
            providerName: from.providerName,
            providerGroup: from.providerGroup,
            roleName: role.name,
            csrfToken,
        }));
        const isRemovable: boolean = !isAdministrators
            && role.memberCount === 0
            && role.ruleCount === 0
            && role.mappedFrom.length === 0;
        return {
            name: role.name,
            description: role.description,
            isAdministrators,
            memberCount: role.memberCount,
            ruleCount: role.ruleCount,
            grantRules,
            hasGrantRules: grantRules.length > 0,
            mappedFrom,
            hasMappings: mappedFrom.length > 0,
            isRemovable,
            csrfToken,
        };
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // RBAC roles and provider-group mappings.
    private readonly roleService: RoleService;
    // custom permission rules.
    private readonly ruleService: RuleService;
    // renders templates inside PackRat's shared shell.
    private readonly pageRenderer: PageRenderer;
    // compiled Mustache templates.
    private readonly hubTemplate: PageTemplate<RolesHubView>;
    private readonly newRoleTemplate: PageTemplate<NewRoleFormView>;
    private readonly newRuleTemplate: PageTemplate<NewRuleFormView>;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(roleService: RoleService, ruleService: RuleService, pageRenderer: PageRenderer) {
        this.roleService = roleService;
        this.ruleService = ruleService;
        this.pageRenderer = pageRenderer;
        this.hubTemplate = pageRenderer.template<RolesHubView>("auth/roles.html");
        this.newRoleTemplate = pageRenderer.template<NewRoleFormView>("auth/role-new.html");
        this.newRuleTemplate = pageRenderer.template<NewRuleFormView>("auth/role-rule-new.html");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // connect all /admin/roles routes and return the Express router.
    public createRouter(): express.Router {
        const result: express.Router = express.Router();
        result.get("/", this.index.bind(this));
        result.get("/new", this.newRoleForm.bind(this));
        result.get("/rules/new", this.newRuleForm.bind(this));
        result.post("/", this.createRole.bind(this));
        result.post("/description", this.updateDescription.bind(this));
        result.post("/remove", this.removeRole.bind(this));
        result.post("/map", this.mapGroup.bind(this));
        result.post("/unmap", this.unmapGroup.bind(this));
        result.post("/rules", this.addRule.bind(this));
        result.post("/rules/:index/delete", this.removeRule.bind(this));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // GET /admin/roles: render the unified Roles, Permission Rules, and Seen OIDC Groups hub.
    private async index(req: Request, res: Response): Promise<void> {
        await this.runHubAction(req, res, async () => null);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // GET /admin/roles/new: render the Add Role workbench.
    private async newRoleForm(req: Request, res: Response): Promise<void> {
        const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);
        const roles: RoleView[] = await requestEntityManager.transactional(
            (entityManager: EntityManager) => this.roleService.list(entityManager),
        );
        const generatedRoles: RoleView[] = roles.filter((role) => role.isGenerated);
        const view: NewRoleFormView = {
            name: "",
            description: "",
            generatedRoleCount: generatedRoles.length,
            csrfToken: req.loginSession?.csrfToken ?? "",
            error: null,
        };
        this.sendNewRoleForm(req, res, view, 200);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // GET /admin/roles/rules/new: render the Add Permission Rule workbench.
    private async newRuleForm(req: Request, res: Response): Promise<void> {
        const requestedRole: string = typeof req.query.role === "string" ? req.query.role.trim() : "";
        const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);
        const view: NewRuleFormView = await requestEntityManager.transactional(
            (entityManager: EntityManager) => this.newRuleFormViewOf(entityManager, req, requestedRole, null),
        );
        this.sendNewRuleForm(req, res, view, 200);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /admin/roles: create a custom role.
    private async createRole(req: Request, res: Response): Promise<void> {
        const name: string = typeof req.body?.name === "string" ? req.body.name : "";
        const description: string = typeof req.body?.description === "string" ? req.body.description : "";
        const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);
        try {
            const view: RolesHubView = await requestEntityManager.transactional(
                async (entityManager: EntityManager): Promise<RolesHubView> => {
                    await this.roleService.create(
                        entityManager,
                        {
                            name,
                            description,
                        },
                    );
                    return this.hubViewOf(entityManager, req, `The role "${name.trim()}" was added.`, null);
                },
            );
            this.sendHub(req, res, view, 200);
        }
        catch (error: unknown) {
            if (error instanceof AuthError) {
                const roles: RoleView[] = await requestEntityManager.transactional(
                    (entityManager: EntityManager) => this.roleService.list(entityManager),
                );
                const generatedRoles: RoleView[] = roles.filter((role) => role.isGenerated);
                this.sendNewRoleForm(
                    req,
                    res,
                    {
                        name,
                        description,
                        generatedRoleCount: generatedRoles.length,
                        csrfToken: req.loginSession?.csrfToken ?? "",
                        error: error.message,
                    },
                    400,
                );
            }
            else {
                throw error;
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /admin/roles/description: update a custom role's description inline.
    private async updateDescription(req: Request, res: Response): Promise<void> {
        await this.runHubAction(req, res, async (entityManager: EntityManager): Promise<string> => {
            const name: string = typeof req.body?.name === "string" ? req.body.name : "";
            const description: string = typeof req.body?.description === "string" ? req.body.description : "";
            await this.roleService.changeDescription(entityManager, name, description);
            return `Updated description for "${name}".`;
        });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /admin/roles/remove: remove an unused custom role.
    private async removeRole(req: Request, res: Response): Promise<void> {
        await this.runHubAction(req, res, async (entityManager: EntityManager): Promise<string> => {
            const name: string = typeof req.body?.name === "string" ? req.body.name : "";
            await this.roleService.remove(entityManager, name);
            return `The role "${name}" was removed.`;
        });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /admin/roles/map: map an OIDC provider group to a PackRat role.
    private async mapGroup(req: Request, res: Response): Promise<void> {
        await this.runHubAction(req, res, async (entityManager: EntityManager): Promise<string> => {
            const mapping: MappingInput = RolesController.mappingIn(req);
            await this.roleService.addMapping(entityManager, mapping);
            return `Mapped ${mapping.providerName}:${mapping.providerGroup} to "${mapping.roleName}".`;
        });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /admin/roles/unmap: remove an OIDC provider group mapping.
    private async unmapGroup(req: Request, res: Response): Promise<void> {
        await this.runHubAction(req, res, async (entityManager: EntityManager): Promise<string> => {
            const mapping: MappingInput = RolesController.mappingIn(req);
            await this.roleService.removeMapping(entityManager, mapping);
            return `Unmapped ${mapping.providerName}:${mapping.providerGroup} from "${mapping.roleName}".`;
        });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /admin/roles/rules: add a permission rule to a custom role.
    private async addRule(req: Request, res: Response): Promise<void> {
        const input: RuleInput = {
            roleName: typeof req.body?.roleName === "string" ? req.body.roleName : "",
            permission: typeof req.body?.permission === "string" ? req.body.permission : "",
            repositoryPath: typeof req.body?.repositoryPath === "string" ? req.body.repositoryPath : "/",
            pathPrefix: typeof req.body?.pathPrefix === "string" ? req.body.pathPrefix : "",
        };
        const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);
        try {
            const view: RolesHubView = await requestEntityManager.transactional(
                async (entityManager: EntityManager): Promise<RolesHubView> => {
                    await this.ruleService.addRule(entityManager, input);
                    return this.hubViewOf(entityManager, req, "The permission rule was added.", null);
                },
            );
            this.sendHub(req, res, view, 200);
        }
        catch (error: unknown) {
            if (error instanceof AuthError) {
                const formView: NewRuleFormView = await requestEntityManager.transactional(
                    (entityManager: EntityManager) => this.newRuleFormViewOf(
                        entityManager,
                        req,
                        input.roleName,
                        error.message,
                    ),
                );
                this.sendNewRuleForm(req, res, formView, 400);
            }
            else {
                throw error;
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // POST /admin/roles/rules/:index/delete: delete a custom permission rule by index.
    private async removeRule(req: Request, res: Response): Promise<void> {
        await this.runHubAction(req, res, async (entityManager: EntityManager): Promise<string> => {
            const index: number = Number(routeParams.routeParam(req, "index"));
            await this.ruleService.removeRule(entityManager, index);
            return "The permission rule was removed.";
        });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // run an action on the Roles hub and read the updated hub view in one transaction, rendering after commit.
    private async runHubAction(
        req: Request,
        res: Response,
        action: (entityManager: EntityManager) => Promise<string | null>,
    ): Promise<void> {
        const requestEntityManager: EntityManager = requestEntityManagers.entityManagerOf<EntityManager>(res);
        try {
            const view: RolesHubView = await requestEntityManager.transactional(
                async (entityManager: EntityManager): Promise<RolesHubView> => {
                    const notice: string | null = await action(entityManager);
                    return this.hubViewOf(entityManager, req, notice, null);
                },
            );
            this.sendHub(req, res, view, 200);
        }
        catch (error: unknown) {
            if (error instanceof AuthError) {
                const view: RolesHubView = await requestEntityManager.transactional(
                    (entityManager: EntityManager) => this.hubViewOf(entityManager, req, null, error.message),
                );
                this.sendHub(req, res, view, 400);
            }
            else {
                throw error;
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build the /admin/roles hub view inside the caller's transaction.
    private async hubViewOf(
        entityManager: EntityManager,
        req: Request,
        notice: string | null,
        error: string | null,
    ): Promise<RolesHubView> {
        const csrfToken: string = req.loginSession?.csrfToken ?? "";
        const roles: RoleView[] = await this.roleService.list(entityManager);
        const rulesView: RulesView = await this.ruleService.view(entityManager);
        const seenGroups: ProviderGroupView[] = await this.roleService.listProviderGroups(entityManager);
        const providers: OidcProviderRecord[] = await OidcProviderRecord.listAll(entityManager);
        const providerNames: string[] = providers.map((provider) => provider.name);
        const allRoleNames: string[] = roles.map((role) => role.name);
        const unmappedGroups: ProviderGroupView[] = seenGroups.filter((group) => group.mappedTo.length === 0);

        const customRoleViews: RoleView[] = roles.filter((role) => !role.isGenerated);
        const generatedRoleViews: RoleView[] = roles.filter((role) => role.isGenerated);
        const customRows: RoleRowView[] = customRoleViews.map(
            (role) => RolesController.rowOf(role, rulesView.rules, csrfToken),
        );
        const generatedRows: RoleRowView[] = generatedRoleViews.map(
            (role) => RolesController.rowOf(role, rulesView.rules, csrfToken),
        );
        const providerGroupRows: ProviderGroupRowView[] = seenGroups.map((item) => {
            const isMapped: boolean = item.mappedTo.length > 0;
            return {
                providerName: item.providerName,
                name: item.name,
                lastSeen: timeViewModule.formatTime(item.lastSeenAt),
                mappedRoleNames: item.mappedTo,
                isMapped,
                statusAttr: isMapped ? "mapped" : "unmapped",
                roleNames: allRoleNames,
                csrfToken,
            };
        });

        const result: RolesHubView = {
            roles: customRows,
            hasRoles: customRows.length > 0,
            generatedRoles: generatedRows,
            generatedRoleCount: generatedRows.length,
            hasGeneratedRoles: generatedRows.length > 0,
            providerGroups: providerGroupRows,
            hasProviderGroups: providerGroupRows.length > 0,
            unmappedGroupCount: unmappedGroups.length,
            hasUnmappedGroups: unmappedGroups.length > 0,
            hasProviders: providerNames.length > 0,
            providerNames,
            roleNames: allRoleNames,
            csrfToken,
            notice,
            error,
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build the /admin/roles/rules/new workbench view inside the caller's transaction.
    private async newRuleFormViewOf(
        entityManager: EntityManager,
        req: Request,
        selectedRoleName: string,
        error: string | null,
    ): Promise<NewRuleFormView> {
        const rulesView: RulesView = await this.ruleService.view(entityManager);
        const roles: RoleView[] = await this.roleService.list(entityManager);
        const customizableRoles: RoleView[] = roles.filter(
            (role) => !role.isGenerated && role.name !== RoleRecord.ADMINISTRATORS,
        );
        const selectableRoleNames: string[] = customizableRoles.map((role) => role.name);
        const roleChoices: RuleRoleChoiceView[] = selectableRoleNames.map((name) => ({
            name,
            isSelected: selectedRoleName !== "" && name === selectedRoleName,
        }));
        const result: NewRuleFormView = {
            ...rulesView,
            roleChoices,
            hasSelectableRoles: selectableRoleNames.length > 0,
            csrfToken: req.loginSession?.csrfToken ?? "",
            error,
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // render the /admin/roles hub page inside the shared shell.
    private sendHub(req: Request, res: Response, view: RolesHubView, status: number): void {
        res.status(status).type("html").send(this.pageRenderer.page({
            title: "Roles",
            content: this.hubTemplate.render(view),
            actor: req.auth,
            current: {moduleName: "admin-roles"},
            breadcrumbs: [{label: "Roles"}],
        }));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // render the /admin/roles/new workbench inside the shared shell.
    private sendNewRoleForm(req: Request, res: Response, view: NewRoleFormView, status: number): void {
        res.status(status).type("html").send(this.pageRenderer.page({
            title: "Add a role",
            content: this.newRoleTemplate.render(view),
            actor: req.auth,
            current: {moduleName: "admin-roles"},
            breadcrumbs: [
                {
                    label: "Roles",
                    url: "/admin/roles",
                },
                {label: "Add a role"},
            ],
        }));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // render the /admin/roles/rules/new workbench inside the shared shell.
    private sendNewRuleForm(req: Request, res: Response, view: NewRuleFormView, status: number): void {
        res.status(status).type("html").send(this.pageRenderer.page({
            title: "Add permission rule",
            content: this.newRuleTemplate.render(view),
            actor: req.auth,
            current: {moduleName: "admin-roles"},
            breadcrumbs: [
                {
                    label: "Roles",
                    url: "/admin/roles",
                },
                {label: "Add permission rule"},
            ],
        }));
    }
}
