// this file checks audit service behavior. These tests help catch changes that would break callers or stored data.
// the cases include: drains pending persistence while keeping failures out of the audited operation.

import {TestDatabase} from "@/tests/support/test-database";
import {describe, expect, it, MockInstance, vi} from "vitest";
import {RequestFacts, AuditService} from "@/core/audit/audit-service";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
// example request identity and address attached to the audit events in this test.
const requestFacts: RequestFacts = {
    requestId: "request-one",
    actor: {
        type: "api_key_user",
        isAdmin: false,
    },
    authMethod: "api_key",
    method: "PUT",
    path: "/maven/example.jar",
    statusCode: 200,
    ip: null,
    userAgent: null,
    latencyMs: 5,
};

describe("AuditService lifecycle", () => {
    it("drains pending persistence while keeping failures out of the audited operation", async () => {
        // check this behavior: drains pending persistence while keeping failures out of the audited operation.
        // the event's transaction waits until the test lets it go on, and then fails.
        let release: () => void = () => {throw new Error("write_not_started");};
        const pending: Promise<void> = new Promise<void>((resolve) => {release = resolve;});
        const entityManager: EntityManager = new TestDatabase().entityManager();
        const transactional: MockInstance = vi.spyOn(entityManager, "transactional").mockImplementation(async () => {
            await pending;
            throw new Error("database_offline");
        });
        const auditService: AuditService = new AuditService(entityManager);
        expect(() => auditService.record(requestFacts, {action: "MAVEN_RELEASE_CREATED", statusCode: 201})).not.toThrow();
        let isDrained: boolean = false;
        const draining: Promise<void> = auditService.drain().then(() => {isDrained = true;});
        await Promise.resolve();
        expect(isDrained).toBe(false);
        release();
        await draining;
        expect(isDrained).toBe(true);
        expect(transactional).toHaveBeenCalledTimes(1);
    });
});
