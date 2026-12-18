// this is one audit event, how it is stored, and how events are found. Events are only ever added: nothing in the
// application updates or deletes them.
import {EntitySchema, sql} from "@mikro-orm/core";
import type {FilterQuery} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";
import {UserRecord} from "@quantgebra/barnowl-auth/UserRecord.js";

// =====================================================================================================================
// the kinds of actor the audit log tells apart; "system" is the server acting on its own.
export type AuditActorType = "session_user" | "api_key_user" | "system" | "anonymous";

// =====================================================================================================================
// how the actor of an audit event proved who they were.
export type AuditAuthMethod = "session" | "api_key" | "none";

// =====================================================================================================================
// a value allowed in an audit event's details: JSON scalars and arrays of them.
export type AuditLogDetailValue = string | number | boolean | null | AuditLogDetailValue[] | AuditLogDetails;

// =====================================================================================================================
// free-form details of an audit event, stored as JSON.
export type AuditLogDetails = {
    [key: string]: AuditLogDetailValue;
};

// =====================================================================================================================
// what an audit event is recorded with.
export type AuditLogEntityInput = {
    requestId: string | null;
    actorType: AuditActorType;
    actorUserId: string | null;
    actorApiKeyId: string | null;
    isActorAdmin: boolean;
    authMethod: AuditAuthMethod | null;
    action: string;
    method: string | null;
    path: string | null;
    statusCode: number | null;
    resourceType: string | null;
    resourceId: string | null;
    ip: string | null;
    userAgent: string | null;
    latencyMs: number | null;
    errorCode: string | null;
    details: AuditLogDetails;
};

// =====================================================================================================================
// which events to list; every field left out matches every event.
export type AuditLogEntityFilter = {
    // only events before this one in the log's order: an earlier time, or the same time and a lower number.
    before?: {
        ts: Date;
        id: number;
    };
    actorType?: AuditActorType;
    actorApiKeyId?: string;
    action?: string;
    resourceType?: string;
    statusCode?: number;
    // only events at or after this time.
    from?: Date;
    // only events at or before this time.
    to?: Date;
    // only events that mention the text, ignoring case: in the resource, the action, the details, or the login of the
    // actor.
    text?: string;
};

