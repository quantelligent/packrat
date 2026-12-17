// turns RBAC role assignments (built-in administrators, server-made publish:* roles, and custom GrantRule records)
// into PackRat request Actors, and serves as the RolePolicy for @quantgebra/rbac's RoleService.

import type {EntityManager} from "@mikro-orm/sql";
import type {LoginSessionRecord} from "@quantgebra/auth/LoginSessionRecord.js";
import type {ApiKeyRecord} from "@quantgebra/auth/apikey/ApiKeyRecord.js";
import type {UserRecord} from "@quantgebra/auth/UserRecord.js";
import {RoleMappingRecord} from "@quantgebra/rbac/RoleMappingRecord.js";
import type {RolePolicy} from "@quantgebra/rbac/RolePolicy.js";
import {RoleRecord} from "@quantgebra/rbac/RoleRecord.js";
import {RoleService} from "@quantgebra/rbac/RoleService.js";
import {UserRoleRecord} from "@quantgebra/rbac/UserRoleRecord.js";
import {Actor} from "@/core/auth/actor";
import {GeneratedRoles} from "@/core/auth/generated-roles";
import {GrantRule} from "@/core/auth/grant-rule";
import type {GrantJsonType, GrantRuleJsonType} from "@/core/auth/grant-rule";
import {GrantRuleRecord} from "@/core/auth/persistence/grant-rule-record";

// =====================================================================================================================
// effective administrative and publish capabilities resolved from a set of RBAC roles before any key ceiling applies.
export type ResolvedRoleAccess = {
    roleNames: string[];
    isAdmin: boolean;
    repositoryPaths: string[];
};

