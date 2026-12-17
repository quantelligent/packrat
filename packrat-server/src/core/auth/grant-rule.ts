// custom RBAC permission rules: an administrator-defined role may grant full administration or publish access to all
// repositories, a single repository mount, or a namespace prefix within a repository (such as /oci/main/team or
// /nuget/main/demo.auth).

import * as z from "zod";

// =====================================================================================================================
// the permissions that a custom rule in PackRat can grant to a role.
export const PERMISSION_NAMES: readonly ["publish", "admin"] = ["publish", "admin"];

export type PermissionName = (typeof PERMISSION_NAMES)[number];

// =====================================================================================================================
// human-readable metadata for each permission offered on the Add Permission Rule workbench.
export type PermissionDefinition = {
    name: PermissionName;
    label: string;
    description: string;
};

// =====================================================================================================================
// one permission grant attached to a role; publish grants carry a namespace path ("/" for every repository).
export const GrantJsonSchema = z.strictObject({
    permission: z.enum(PERMISSION_NAMES),
    path: z.string().trim().min(1).optional(),
});

export type GrantJsonType = z.infer<typeof GrantJsonSchema>;

// =====================================================================================================================
// one saved rule linking a role name to one or more grants.
export const GrantRuleJsonSchema = z.strictObject({
    role: z.string().trim().min(1),
    grants: z.array(GrantJsonSchema).min(1),
});

export type GrantRuleJsonType = z.infer<typeof GrantRuleJsonSchema>;

// =====================================================================================================================
// evaluates custom permission rules against a resolved list of RBAC role names.
export class GrantRule {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // catalog of permissions offered when creating a rule on /admin/roles/rules/new.
    public static readonly DEFINITIONS: readonly PermissionDefinition[] = [
        {
            name: "publish",
            label: "Publish packages & artifacts",
            description: "Upload and commit packages to all repositories, one repository, or a package/image path prefix.",
        },
        {
            name: "admin",
            label: "Full server administration",
            description: "Manage authentication, roles, users, service accounts, repositories, and monitoring in the browser UI (does not grant package publishing; add a publish role separately).",
        },
    ];

    // -----------------------------------------------------------------------------------------------------------------
    // build a domain rule from its validated JSON representation.
    public static fromJson(ruleJson: GrantRuleJsonType): GrantRule {
        const result: GrantRule = new GrantRule(ruleJson.role, ruleJson.grants);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // collect every grant that the given rules confer on an actor holding roleNames.
    public static grantsFor(rules: GrantRule[], roleNames: readonly string[]): GrantJsonType[] {
        const result: GrantJsonType[] = [];
        for (const rule of rules) {
            if (rule.doesApplyTo(roleNames)) {
                result.push(...rule.grants);
            }
        }
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // name of the role that receives these grants.
    public readonly roleName: string;
    // grants conferred on members of roleName.
    public readonly grants: readonly GrantJsonType[];

    // -----------------------------------------------------------------------------------------------------------------
    constructor(roleName: string, grants: readonly GrantJsonType[]) {
        this.roleName = roleName;
        this.grants = grants;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // whether this rule applies to an actor with the given role names.
    public doesApplyTo(roleNames: readonly string[]): boolean {
        const result: boolean = roleNames.includes(this.roleName);
        return result;
    }
}
