// this reads the audit log for the monitoring pages: one page of events at a time, newest first, each with the login
// of its actor, and a cursor that continues after the page, read in the transaction of the request that asks.
import * as z from "zod";
import type {EntityManager} from "@mikro-orm/sql";
import {Validation} from "@/core/validation/validation";
import {AuditLogEntity} from "@/core/audit/persistence/audit-log-entity";
import type {AuditActorType, AuditAuthMethod, AuditLogDetails, AuditLogEntityFilter} from "@/core/audit/persistence/audit-log-entity";
import {ApiKeyRecord} from "@quantgebra/barnowl-auth/apikey/ApiKeyRecord.js";
import {UserRecord} from "@quantgebra/barnowl-auth/UserRecord.js";

// =====================================================================================================================
// one audit event as the monitoring API sends it: the stored event, with dates as text and the login of its actor.
export type AuditLogJsonType = {
    // the event's sequence number in the log.
    id: number;
    // timestamp used to order and display an audit event.
    ts: string;
    // the ID linking audit records and other work from one HTTP request.
    requestId: string | null;
    // how the action's actor was authenticated or identified.
    actorType: AuditActorType;
    // internal account ID of the recorded actor, when known.
    actorUserId: string | null;
    // id of the API key that authenticated the action; null for other sign-in methods.
    actorApiKeyId: string | null;
    // display label ("<name> (<prefix>…)") of the API key when the key record still exists.
    actorApiKeyLabel: string | null;
    // whether the actor had administrator access when the action was recorded.
    isActorAdmin: boolean;
    // login name shown for the action's actor.
    actorLogin: string | null;
    // authentication method used for this request.
    authMethod: AuditAuthMethod | null;
    // name of the action recorded in the audit log.
    action: string;
    // the HTTP method, such as GET or PUT, saved for this request.
    method: string | null;
    // request path the action was made to, including its query string.
    path: string | null;
    // the HTTP status reported for the request or action.
    statusCode: number | null;
    // kind of resource affected, such as a Maven release or transaction.
    resourceType: string | null;
    // identifier of the affected resource, such as a package version, a file or a Maven coordinate.
    resourceId: string | null;
    // client IP address saved for auditing.
    ip: string | null;
    // client software description from the User-Agent header.
    userAgent: string | null;
    // elapsed request time in milliseconds.
    latencyMs: number | null;
    // stable error name used to identify and report a failure.
    errorCode: string | null;
    // extra facts about the action, saved as JSON.
    details: AuditLogDetails;
    // when the event was recorded.
    createdAt: string;
};

// =====================================================================================================================
// which events to list, as the monitoring page's request gives it: text fields and a cursor, checked before they
// become an AuditLogEntityFilter.
export type AuditLogFilterInput = {
    // encoded position used to request the next page of records.
    cursor?: string | null;
    // maximum number of records to return.
    limit?: number;
    // user or service responsible for the recorded operation.
    actor?: AuditActorType | null;
    // specific API key record ID to filter events by.
    apiKeyId?: string | null;
    // name of the action recorded in the audit log.
    action?: string | null;
    // kind of resource affected, such as a Maven release or transaction.
    resourceType?: string | null;
    // the HTTP status reported for the request or action.
    statusCode?: number | null;
    // start of a time range used when filtering records.
    from?: string | null;
    // end of a time range used when filtering records.
    to?: string | null;
    // text supplied to the search API.
    q?: string | null;
};

// =====================================================================================================================
// one page of audit events, newest first, and the cursor of the next page, null on the last.
export type AuditLogPage = {
    // records or links included in this collection.
    items: AuditLogJsonType[];
    // position for the next page, or null when no more records are available.
    nextCursor: string | null;
};

// =====================================================================================================================
// where a page of audit events ends: the timestamp and id of its last event.
type AuditLogCursor = {
    // timestamp used to order and display an audit event.
    ts: string;
    // sequence number of the last event on the page, which breaks timestamp ties.
    id: number;
};