// =====================================================================================================================
// PackRat's RBAC policy and actor resolver.
export class Permissions implements RolePolicy {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // deduplicate and normalize authorized repository publish paths; "/" subsumes narrower paths.
    private static normalizeRepositoryPaths(paths: string[]): string[] {
        let result: string[];
        if (paths.includes("/")) {
            result = ["/"];
        }
        else {
            result = [...new Set(paths)].sort();
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // resolve effective capabilities in memory from preloaded rules and generated roles (safe for batch views).
    public static resolveFromLoaded(
        roleNames: string[],
        rules: GrantRule[],
        generatedByName: Map<string, RoleRecord>,
    ): ResolvedRoleAccess {
        const grants: GrantJsonType[] = GrantRule.grantsFor(rules, roleNames);
        const hasAdminRole: boolean = roleNames.includes(RoleRecord.ADMINISTRATORS);
        const hasAdminGrant: boolean = grants.some((grant) => grant.permission === "admin");
        const isAdmin: boolean = hasAdminRole || hasAdminGrant;

        const rawPaths: string[] = [];
        if (isAdmin) {
            rawPaths.push("/");
        }
        for (const grant of grants) {
            if (grant.permission === "publish") {
                rawPaths.push(grant.path ?? "/");
            }
        }
        for (const roleName of roleNames) {
            const generated: RoleRecord | undefined = generatedByName.get(roleName);
            if (generated !== undefined) {
                const repositoryPath: string | null = GeneratedRoles.repositoryPathOf(generated);
                if (repositoryPath !== null) {
                    rawPaths.push(repositoryPath);
                }
            }
        }

        const result: ResolvedRoleAccess = {
            roleNames,
            isAdmin,
            repositoryPaths: Permissions.normalizeRepositoryPaths(rawPaths),
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // batch-resolve effective role names (direct + latest OIDC provider groups) for many users without N+1 queries.
    public static async roleNamesByUsers(
        entityManager: EntityManager,
        users: UserRecord[],
    ): Promise<Map<string, string[]>> {
        const result: Map<string, string[]> = new Map();
        const userIds: string[] = users.map((user) => user.id);
        const directByUser: Map<string, string[]> = await UserRoleRecord.roleNamesByUsers(entityManager, userIds);
        const hasAnyProviderLogin: boolean = users.some(
            (user) => user.providerId !== null && (user.providerGroupNames?.length ?? 0) > 0,
        );
        let mappings: RoleMappingRecord[] = [];
        const roleNameById: Map<string, string> = new Map();
        if (hasAnyProviderLogin) {
            mappings = await RoleMappingRecord.listAll(entityManager);
            const allRoles: RoleRecord[] = await RoleRecord.listAll(entityManager);
            for (const role of allRoles) {
                roleNameById.set(role.id, role.name);
            }
        }

        for (const user of users) {
            const directRoles: string[] = directByUser.get(user.id) ?? [];
            const oidcRoles: string[] = [];
            if (user.providerId !== null && user.providerGroupNames !== null) {
                const groupSet: Set<string> = new Set(user.providerGroupNames);
                for (const mapping of mappings) {
                    const isMatchingMapping: boolean = mapping.providerId === user.providerId
                        && groupSet.has(mapping.providerGroup);
                    if (isMatchingMapping) {
                        const mappedName: string | undefined = roleNameById.get(mapping.roleId);
                        if (mappedName !== undefined) {
                            oidcRoles.push(mappedName);
                        }
                    }
                }
            }
            const combined: string[] = [...new Set([...oidcRoles, ...directRoles])].sort();
            result.set(user.id, combined);
        }
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // count how many custom permission rules reference each role name, preventing removal of roles still in use.
    public async ruleCountByRoleName(entityManager: EntityManager): Promise<Map<string, number>> {
        const result: Map<string, number> = new Map();
        const rules: GrantRuleJsonType[] = await GrantRuleRecord.listRules(entityManager);
        for (const rule of rules) {
            result.set(rule.role, (result.get(rule.role) ?? 0) + 1);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // reserve publish:* names for server-made repository roles.
    public isReservedRoleName(name: string): boolean {
        const result: boolean = GeneratedRoles.isReservedName(name);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // resolve the actor for a browser login session; browser cookies never publish packages directly.
    public async actorOfLogin(
        entityManager: EntityManager,
        user: UserRecord,
        loginSession: LoginSessionRecord,
    ): Promise<Actor> {
        const roleNames: string[] = await RoleService.roleNamesOfLogin(entityManager, user, loginSession);
        const access: ResolvedRoleAccess = await this.resolveRoleNames(entityManager, roleNames);
        const result: Actor = Actor.fromSessionUser(user, access.roleNames, access.isAdmin);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // resolve the actor for an API key, honoring the key's optional read-only ceiling.
    public async actorOfApiKey(
        entityManager: EntityManager,
        owner: UserRecord,
        apiKey: ApiKeyRecord,
    ): Promise<Actor> {
        const roleNames: string[] = await RoleService.roleNamesOfUser(entityManager, owner);
        const access: ResolvedRoleAccess = await this.resolveRoleNames(entityManager, roleNames);
        const isReadOnly: boolean = apiKey.isReadOnly;
        const effectiveAdmin: boolean = isReadOnly ? false : access.isAdmin;
        const effectivePaths: string[] = isReadOnly ? [] : access.repositoryPaths;
        const result: Actor = Actor.fromApiKey(
            owner,
            apiKey,
            access.roleNames,
            effectiveAdmin,
            effectivePaths,
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // preview a user or service account's full capabilities (before any read-only key ceiling) in the caller's transaction.
    public async resolveUserAccess(entityManager: EntityManager, user: UserRecord): Promise<ResolvedRoleAccess> {
        const roleNames: string[] = await RoleService.roleNamesOfUser(entityManager, user);
        const result: ResolvedRoleAccess = await this.resolveRoleNames(entityManager, roleNames);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // resolve roleNames against stored custom permission rules and server-made publish:* roles.
    public async resolveRoleNames(entityManager: EntityManager, roleNames: string[]): Promise<ResolvedRoleAccess> {
        const ruleJsons: GrantRuleJsonType[] = await GrantRuleRecord.listRules(entityManager);
        const rules: GrantRule[] = ruleJsons.map((item) => GrantRule.fromJson(item));
        const generatedRoles: RoleRecord[] = await RoleRecord.listGenerated(entityManager, roleNames);
        const generatedByName: Map<string, RoleRecord> = new Map(generatedRoles.map((role) => [role.name, role]));
        const result: ResolvedRoleAccess = Permissions.resolveFromLoaded(roleNames, rules, generatedByName);
        return result;
    }
}
