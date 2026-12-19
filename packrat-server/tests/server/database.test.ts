// this file checks the database class: a SQLite file is created under its folder, reopened without changes, and
// enforces foreign keys, which SQLite does only when the connection switches them on. It also keeps the records of the
// auth package.
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {ForeignKeyConstraintViolationException} from "@mikro-orm/core";
import {MikroORM, NodeSqliteDialect, SqliteDriver} from "@mikro-orm/sql";
import type {EntityManager} from "@mikro-orm/sql";
import {Database} from "@/database";
import {RepositoryEntitySchema} from "@/core/namespace/repository-entity";
import {AuditLog} from "@/core/audit/audit-log";
import type {AuditLogPage} from "@/core/audit/audit-log";
import {AuditLogEntity} from "@/core/audit/persistence/audit-log-entity";
import {ApiKeyRecord} from "@quantgebra/barnowl-auth/apikey/ApiKeyRecord.js";
import {LoginSessionRecord} from "@quantgebra/barnowl-auth/LoginSessionRecord.js";
import {RoleRecord} from "@quantgebra/barnowl-rbac/RoleRecord.js";
import {UserRoleRecord} from "@quantgebra/barnowl-rbac/UserRoleRecord.js";
import {UserRecord} from "@quantgebra/barnowl-auth/UserRecord.js";

// =====================================================================================================================
// execute raw SQLite statements on a file before Database.open upgrades its schema.
async function seedLegacySqliteDatabase(filePath: string, statements: string[]): Promise<void> {
    const rawOrm: MikroORM = new MikroORM({
        driver: SqliteDriver,
        dbName: filePath,
        driverOptions: new NodeSqliteDialect(filePath),
        entities: [RepositoryEntitySchema],
    });
    try {
        const connection: ReturnType<EntityManager["getConnection"]> = rawOrm.em.getConnection();
        for (const statement of statements) {
            await connection.execute(statement);
        }
    }
    finally {
        await rawOrm.close();
    }
}

// temporary folder holding the database file.
let root: string;

beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "packrat-database-"));
});

afterEach(async () => {
    await fs.rm(root, {recursive: true, force: true});
});