// =====================================================================================================================
export class AuditLogEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // make one event in the caller's transaction, which records it when it commits.
    static create(entityManager: EntityManager, input: AuditLogEntityInput): AuditLogEntity {
        const result: AuditLogEntity = new AuditLogEntity(input);
        entityManager.persist(result);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the condition matching events that mention the text, ignoring case; an actor matches by the login of their user.
    private static async textCondition(entityManager: EntityManager, text: string): Promise<FilterQuery<AuditLogEntity>> {
        const lowered: string = text.toLowerCase();
        const pattern: string = `%${lowered}%`;
        const users: UserRecord[] = await UserRecord.listAll(entityManager);
        const actorIds: string[] = users.filter((user) => user.username.toLowerCase().includes(lowered)).map((user) => user.id);
        const result: FilterQuery<AuditLogEntity> = {
            $or: [
                {[sql`lower(coalesce(resource_id, ''))`]: {$like: pattern}},
                {[sql.lower("action")]: {$like: pattern}},
                {[sql`lower(cast(details as text))`]: {$like: pattern}},
                {actorUserId: {$in: actorIds}},
            ],
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // at most the given number of events that fit the filter, the newest first.
    static async listRecent(entityManager: EntityManager, filter: AuditLogEntityFilter, limit: number): Promise<AuditLogEntity[]> {
        const conditions: FilterQuery<AuditLogEntity>[] = [];
        if (filter.before !== undefined) {
            conditions.push({
                $or: [
                    {ts: {$lt: filter.before.ts}},
                    {
                        ts: filter.before.ts,
                        id: {$lt: filter.before.id},
                    },
                ],
            });
        }
        if (filter.actorType !== undefined) {
            conditions.push({actorType: filter.actorType});
        }
        if (filter.actorApiKeyId !== undefined) {
            conditions.push({actorApiKeyId: filter.actorApiKeyId});
        }
        if (filter.action !== undefined) {
            conditions.push({action: filter.action});
        }
        if (filter.resourceType !== undefined) {
            conditions.push({resourceType: filter.resourceType});
        }
        if (filter.statusCode !== undefined) {
            conditions.push({statusCode: filter.statusCode});
        }
        if (filter.from !== undefined) {
            conditions.push({ts: {$gte: filter.from}});
        }
        if (filter.to !== undefined) {
            conditions.push({ts: {$lte: filter.to}});
        }
        if (filter.text !== undefined) {
            conditions.push(await AuditLogEntity.textCondition(entityManager, filter.text));
        }
        const result: AuditLogEntity[] = await entityManager.find(
            AuditLogEntity,
            {$and: conditions},
            {
                orderBy: {
                    ts: "desc",
                    id: "desc",
                },
                limit,
            },
        );
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the event's number, assigned by the database in the order events are recorded.
    readonly id!: number;
    // when the event happened.
    readonly ts: Date;
    // the request the event belongs to.
    readonly requestId: string | null;
    // what kind of actor caused the event.
    readonly actorType: AuditActorType;
    // the signed-in user or key owner, when there is one.
    readonly actorUserId: string | null;
    // the API key used, when there is one.
    readonly actorApiKeyId: string | null;
    // whether the actor was an administrator.
    readonly isActorAdmin: boolean;
    // how the actor authenticated.
    readonly authMethod: AuditAuthMethod | null;
    // what happened.
    readonly action: string;
    // the request's HTTP method.
    readonly method: string | null;
    // the request's path.
    readonly path: string | null;
    // the response's HTTP status.
    readonly statusCode: number | null;
    // the kind of thing acted on.
    readonly resourceType: string | null;
    // the thing acted on.
    readonly resourceId: string | null;
    // the client's address.
    readonly ip: string | null;
    // the client's user agent.
    readonly userAgent: string | null;
    // how long the request took.
    readonly latencyMs: number | null;
    // the error the request ended with.
    readonly errorCode: string | null;
    // anything else worth recording.
    readonly details: AuditLogDetails;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(input: AuditLogEntityInput) {
        this.ts = new Date();
        this.requestId = input.requestId;
        this.actorType = input.actorType;
        this.actorUserId = input.actorUserId;
        this.actorApiKeyId = input.actorApiKeyId;
        this.isActorAdmin = input.isActorAdmin;
        this.authMethod = input.authMethod;
        this.action = input.action;
        this.method = input.method;
        this.path = input.path;
        this.statusCode = input.statusCode;
        this.resourceType = input.resourceType;
        this.resourceId = input.resourceId;
        this.ip = input.ip;
        this.userAgent = input.userAgent;
        this.latencyMs = input.latencyMs;
        this.errorCode = input.errorCode;
        this.details = input.details;
    }
}

// =====================================================================================================================
// how an audit event is stored.
export const AuditLogEntitySchema: EntitySchema<AuditLogEntity> = new EntitySchema<AuditLogEntity>({
    class: AuditLogEntity,
    tableName: "audit_logs",
    properties: {
        id: {
            type: "integer",
            primary: true,
            autoincrement: true,
        },
        ts: {
            type: "Date",
            index: "audit_logs_ts_idx",
        },
        requestId: {
            type: "string",
            nullable: true,
        },
        actorType: {
            type: "string",
        },
        actorUserId: {
            kind: "m:1",
            type: "UserRecord",
            mapToPk: true,
            nullable: true,
            fieldName: "actor_user_id",
            deleteRule: "set null",
        },
        actorApiKeyId: {
            kind: "m:1",
            type: "ApiKeyRecord",
            mapToPk: true,
            nullable: true,
            fieldName: "actor_api_key_id",
            deleteRule: "set null",
        },
        isActorAdmin: {
            type: "boolean",
        },
        authMethod: {
            type: "string",
            nullable: true,
        },
        action: {
            type: "text",
        },
        method: {
            type: "string",
            nullable: true,
        },
        path: {
            type: "text",
            nullable: true,
        },
        statusCode: {
            type: "integer",
            nullable: true,
        },
        resourceType: {
            type: "text",
            nullable: true,
        },
        resourceId: {
            type: "text",
            nullable: true,
        },
        ip: {
            type: "string",
            nullable: true,
        },
        userAgent: {
            type: "text",
            nullable: true,
        },
        latencyMs: {
            type: "integer",
            nullable: true,
        },
        errorCode: {
            type: "text",
            nullable: true,
        },
        details: {
            type: "json",
        },
    },
    indexes: [
        {
            name: "audit_logs_action_ts_idx",
            properties: ["action", "ts"],
        },
        {
            name: "audit_logs_actor_user_ts_idx",
            properties: ["actorUserId", "ts"],
        },
    ],
});
