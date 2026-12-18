// this file checks the audit log against a real database: recorded details come back as written, a damaged details
// value is reported, the search matches resources, details and actors ignoring case, and pages follow on from their
// cursor.
import {afterAll, beforeEach, describe, expect, it} from "vitest";
import {AuditLog} from "@/core/audit/audit-log";
import type {AuditLogPage} from "@/core/audit/audit-log";
import {AuditLogEntity} from "@/core/audit/persistence/audit-log-entity";
import type {AuditLogEntityInput} from "@/core/audit/persistence/audit-log-entity";
import type {UserRecord} from "@quantgebra/barnowl-auth/UserRecord.js";
import * as testUsers from "@/tests/support/test-users";
import {TestDatabase} from "@/tests/support/test-database";
import type {EntityManager} from "@mikro-orm/sql";

// the database the events are recorded in, cleared before each test.
const testDatabase: TestDatabase = new TestDatabase();
// the audit log under test.
const auditLog: AuditLog = new AuditLog();

// ---------------------------------------------------------------------------------------------------------------------
// record one event; the fields left out are empty.
async function record(event: Partial<AuditLogEntityInput> & Pick<AuditLogEntityInput, "actorType" | "action">): Promise<void> {
    await testDatabase.entityManager().transactional(async (entityManager: EntityManager): Promise<void> => {
        AuditLogEntity.create(
            entityManager,
            {
                requestId: null,
                actorUserId: null,
                actorApiKeyId: null,
                isActorAdmin: false,
                authMethod: null,
                method: null,
                path: null,
                statusCode: null,
                resourceType: null,
                resourceId: null,
                ip: null,
                userAgent: null,
                latencyMs: null,
                errorCode: null,
                details: {},
                ...event,
            },
        );
    });
}

beforeEach(async () => {
    await testDatabase.reset();
});

afterAll(async () => {
    await testDatabase.close();
});

describe("audit log", () => {
    it("returns recorded details as they were written", async () => {
        await record({
            actorType: "system",
            action: "TESTED",
            statusCode: 200,
            details: {
                labels: ["one", "two"],
                succeeded: true,
            },
        });
        const result: AuditLogPage = await auditLog.list(testDatabase.entityManager().fork(), {});
        expect(result.items).toHaveLength(1);
        expect(result.items[0]).toMatchObject({
            actorType: "system",
            action: "TESTED",
            statusCode: 200,
            details: {
                labels: ["one", "two"],
                succeeded: true,
            },
        });
    });

    it("rejects a non-object details value read from the database", async () => {
        await record({
            actorType: "system",
            action: "TESTED",
        });
        await testDatabase.query("UPDATE audit_logs SET details = $1", ['["invalid"]']);
        await expect(auditLog.list(testDatabase.entityManager().fork(), {})).rejects.toThrow("invalid_audit_log_details");
    });

    it("searches resources, details and actor logins ignoring case", async () => {
        const alice: UserRecord = await testUsers.saveTestUser(testDatabase.entityManager(), {
            issuer: "https://issuer.test/",
            subject: "alice",
            username: "Alice",
        });
        await record({
            actorType: "session_user",
            actorUserId: alice.id,
            action: "SIGNED_IN",
        });
        await record({
            actorType: "system",
            action: "PUBLISHED",
            resourceId: "com.Example:Demo:1.0.0",
        });
        await record({
            actorType: "system",
            action: "CLEANED",
            details: {note: "Swept Blobs"},
        });
        const byActor: AuditLogPage = await auditLog.list(testDatabase.entityManager().fork(), {q: "ALICE"});
        expect(byActor.items.map((item) => item.action)).toEqual(["SIGNED_IN"]);
        expect(byActor.items[0].actorLogin).toBe("Alice");
        expect((await auditLog.list(testDatabase.entityManager().fork(), {q: "example:demo"})).items.map((item) => item.action)).toEqual(["PUBLISHED"]);
        expect((await auditLog.list(testDatabase.entityManager().fork(), {q: "swept blobs"})).items.map((item) => item.action)).toEqual(["CLEANED"]);
    });

    it("pages newest first, each page continuing from the last one's cursor", async () => {
        for (const action of ["FIRST", "SECOND", "THIRD"]) {
            await record({
                actorType: "system",
                action,
            });
        }
        const first: AuditLogPage = await auditLog.list(testDatabase.entityManager().fork(), {limit: 2});
        expect(first.items.map((item) => item.action)).toEqual(["THIRD", "SECOND"]);
        const second: AuditLogPage = await auditLog.list(testDatabase.entityManager().fork(), {
            limit: 2,
            cursor: first.nextCursor,
        });
        expect(second.items.map((item) => item.action)).toEqual(["FIRST"]);
        expect(second.nextCursor).toBeNull();
    });
});
