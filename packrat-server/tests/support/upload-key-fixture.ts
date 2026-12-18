// supplies service-account API key actors for storage-level tests and real RBAC-scoped service-account or personal API
// keys for HTTP tests, exercising the unified @quantgebra/barnowl-auth + RBAC publish model without static credentials.

import * as crypto from "node:crypto";
import type {EntityManager} from "@mikro-orm/sql";
import type {NewApiKey} from "@quantgebra/barnowl-auth/apikey/ApiKeyAuthentication.js";
import {ApiKeyRecord} from "@quantgebra/barnowl-auth/apikey/ApiKeyRecord.js";
import {UserRecord} from "@quantgebra/barnowl-auth/UserRecord.js";
import {RoleRecord} from "@quantgebra/barnowl-rbac/RoleRecord.js";
import {RoleService} from "@quantgebra/barnowl-rbac/RoleService.js";
import {UserRoleRecord} from "@quantgebra/barnowl-rbac/UserRoleRecord.js";
import {Actor} from "@/core/auth/actor";
import {ApiKeyService} from "@/core/auth/api-key-service";
import {GeneratedRoles} from "@/core/auth/generated-roles";
import type {GrantRuleJsonType} from "@/core/auth/grant-rule";
import {GrantRuleRecord} from "@/core/auth/persistence/grant-rule-record";
import {Mount} from "@/core/namespace/mount";
import type {Database} from "@/database";
import * as testUsers from "@/tests/support/test-users";

// =====================================================================================================================
// build an in-memory service-account API-key actor for storage-level unit tests; calls with the same id share apiKeyId
// so they own the same upload transactions.
export function uploadKeyActor(
    repositoryPaths: string[] = ["/"],
    id: string = "00000000-0000-4000-8000-000000000001",
): Actor {
    const owner: UserRecord = new UserRecord({
        id: "00000000-0000-4000-8000-000000000099",
        issuer: UserRecord.SERVICE_ISSUER,
        subject: "ci-publisher",
        username: "ci-publisher",
        displayName: "CI Publisher",
        email: null,
        isDisabled: false,
        createdAt: new Date(),
    });
    const apiKey: ApiKeyRecord = new ApiKeyRecord({
        id,
        tokenHash: "test-hash",
        prefix: "yd_test0",
        name: "test-upload",
        userId: owner.id,
        createdBy: owner.id,
        createdAt: new Date(),
        expiresAt: null,
        isReadOnly: false,
    });
    const result: Actor = Actor.fromApiKey(
        owner,
        apiKey,
        [],
        false,
        repositoryPaths,
    );
    return result;
}

// =====================================================================================================================
// create a real service account, grant it RBAC publish roles/rules for repositoryPaths, mint an API key for it, and
// return the one-time token.
export async function createUploadKey(
    database: Database,
    label: string = "test-upload",
    repositoryPaths: string[] = ["/"],
): Promise<string> {
    const apiKeyService: ApiKeyService = new ApiKeyService();
    const generated: NewApiKey = await database.entityManager().transactional(
        async (entityManager: EntityManager): Promise<NewApiKey> => {
            await RoleService.startUp(entityManager);
            const suffix: string = crypto.randomUUID().slice(0, 8);
            const cleanSlug: string = label.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "ci";
            const serviceAccount: UserRecord = await UserRecord.createServiceAccount(
                entityManager,
                {
                    username: `${cleanSlug}-${suffix}`,
                    displayName: label,
                },
            );

            const assignedRoleNames: string[] = [];
            const customGrants: Array<{permission: "publish"; path: string}> = [];
            if (repositoryPaths.includes("/")) {
                const existingAll: RoleRecord | null = await RoleRecord.findByName(
                    entityManager,
                    GeneratedRoles.ALL_REPOSITORIES_ROLE,
                );
                if (existingAll === null) {
                    RoleRecord.create(
                        entityManager,
                        GeneratedRoles.ALL_REPOSITORIES_ROLE,
                        "may publish packages and artifacts to every repository",
                        new Date(),
                        GeneratedRoles.ALL_REPOSITORIES_KIND,
                        "/",
                    );
                }
                assignedRoleNames.push(GeneratedRoles.ALL_REPOSITORIES_ROLE);
            }
            else {
                for (const placePath of repositoryPaths) {
                    const segments: string[] = placePath.split("/").filter((part) => part !== "");
                    if (segments.length === 2) {
                        const mount: Mount = new Mount(segments[0], segments[1]);
                        const roleName: string = GeneratedRoles.roleNameOfMount(mount);
                        const existingRole: RoleRecord | null = await RoleRecord.findByName(entityManager, roleName);
                        if (existingRole === null) {
                            RoleRecord.create(
                                entityManager,
                                roleName,
                                `may publish packages and artifacts to ${mount.path}`,
                                new Date(),
                                GeneratedRoles.REPOSITORY_KIND,
                                mount.path,
                            );
                        }
                        assignedRoleNames.push(roleName);
                    }
                    else if (segments.length > 2) {
                        customGrants.push({
                            permission: "publish",
                            path: placePath,
                        });
                    }
                }
            }

            if (customGrants.length > 0) {
                const customRoleName: string = `scope-${suffix}`;
                RoleRecord.create(entityManager, customRoleName, `Scoped publish for ${label}`, new Date());
                const existingRules: GrantRuleJsonType[] = await GrantRuleRecord.listRules(entityManager);
                await GrantRuleRecord.replaceRules(
                    entityManager,
                    [
                        ...existingRules,
                        {
                            role: customRoleName,
                            grants: customGrants,
                        },
                    ],
                );
                assignedRoleNames.push(customRoleName);
            }

            const roles: RoleRecord[] = await RoleRecord.listByNamesOrRefuse(entityManager, assignedRoleNames);
            await UserRoleRecord.setUserRoles(entityManager, serviceAccount, roles);
            return apiKeyService.createKey(
                entityManager,
                serviceAccount,
                serviceAccount,
                true,
                {
                    name: label,
                    expiresInDays: null,
                    isReadOnly: false,
                },
            );
        },
    );
    const result: string = generated.token;
    return result;
}

// =====================================================================================================================
// create a real personal API key (for a user with no publish roles) in the test database and return its secret once.
export async function createPersonalApiKey(database: Database, isReadOnly: boolean = false): Promise<string> {
    const user: UserRecord = await testUsers.saveTestUser(
        database.entityManager(),
        {
            issuer: "https://authentik.test/application/o/packrat/",
            subject: "personal-key-fixture",
            username: "personal-key-fixture",
            name: "Personal Key Fixture",
            email: "personal-key-fixture@example.test",
        },
    );
    const apiKeyService: ApiKeyService = new ApiKeyService();
    const generated: NewApiKey = await database.entityManager().transactional(
        (entityManager: EntityManager) => apiKeyService.createKey(
            entityManager,
            user,
            user,
            false,
            {
                name: `workstation-${crypto.randomUUID().slice(0, 6)}`,
                expiresInDays: null,
                isReadOnly,
            },
        ),
    );
    const result: string = generated.token;
    return result;
}