describe("database", () => {
    it("creates a SQLite file under the data root, reopens it, and enforces foreign keys", async () => {
        const filePath: string = path.join(root, "nested", "packrat.db");
        const first: Database = await Database.open(null, filePath);
        await first.close();
        const database: Database = await Database.open(null, filePath);
        try {
            expect((await fs.stat(filePath)).isFile()).toBe(true);
            const orphan: Promise<void> = database.entityManager().transactional(async (entityManager: EntityManager): Promise<void> => {
                AuditLogEntity.create(
                    entityManager,
                    {
                        requestId: null,
                        actorType: "session_user",
                        actorUserId: "no-such-user",
                        actorApiKeyId: null,
                        isActorAdmin: false,
                        authMethod: "session",
                        action: "TEST",
                        method: "GET",
                        path: "/",
                        statusCode: 200,
                        resourceType: null,
                        resourceId: null,
                        ip: null,
                        userAgent: null,
                        latencyMs: 1,
                        errorCode: null,
                        details: {},
                    },
                );
            });
            await expect(orphan).rejects.toBeInstanceOf(ForeignKeyConstraintViolationException);
        }
        finally {
            await database.close();
        }
    });

    it("keeps the users and roles of the auth package, which are there again when it is reopened", async () => {
        const filePath: string = path.join(root, "packrat.db");
        const first: Database = await Database.open(null, filePath);
        try {
            await first.entityManager().transactional(async (entityManager: EntityManager): Promise<void> => {
                const user: UserRecord = UserRecord.create(entityManager, {
                    id: "user-1",
                    issuer: "local",
                    subject: "user-1",
                    username: "admin",
                    displayName: "Administrator",
                    email: null,
                    isDisabled: false,
                    createdAt: new Date(),
                });
                await RoleRecord.createMissing(entityManager, ["administrators"]);
                const roles: RoleRecord[] = await RoleRecord.listByNamesOrRefuse(entityManager, ["administrators"]);
                await UserRoleRecord.setUserRoles(entityManager, user, roles);
            });
        }
        finally {
            await first.close();
        }
        const reopened: Database = await Database.open(null, filePath);
        try {
            const entityManager: EntityManager = reopened.entityManager().fork();
            const user: UserRecord | null = await UserRecord.findByIssuerAndSubject(entityManager, "local", "user-1");
            expect(user?.username).toBe("admin");
            expect(await UserRoleRecord.roleNamesByUser(entityManager, "user-1")).toEqual(["administrators"]);
        }
        finally {
            await reopened.close();
        }
    });

    it("refuses a DATABASE_URL that is not Postgres", async () => {
        await expect(Database.open("mysql://localhost/packrat", path.join(root, "unused.db"))).rejects.toThrow("postgres://");
    });

    it("upgrades an existing pre-unification SQLite database whose audit_logs had a foreign key to upload_keys", async () => {
        const filePath: string = path.join(root, "legacy-packrat.db");
        await seedLegacySqliteDatabase(
            filePath,
            [
                `CREATE TABLE \`app_user\` (
                    \`id\` text not null primary key,
                    \`issuer\` text not null,
                    \`subject\` text not null,
                    \`username\` text not null,
                    \`display_name\` text not null,
                    \`email\` text null,
                    \`is_disabled\` integer not null default false,
                    \`created_at\` datetime not null,
                    \`last_login_at\` datetime null
                )`,
                "INSERT INTO `app_user` VALUES ('u1', 'local', 'u1', 'admin', 'Administrator', null, 0, '2026-01-01T00:00:00.000Z', null)",
                `CREATE TABLE \`app_api_key\` (
                    \`id\` text not null primary key,
                    \`token_hash\` text not null,
                    \`prefix\` text not null,
                    \`name\` text not null,
                    \`user_id\` text not null,
                    \`created_by\` text not null,
                    \`created_at\` datetime not null,
                    \`expires_at\` datetime null,
                    \`last_used_at\` datetime null
                )`,
                "INSERT INTO `app_api_key` VALUES ('k1', 'hash-1', 'pr_abc12', 'personal', 'u1', 'u1', '2026-01-01T00:00:00.000Z', null, null)",
                `CREATE TABLE \`repositories\` (
                    \`id\` text not null primary key,
                    \`module_name\` text not null,
                    \`repository_name\` text not null,
                    \`created_at\` datetime not null
                )`,
                "INSERT INTO `repositories` VALUES ('repo1', 'maven', 'releases', '2026-01-01T00:00:00.000Z')",
                `CREATE TABLE "upload_keys" (
                    \`id\` text not null primary key,
                    \`key_id\` text not null,
                    \`key_prefix\` text not null,
                    \`secret_hash\` text not null,
                    \`hash_version\` text not null,
                    \`label\` text not null,
                    \`last4\` text null,
                    \`created_by\` text not null,
                    \`last_used_at\` datetime null,
                    \`revoked_at\` datetime null,
                    \`created_at\` datetime not null,
                    \`updated_at\` datetime not null,
                    \`deleted_at\` datetime null,
                    \`is_every_repository_allowed\` integer not null,
                    constraint \`upload_keys_created_by_foreign\` foreign key (\`created_by\`) references \`app_user\` (\`id\`)
                )`,
                "INSERT INTO \"upload_keys\" VALUES ('uk1', '0123456789abcdef', 'mob_0123456789abcdef', 'secret-hash', 'sha256-v1', 'ci-deploy', 'cdef', 'u1', null, null, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', null, 1)",
                `CREATE TABLE "upload_key_repositories" (
                    \`id\` text not null primary key,
                    \`upload_key_id\` text not null,
                    \`repository_id\` text not null,
                    \`path_within\` text not null,
                    constraint \`upload_key_repositories_upload_key_id_foreign\`
                        foreign key (\`upload_key_id\`) references \`upload_keys\` (\`id\`) on delete cascade,
                    constraint \`upload_key_repositories_repository_id_foreign\`
                        foreign key (\`repository_id\`) references \`repositories\` (\`id\`)
                )`,
                "INSERT INTO \"upload_key_repositories\" VALUES ('ukr1', 'uk1', 'repo1', '')",
                `CREATE TABLE "audit_logs" (
                    \`id\` integer not null primary key autoincrement,
                    \`ts\` datetime not null,
                    \`request_id\` text null,
                    \`actor_type\` text not null,
                    \`actor_user_id\` text null,
                    \`actor_api_key_id\` text null,
                    \`actor_upload_key_id\` text null,
                    \`is_actor_admin\` integer not null,
                    \`auth_method\` text null,
                    \`action\` text not null,
                    \`method\` text null,
                    \`path\` text null,
                    \`status_code\` integer null,
                    \`resource_type\` text null,
                    \`resource_id\` text null,
                    \`ip\` text null,
                    \`user_agent\` text null,
                    \`latency_ms\` integer null,
                    \`error_code\` text null,
                    \`details\` json not null,
                    constraint \`audit_logs_actor_user_id_foreign\`
                        foreign key (\`actor_user_id\`) references \`app_user\` (\`id\`) on delete set null,
                    constraint \`audit_logs_actor_api_key_id_foreign\`
                        foreign key (\`actor_api_key_id\`) references \`app_api_key\` (\`id\`) on delete set null,
                    constraint \`audit_logs_actor_upload_key_id_foreign\`
                        foreign key (\`actor_upload_key_id\`) references \`upload_keys\` (\`id\`) on delete set null
                )`,
                "CREATE INDEX `audit_logs_actor_upload_key_id_index` on `audit_logs` (`actor_upload_key_id`)",
                `INSERT INTO "audit_logs" (
                    \`id\`, \`ts\`, \`request_id\`, \`actor_type\`, \`actor_user_id\`, \`actor_api_key_id\`,
                    \`actor_upload_key_id\`, \`is_actor_admin\`, \`auth_method\`, \`action\`, \`method\`, \`path\`,
                    \`status_code\`, \`resource_type\`, \`resource_id\`, \`ip\`, \`user_agent\`, \`latency_ms\`,
                    \`error_code\`, \`details\`
                ) VALUES (
                    7, '2026-06-01T12:00:00.000Z', 'req-7', 'upload_client_key', null, null,
                    'uk1', 0, 'upload_key', 'TRANSACTION_COMMITTED', 'POST', '/transactions/t1/commit',
                    200, 'transaction', 't1', '127.0.0.1', 'packrat-cli', 12,
                    null, '{"mount":"/maven/releases"}'
                )`,
            ],
        );

        const upgraded: Database = await Database.open(null, filePath);
        try {
            const page: AuditLogPage = await upgraded.entityManager().transactional(
                (entityManager: EntityManager) => new AuditLog().list(entityManager, {}),
            );
            expect(page.items).toHaveLength(1);
            expect(page.items[0]).toMatchObject({
                id: 7,
                actorType: "api_key_user",
                authMethod: "api_key",
                action: "TRANSACTION_COMMITTED",
            });

            const existingKey: ApiKeyRecord | null = await upgraded.entityManager().transactional(
                (entityManager: EntityManager) => ApiKeyRecord.findById(entityManager, "k1"),
            );
            expect(existingKey?.isReadOnly).toBe(false);

            const inserted: AuditLogEntity = await upgraded.entityManager().transactional(
                async (entityManager: EntityManager): Promise<AuditLogEntity> => {
                    return AuditLogEntity.create(
                        entityManager,
                        {
                            requestId: "req-8",
                            actorType: "session_user",
                            actorUserId: "u1",
                            actorApiKeyId: null,
                            isActorAdmin: true,
                            authMethod: "session",
                            action: "LOGIN",
                            method: "POST",
                            path: "/auth/login",
                            statusCode: 303,
                            resourceType: null,
                            resourceId: null,
                            ip: "127.0.0.1",
                            userAgent: "browser",
                            latencyMs: 4,
                            errorCode: null,
                            details: {},
                        },
                    );
                },
            );
            expect(inserted.id).toBeGreaterThan(7);

            const invalidFkInsert: Promise<void> = upgraded.entityManager().transactional(
                async (entityManager: EntityManager): Promise<void> => {
                    AuditLogEntity.create(
                        entityManager,
                        {
                            requestId: null,
                            actorType: "session_user",
                            actorUserId: "missing-user",
                            actorApiKeyId: null,
                            isActorAdmin: false,
                            authMethod: "session",
                            action: "BAD_FK",
                            method: "GET",
                            path: "/",
                            statusCode: 200,
                            resourceType: null,
                            resourceId: null,
                            ip: null,
                            userAgent: null,
                            latencyMs: 1,
                            errorCode: null,
                            details: {},
                        },
                    );
                },
            );
            await expect(invalidFkInsert).rejects.toBeInstanceOf(ForeignKeyConstraintViolationException);
        }
        finally {
            await upgraded.close();
        }

        // reopening a second time must be a clean no-op
        const reopened: Database = await Database.open(null, filePath);
        await reopened.close();
    });

    it("recovers a half-upgraded SQLite database where upload_keys was dropped before audit_logs was rebuilt", async () => {
        const filePath: string = path.join(root, "half-upgraded-packrat.db");
        await seedLegacySqliteDatabase(
            filePath,
            [
                "pragma foreign_keys = off",
                `CREATE TABLE \`app_user\` (
                    \`id\` text not null primary key,
                    \`issuer\` text not null,
                    \`subject\` text not null,
                    \`username\` text not null,
                    \`display_name\` text not null,
                    \`email\` text null,
                    \`is_disabled\` integer not null default false,
                    \`created_at\` datetime not null,
                    \`last_login_at\` datetime null,
                    \`provider\` text null,
                    \`groups\` json null
                )`,
                "INSERT INTO `app_user` VALUES ('u1', 'local', 'u1', 'admin', 'Administrator', null, 0, '2026-01-01T00:00:00.000Z', null, null, null)",
                `CREATE TABLE \`app_api_key\` (
                    \`id\` text not null primary key,
                    \`token_hash\` text not null,
                    \`prefix\` text not null,
                    \`name\` text not null,
                    \`user_id\` text not null,
                    \`created_by\` text not null,
                    \`created_at\` datetime not null,
                    \`expires_at\` datetime null,
                    \`last_used_at\` datetime null,
                    \`is_read_only\` integer not null default false
                )`,
                `CREATE TABLE "audit_logs" (
                    \`id\` integer not null primary key autoincrement,
                    \`ts\` datetime not null,
                    \`request_id\` text null,
                    \`actor_type\` text not null,
                    \`actor_user_id\` text null,
                    \`actor_api_key_id\` text null,
                    \`actor_upload_key_id\` text null,
                    \`is_actor_admin\` integer not null,
                    \`auth_method\` text null,
                    \`action\` text not null,
                    \`method\` text null,
                    \`path\` text null,
                    \`status_code\` integer null,
                    \`resource_type\` text null,
                    \`resource_id\` text null,
                    \`ip\` text null,
                    \`user_agent\` text null,
                    \`latency_ms\` integer null,
                    \`error_code\` text null,
                    \`details\` json not null,
                    constraint \`audit_logs_actor_user_id_foreign\`
                        foreign key (\`actor_user_id\`) references \`app_user\` (\`id\`) on delete set null,
                    constraint \`audit_logs_actor_api_key_id_foreign\`
                        foreign key (\`actor_api_key_id\`) references \`app_api_key\` (\`id\`) on delete set null,
                    constraint \`audit_logs_actor_upload_key_id_foreign\`
                        foreign key (\`actor_upload_key_id\`) references \`upload_keys\` (\`id\`) on delete set null
                )`,
                `INSERT INTO "audit_logs" (
                    \`id\`, \`ts\`, \`actor_type\`, \`actor_upload_key_id\`, \`is_actor_admin\`, \`auth_method\`,
                    \`action\`, \`details\`
                ) VALUES (
                    3, '2026-06-01T12:00:00.000Z', 'upload_client_key', 'uk-dropped', 0, 'upload_key',
                    'TRANSACTION_STARTED', '{}'
                )`,
            ],
        );

        const recovered: Database = await Database.open(null, filePath);
        try {
            const page: AuditLogPage = await recovered.entityManager().transactional(
                (entityManager: EntityManager) => new AuditLog().list(entityManager, {}),
            );
            expect(page.items).toHaveLength(1);
            expect(page.items[0]).toMatchObject({
                id: 3,
                actorType: "api_key_user",
                authMethod: "api_key",
                action: "TRANSACTION_STARTED",
            });
        }
        finally {
            await recovered.close();
        }
    });

    it("upgrades a pre-0.1.0 app_login_session table without id via BarnOwl AuthMigrations", async () => {
        const filePath: string = path.join(root, "legacy-login-session-packrat.db");
        await seedLegacySqliteDatabase(
            filePath,
            [
                `CREATE TABLE \`app_user\` (
                    \`id\` text not null primary key,
                    \`issuer\` text not null,
                    \`subject\` text not null,
                    \`username\` text not null,
                    \`display_name\` text not null,
                    \`email\` text null,
                    \`is_disabled\` integer not null default false,
                    \`created_at\` datetime not null,
                    \`last_login_at\` datetime null,
                    \`provider\` text null,
                    \`groups\` json null
                )`,
                "INSERT INTO `app_user` VALUES ('u1', 'local', 'u1', 'admin', 'Administrator', null, 0, '2026-01-01T00:00:00.000Z', null, null, null)",
                `CREATE TABLE \`app_login_session\` (
                    \`token_hash\` text not null primary key,
                    \`user_id\` text not null,
                    \`provider\` text not null,
                    \`groups\` json not null,
                    \`csrf_token\` text not null,
                    \`created_at\` datetime not null,
                    \`expires_at\` datetime not null
                )`,
                "INSERT INTO `app_login_session` VALUES ('legacy-hash', 'u1', 'local', '[]', 'csrf-1', '2026-12-18T00:00:00.000Z', '2026-12-19T00:00:00.000Z')",
                "CREATE TABLE `app_login_session__temp_alter` (`id` text not null primary key)",
            ],
        );

        const upgraded: Database = await Database.open(null, filePath);
        try {
            const preservedUser: UserRecord | null = await upgraded.entityManager().transactional(
                (entityManager: EntityManager) => UserRecord.findById(entityManager, "u1"),
            );
            expect(preservedUser?.username).toBe("admin");

            const session: LoginSessionRecord = await upgraded.entityManager().transactional(
                (entityManager: EntityManager) => LoginSessionRecord.create(
                    entityManager,
                    {
                        token: "fresh-packrat-session-token",
                        userId: "u1",
                        providerId: "local",
                        providerGroupNames: [],
                        csrfToken: "fresh-csrf",
                        createdAt: new Date("2026-12-18T12:00:00.000Z"),
                        expiresAt: new Date("2026-12-18T20:00:00.000Z"),
                    },
                ),
            );
            expect(session.id).toMatch(/^[0-9a-f-]{36}$/);
        }
        finally {
            await upgraded.close();
        }

        const reopened: Database = await Database.open(null, filePath);
        try {
            const sessions: LoginSessionRecord[] = await reopened.entityManager().transactional(
                (entityManager: EntityManager) => LoginSessionRecord.listNewestFirst(entityManager),
            );
            expect(sessions).toHaveLength(1);
            expect(sessions[0]?.userId).toBe("u1");
        }
        finally {
            await reopened.close();
        }
    });
});