// =====================================================================================================================
// this reads the audit log for the monitoring pages.
export class AuditLog {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // check stored details before handing them out; a damaged value is reported rather than trusted.
    private static details(value: unknown): AuditLogDetails {
        const result: AuditLogDetails = Validation.parse(
            z.record(z.string(), Validation.json),
            value ?? {},
            "invalid_audit_log_details",
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the event as the monitoring page shows it, with its actor's login and API key label when known.
    private static record(
        event: AuditLogEntity,
        logins: Map<string, string>,
        apiKeyLabels: Map<string, string>,
    ): AuditLogJsonType {
        let actorLogin: string | null = null;
        if (event.actorUserId !== null) {
            actorLogin = logins.get(event.actorUserId) ?? null;
        }
        let actorApiKeyLabel: string | null = null;
        if (event.actorApiKeyId !== null) {
            actorApiKeyLabel = apiKeyLabels.get(event.actorApiKeyId) ?? null;
        }
        const result: AuditLogJsonType = {
            id: event.id,
            ts: event.ts.toISOString(),
            requestId: event.requestId,
            actorType: event.actorType,
            actorUserId: event.actorUserId,
            actorApiKeyId: event.actorApiKeyId,
            actorApiKeyLabel,
            isActorAdmin: event.isActorAdmin,
            actorLogin,
            authMethod: event.authMethod,
            action: event.action,
            method: event.method,
            path: event.path,
            statusCode: event.statusCode,
            resourceType: event.resourceType,
            resourceId: event.resourceId,
            ip: event.ip,
            userAgent: event.userAgent,
            latencyMs: event.latencyMs,
            errorCode: event.errorCode,
            details: AuditLog.details(event.details),
            createdAt: event.ts.toISOString(),
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read a page cursor, "<timestamp>|<id>", or null when it is missing or malformed.
    private static decodeCursor(cursor: string | null | undefined): AuditLogCursor | null {
        let result: AuditLogCursor | null = null;
        if (cursor) {
            const separator: number = cursor.lastIndexOf("|");
            const hasTimestampAndId: boolean = separator > 0 && separator < cursor.length - 1;
            if (hasTimestampAndId) {
                const timestamp: Date = new Date(cursor.slice(0, separator));
                const id: number = Number(cursor.slice(separator + 1));
                const hasValidTimestamp: boolean = Number.isFinite(timestamp.getTime());
                const hasValidId: boolean = Number.isSafeInteger(id) && id >= 0;
                if (hasValidTimestamp && hasValidId) {
                    result = {
                        ts: timestamp.toISOString(),
                        id,
                    };
                }
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the cursor that continues after an event.
    private static encodeCursor(item: AuditLogJsonType): string {
        return `${item.ts}|${item.id}`;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the events to list, from the filters a page was asked with.
    private static filter(filters: AuditLogFilterInput): AuditLogEntityFilter {
        const cursor: AuditLogCursor | null = AuditLog.decodeCursor(filters.cursor);
        const before: AuditLogEntityFilter = {};
        if (cursor !== null) {
            before.before = {
                ts: new Date(cursor.ts),
                id: cursor.id,
            };
        }
        const result: AuditLogEntityFilter = {
            ...before,
            ...(filters.actor ? {actorType: filters.actor} : {}),
            ...(filters.apiKeyId ? {actorApiKeyId: filters.apiKeyId} : {}),
            ...(filters.action ? {action: filters.action} : {}),
            ...(filters.resourceType ? {resourceType: filters.resourceType} : {}),
            ...(filters.statusCode != null ? {statusCode: filters.statusCode} : {}),
            ...(filters.from ? {from: new Date(filters.from)} : {}),
            ...(filters.to ? {to: new Date(filters.to)} : {}),
            ...(filters.q ? {text: filters.q} : {}),
        };
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // one page of events matching the filters, newest first, with the cursor of the next page.
    async list(entityManager: EntityManager, filters: AuditLogFilterInput): Promise<AuditLogPage> {
        const limit: number = Math.min(Math.max(filters.limit || 50, 1), 200);
        const events: AuditLogEntity[] = await AuditLogEntity.listRecent(entityManager, AuditLog.filter(filters), limit + 1);
        const actorIds: string[] = events.flatMap((event) => event.actorUserId !== null ? [event.actorUserId] : []);
        const actors: Map<string, UserRecord> = await UserRecord.listByIds(entityManager, actorIds);
        const logins: Map<string, string> = new Map([...actors].map(([id, user]) => [id, user.username]));
        const hasApiKeyEvents: boolean = events.some((event) => event.actorApiKeyId !== null);
        const apiKeyLabels: Map<string, string> = new Map();
        if (hasApiKeyEvents) {
            const allKeys: ApiKeyRecord[] = await ApiKeyRecord.listAll(entityManager);
            for (const key of allKeys) {
                apiKeyLabels.set(key.id, `${key.name} (${key.prefix}…)`);
            }
        }
        const slicedEvents: AuditLogEntity[] = events.slice(0, limit);
        const items: AuditLogJsonType[] = slicedEvents.map((event) => AuditLog.record(event, logins, apiKeyLabels));
        const hasMore: boolean = events.length > limit;
        const result: AuditLogPage = {
            items,
            nextCursor: hasMore ? AuditLog.encodeCursor(items[items.length - 1]) : null,
        };
        return result;
    }
}
