// this serves the administrator audit page and its log data. It turns URL filters into a log query and returns the
// result in the format the browser expects.

import type {Request, Response} from "express";
import express from "express";
import type {AuditLog, AuditLogFilterInput, AuditLogPage} from "@/core/audit/audit-log";
import type {AuditActorType} from "@/core/audit/persistence/audit-log-entity";
import type {PageRenderer} from "@/http/pages/page-renderer";
import type {EntityManager} from "@mikro-orm/sql";
import * as requestEntityManagers from "@quantgebra/barnowl-http/RequestEntityManagers.js";

// accepted names for the kinds of people or programs that perform an action.
const AUDIT_ACTOR_TYPES: readonly string[] = [
    "session_user",
    "api_key_user",
    "system",
    "anonymous",
];

// =====================================================================================================================
// this serves the administrator audit page and its log data.
export class MonitoringController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // server entity manager; request transactions use the request fork.
    private readonly entityManager: EntityManager;
    // SQL repository used by the monitoring endpoints.
    private readonly auditLog: AuditLog;
    // page body markup rendered inside the shared shell; it has no values to fill.
    private readonly content: string;
    // renders the page inside the shared shell.
    private readonly pageRenderer: PageRenderer;

    // -----------------------------------------------------------------------------------------------------------------
    // keep the audit repository and load the page fragment once, so a missing file fails at startup.
    constructor(entityManager: EntityManager, auditLog: AuditLog, pageRenderer: PageRenderer) {
        this.entityManager = entityManager;
        this.auditLog = auditLog;
        this.content = pageRenderer.template<object>("monitoring.html").render({});
        this.pageRenderer = pageRenderer;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // send the administrator audit-log page inside the shared shell.
    private showMonitoring(req: Request, res: Response): void {
        res.type("html").send(this.pageRenderer.page({
            title: "Monitoring",
            content: this.content,
            actor: req.auth,
            current: {moduleName: "monitoring"},
            breadcrumbs: [
                {label: "Monitoring"},
            ],
            pageScript: "/js/monitoring/audit-log-page.js",
        }));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read an optional whole-number query value, or return null when it is absent or unusable.
    private parseOptionalInt(value: unknown): number | null {
        let result: number | null = null;
        if (typeof value === "string" && value.trim()) {
            const parsed: number = Number(value);
            result = Number.isFinite(parsed) ? parsed : null;
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // accept only known audit actor names before using an HTTP query as a filter.
    private parseAuditActor(value: unknown): AuditActorType | null {
        let result: AuditActorType | null = null;
        if (typeof value === "string" && AUDIT_ACTOR_TYPES.includes(value)) {
            result = value as AuditActorType;
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read the log filters, request a page of audit records, and send the page as JSON.
    private async listLogs(req: Request, res: Response): Promise<void> {
        try {
            let apiKeyId: string | null = null;
            if (typeof req.query.apiKeyId === "string") {
                const trimmedApiKeyId: string = req.query.apiKeyId.trim();
                if (trimmedApiKeyId !== "") {
                    apiKeyId = trimmedApiKeyId;
                }
            }
            const filters: AuditLogFilterInput = {
                cursor: typeof req.query.cursor === "string" ? req.query.cursor : null,
                limit: this.parseOptionalInt(req.query.limit) || 50,
                actor: this.parseAuditActor(req.query.actor),
                apiKeyId,
                action: typeof req.query.action === "string" ? req.query.action : null,
                resourceType: typeof req.query.resourceType === "string" ? req.query.resourceType : null,
                statusCode: this.parseOptionalInt(req.query.statusCode),
                from: typeof req.query.from === "string" ? req.query.from : null,
                to: typeof req.query.to === "string" ? req.query.to : null,
                q: typeof req.query.q === "string" ? req.query.q : null,
            };
            const result: AuditLogPage = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.auditLog.list(entityManager, filters),
            );
            res.json(result);
        } catch (error: unknown) {
            res.status(500).json({
                error: "monitoring_query_failed",
                details: error instanceof Error ? error.message : String(error),
            });
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // connect this controller's URL paths to its request handlers and return the Express router.
    createRouter(): express.Router {
        const result: express.Router = express.Router();


        result.get("/monitoring", this.showMonitoring.bind(this));

        result.get("/api/monitoring/logs", this.listLogs.bind(this));

        return result;
    }
}
