// the roles that PackRat makes itself: publish:all for every repository, and publish:<module>:<repository> for each
// served repository mount, so administrators can grant least-privilege publish rights to service accounts, users, and
// OIDC provider groups without writing custom rules.

import type {EntityManager} from "@mikro-orm/sql";
import {RoleMappingRecord} from "@quantgebra/barnowl-rbac/RoleMappingRecord.js";
import {RoleRecord} from "@quantgebra/barnowl-rbac/RoleRecord.js";
import {UserRoleRecord} from "@quantgebra/barnowl-rbac/UserRoleRecord.js";
import type {Mount} from "@/core/namespace/mount";

// =====================================================================================================================
// one server-made target to ensure in the role table.
type GeneratedTarget = {
    kind: "all-repositories" | "repository";
    subject: string;
    name: string;
    description: string;
};

// =====================================================================================================================
// maintains and resolves PackRat's server-made publish:* roles.
export class GeneratedRoles {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // prefix reserved for server-made publish roles.
    public static readonly RESERVED_PREFIX: string = "publish:";
    // role granting publish rights across every repository on the server.
    public static readonly ALL_REPOSITORIES_ROLE: string = "publish:all";
    // generatedKind marker for the server-wide publish role.
    public static readonly ALL_REPOSITORIES_KIND: string = "all-repositories";
    // generatedKind marker for a single repository mount publish role.
    public static readonly REPOSITORY_KIND: string = "repository";

    // -----------------------------------------------------------------------------------------------------------------
    // whether a role name uses the prefix reserved for server-made roles.
    public static isReservedName(name: string): boolean {
        const result: boolean = name.toLowerCase().startsWith(GeneratedRoles.RESERVED_PREFIX);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the server-made role name for a repository mount, such as publish:maven:releases.
    public static roleNameOfMount(mount: Mount): string {
        const modulePart: string = GeneratedRoles.slugOf(mount.moduleName);
        const repositoryPart: string = GeneratedRoles.slugOf(mount.repositoryName);
        const result: string = `publish:${modulePart}:${repositoryPart}`;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the namespace path a server-made role authorizes publishing to, or null for administrator-defined roles.
    public static repositoryPathOf(role: RoleRecord): string | null {
        let result: string | null = null;
        if (role.generatedKind === GeneratedRoles.ALL_REPOSITORIES_KIND) {
            result = "/";
        }
        else if (role.generatedKind === GeneratedRoles.REPOSITORY_KIND && role.generatedSubject !== null) {
            result = role.generatedSubject;
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // normalize a mount segment into characters allowed in RBAC role names.
    private static slugOf(segment: string): string {
        const result: string = segment
            .toLowerCase()
            .replace(/[^a-z0-9._-]+/g, "-")
            .replace(/^-+|-+$/g, "");
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build the target descriptor for one repository mount.
    private static targetOfMount(mount: Mount): GeneratedTarget {
        return {
            kind: "repository",
            subject: mount.path,
            name: GeneratedRoles.roleNameOfMount(mount),
            description: `may publish packages and artifacts to ${mount.path}`,
        };
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // synchronize server-made publish roles with the served repository mounts in the caller's transaction.
    public async sync(entityManager: EntityManager, mounts: Mount[]): Promise<void> {
        const allRoles: RoleRecord[] = await RoleRecord.listAll(entityManager);
        const mountTargets: GeneratedTarget[] = mounts.map((mount) => GeneratedRoles.targetOfMount(mount));
        const targets: GeneratedTarget[] = [
            {
                kind: "all-repositories",
                subject: "/",
                name: GeneratedRoles.ALL_REPOSITORIES_ROLE,
                description: "may publish packages and artifacts to every repository",
            },
            ...mountTargets,
        ];

        for (const target of targets) {
            this.ensureTarget(entityManager, target, allRoles);
        }

        const activeSubjects: Set<string> = new Set(targets.map((target) => `${target.kind}:${target.subject}`));
        const staleRoles: RoleRecord[] = allRoles.filter((role) => {
            const isOurKind: boolean = role.generatedKind === GeneratedRoles.ALL_REPOSITORIES_KIND
                || role.generatedKind === GeneratedRoles.REPOSITORY_KIND;
            const key: string = `${role.generatedKind ?? ""}:${role.generatedSubject ?? ""}`;
            return isOurKind && !activeSubjects.has(key);
        });
        if (staleRoles.length > 0) {
            const staleIds: string[] = staleRoles.map((role) => role.id);
            const memberCounts: Map<string, number> = await UserRoleRecord.countsByRole(entityManager, staleIds);
            const mappingCounts: Map<string, number> = await RoleMappingRecord.countsByRole(entityManager, staleIds);
            for (const staleRole of staleRoles) {
                const memberCount: number = memberCounts.get(staleRole.id) ?? 0;
                const mappingCount: number = mappingCounts.get(staleRole.id) ?? 0;
                if (memberCount === 0 && mappingCount === 0) {
                    staleRole.delete(entityManager);
                }
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // ensure the generated publish role for a single newly created repository mount in the caller's transaction.
    public async ensureMount(entityManager: EntityManager, mount: Mount): Promise<void> {
        const allRoles: RoleRecord[] = await RoleRecord.listAll(entityManager);
        const target: GeneratedTarget = GeneratedRoles.targetOfMount(mount);
        this.ensureTarget(entityManager, target, allRoles);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // create or refresh one server-made role without colliding with another role's name.
    private ensureTarget(entityManager: EntityManager, target: GeneratedTarget, allRoles: RoleRecord[]): void {
        const existingRole: RoleRecord | undefined = allRoles.find(
            (role) => role.generatedKind === target.kind && role.generatedSubject === target.subject,
        );
        const isNameTakenByOther: boolean = allRoles.some(
            (role) => role.name === target.name && role !== existingRole,
        );
        if (!isNameTakenByOther && RoleRecord.isValidRoleName(target.name)) {
            if (existingRole === undefined) {
                RoleRecord.create(
                    entityManager,
                    target.name,
                    target.description,
                    new Date(),
                    target.kind,
                    target.subject,
                );
            }
            else {
                existingRole.rename(target.name);
                existingRole.description = target.description;
            }
        }
    }
}
