// manages custom RBAC permission rules for /admin/roles and /admin/auth, validating role names, permissions, and
// repository or package-prefix publish scopes against the server's active mounts.

import type {EntityManager} from "@mikro-orm/sql";
import {AuthError} from "@quantgebra/barnowl-auth/AuthError.js";
import {RoleRecord} from "@quantgebra/barnowl-rbac/RoleRecord.js";
import {GrantRule, GrantRuleJsonSchema} from "@/core/auth/grant-rule";
import type {GrantJsonType, GrantRuleJsonType, PermissionDefinition} from "@/core/auth/grant-rule";
import {GrantRuleRecord} from "@/core/auth/persistence/grant-rule-record";
import {Mount} from "@/core/namespace/mount";

// =====================================================================================================================
// form input submitted when an administrator adds a permission rule.
export type RuleInput = {
    roleName: string;
    permission: string;
    repositoryPath: string;
    pathPrefix?: string;
};

// =====================================================================================================================
// one permission rule formatted for display on Roles and Authentication pages.
export type RuleView = {
    index: number;
    roleName: string;
    grants: string[];
    isAdminRule: boolean;
};

// =====================================================================================================================
// one repository choice offered when scoping a publish rule.
export type RepositoryChoiceView = {
    path: string;
    label: string;
};

// =====================================================================================================================
// full rules snapshot and form choices for administrative pages.
export type RulesView = {
    rules: RuleView[];
    permissions: readonly PermissionDefinition[];
    repositories: RepositoryChoiceView[];
};

// =====================================================================================================================
// reads, validates, adds, and removes custom RBAC permission rules in the caller's transaction.
export class RuleService {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // valid namespace path such as /maven/releases or /nuget/main/demo.auth.
    private static readonly NAMESPACE_PATH_REGEXP: RegExp = /^(\/[A-Za-z0-9][A-Za-z0-9._-]*)+$/;

    // -----------------------------------------------------------------------------------------------------------------
    // format a single grant into concise text for tables and access traces.
    private static formatGrant(grant: GrantJsonType): string {
        let result: string = grant.permission;
        if (grant.permission === "publish") {
            const targetPath: string = grant.path ?? "/";
            result = targetPath === "/" ? "publish on all repositories (/)" : `publish on ${targetPath}`;
        }
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // returns the active repository mounts served by the server.
    private readonly mounts: () => Mount[];

    // -----------------------------------------------------------------------------------------------------------------
    constructor(mounts: () => Mount[]) {
        this.mounts = mounts;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // return the stored permission rules in display order.
    public async current(entityManager: EntityManager): Promise<GrantRuleJsonType[]> {
        const result: GrantRuleJsonType[] = await GrantRuleRecord.listRules(entityManager);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build the rules view and repository scope choices in the caller's transaction.
    public async view(entityManager: EntityManager): Promise<RulesView> {
        const currentRules: GrantRuleJsonType[] = await this.current(entityManager);
        const activeMounts: Mount[] = this.mounts();
        const result: RulesView = {
            rules: currentRules.map((rule, index) => ({
                index,
                roleName: rule.role,
                grants: rule.grants.map((grant) => RuleService.formatGrant(grant)),
                isAdminRule: rule.grants.some((grant) => grant.permission === "admin"),
            })),
            permissions: GrantRule.DEFINITIONS,
            repositories: activeMounts.map((mount) => ({
                path: mount.path,
                label: mount.path,
            })),
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // validate and append a custom permission rule in the caller's transaction.
    public async addRule(entityManager: EntityManager, input: RuleInput): Promise<void> {
        const roleName: string = input.roleName.trim();
        await this.requireCustomizableRole(entityManager, roleName);

        const grant: Record<string, string> = {
            permission: input.permission.trim(),
        };
        if (grant.permission === "publish") {
            grant.path = this.validatedPublishPath(input.repositoryPath, input.pathPrefix ?? "");
        }
        else if (input.repositoryPath.trim() !== "" && input.repositoryPath.trim() !== "/") {
            throw new AuthError(
                "invalid_request",
                `The permission "${grant.permission}" applies server-wide and cannot be scoped to a repository.`,
            );
        }

        const parsed = GrantRuleJsonSchema.safeParse({
            role: roleName,
            grants: [grant],
        });
        if (!parsed.success) {
            throw new AuthError("invalid_request", "Select a valid role and permission for the rule.");
        }

        const currentRules: GrantRuleJsonType[] = await this.current(entityManager);
        await GrantRuleRecord.replaceRules(entityManager, [...currentRules, parsed.data]);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // remove the permission rule at the given zero-based index in the caller's transaction.
    public async removeRule(entityManager: EntityManager, index: number): Promise<void> {
        const currentRules: GrantRuleJsonType[] = await this.current(entityManager);
        if (!Number.isInteger(index) || currentRules[index] === undefined) {
            throw new AuthError("not_found", "There is no such permission rule.");
        }
        const remainingRules: GrantRuleJsonType[] = currentRules.filter((_, position) => position !== index);
        await GrantRuleRecord.replaceRules(entityManager, remainingRules);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // ensure the target role exists and is neither administrators nor a server-made publish:* role.
    private async requireCustomizableRole(entityManager: EntityManager, roleName: string): Promise<void> {
        const role: RoleRecord | null = await RoleRecord.findByName(entityManager, roleName);
        if (role === null) {
            throw new AuthError(
                "invalid_request",
                `There is no role named "${roleName}": add it on the Roles page first.`,
            );
        }
        if (roleName === RoleRecord.ADMINISTRATORS) {
            throw new AuthError(
                "invalid_request",
                `"${roleName}" is the built-in administrators role for server administration; assign a publish:* or custom role to grant publishing.`,
            );
        }
        if (role.isGenerated()) {
            throw new AuthError(
                "invalid_request",
                `"${roleName}" is a server-made role whose repository scope is already built in.`,
            );
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // validate a publish target path ("/" or "/<module>/<repository>[/<prefix>]") against known repository mounts.
    private validatedPublishPath(repositoryPathInput: string, pathPrefixInput: string): string {
        let result: string = "/";
        const base: string = repositoryPathInput.trim();
        const trimmedPrefix: string = pathPrefixInput.trim().replace(/^\/+|\/+$/g, "");
        if (base !== "" && base !== "/") {
            const candidate: string = trimmedPrefix === "" ? base : `${base}/${trimmedPrefix}`;
            const segments: string[] = candidate.split("/");
            const isWellFormed: boolean = RuleService.NAMESPACE_PATH_REGEXP.test(candidate) && segments.length >= 3;
            if (!isWellFormed) {
                throw new AuthError(
                    "invalid_request",
                    "Enter a clean repository path or package prefix using letters, digits, dots, underscores, and dashes.",
                );
            }
            const mountPath: string = `/${segments[1]}/${segments[2]}`;
            const isKnownMount: boolean = this.mounts().some((mount) => mount.path === mountPath);
            if (!isKnownMount) {
                throw new AuthError("invalid_request", `There is no repository mounted at "${mountPath}".`);
            }
            result = candidate;
        }
        else if (trimmedPrefix !== "") {
            throw new AuthError(
                "invalid_request",
                "Choose a specific repository before narrowing the rule to a sub-path prefix.",
            );
        }
        return result;
    }
}
