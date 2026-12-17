// this is the browser API for sign-in state and audit logs. It checks server responses before pages use them, so a
// malformed response becomes a clear error.

import {z} from "zod";
import * as responseValidation from "@/public/js/api/response-validation.js";

import * as httpModule from "@/public/js/api/http-client.js";

// =====================================================================================================================
/**
 * @typedef {{[key: string]: unknown}} JsonRecord
 */

// =====================================================================================================================
/**
 * @typedef {object} SessionAuthUser
 * @property {string} userId - internal ID linking this record to a saved user account.
 * @property {string} loginName - login name of the user.
 * @property {string} [name] - human-readable name or file name used by this record.
 * @property {string} [avatarUrl] - URL of the user's profile image.
 * @property {boolean} isAdmin - whether this user or actor has administrator access.
 * @property {string} csrfToken - per-session token required by browser changes.
 * @property {string} authenticatedAt - time of the original sign-in, kept when account details are refreshed.
 * @property {string} expiresAt - deadline after which this login or upload is no longer usable.
 */

// =====================================================================================================================
/**
 * @typedef {object} AuthResponse
 * @property {SessionAuthUser | null} user - current or saved browser-session user.
 */

// =====================================================================================================================
/**
 * @typedef {object} MonitoringFilters
 * @property {string | null | undefined} [cursor] - encoded position used to request the next page of records.
 * @property {string | number | null | undefined} [limit] - maximum number of records to return.
 * @property {string | null | undefined} [actor] - user or service responsible for the recorded operation.
 * @property {string | null | undefined} [apiKeyId] - API key record ID to filter events by.
 * @property {string | null | undefined} [action] - name of the action recorded in the audit log.
 * @property {string | null | undefined} [resourceType] - kind of resource affected, such as a Maven release or transaction.
 * @property {string | number | null | undefined} [statusCode] - HTTP status reported for the request or action.
 * @property {string | null | undefined} [from] - start of a time range used when filtering records.
 * @property {string | null | undefined} [to] - end of a time range used when filtering records.
 * @property {string | null | undefined} [q] - text supplied to the search API.
 */

// =====================================================================================================================
/** @typedef {"session_user" | "api_key_user" | "system" | "anonymous"} AuditActorType */

// =====================================================================================================================
/** @typedef {"session" | "api_key" | "none"} AuditAuthMethod */

// =====================================================================================================================
/**
 * @typedef {object} MonitoringLogItem
 * @property {number} id - unique ID used to find this record again.
 * @property {string} ts - timestamp used to order and display an audit event.
 * @property {string | null} requestId - ID linking audit records and other work from one HTTP request.
 * @property {AuditActorType} actorType - how the action's actor was authenticated or identified.
 * @property {string | null} actorUserId - internal account ID of the recorded actor, when known.
 * @property {string | null} actorApiKeyId - API-key record used for the action, when applicable.
 * @property {string | null} [actorApiKeyLabel] - display label of the API key used for the action, when available.
 * @property {boolean} isActorAdmin - whether the actor had administrator access when the action was recorded.
 * @property {string | null} actorLogin - login name shown for the action's actor.
 * @property {AuditAuthMethod | null} authMethod - authentication method used for this request.
 * @property {string} action - name of the action recorded in the audit log.
 * @property {string | null} method - HTTP method, such as GET or PUT, saved for this request.
 * @property {string | null} path - filesystem or request path used to locate this item.
 * @property {number | null} statusCode - HTTP status reported for the request or action.
 * @property {string | null} resourceType - kind of resource affected, such as a Maven release or transaction.
 * @property {string | null} resourceId - identifier of the package or other item affected by the action.
 * @property {string | null} ip - client IP address saved for auditing.
 * @property {string | null} userAgent - client software description from the User-Agent header.
 * @property {number | null} latencyMs - elapsed request time in milliseconds.
 * @property {string | null} errorCode - stable error name used to identify and report a failure.
 * @property {JsonRecord} details - extra information explaining the result or providing a detailed report.
 * @property {string} createdAt - time when this record or object was created.
 */

// =====================================================================================================================
/**
 * @typedef {object} MonitoringResponse
 * @property {MonitoringLogItem[]} items - records or links included in this collection.
 * @property {string | null} nextCursor - position for the next page, or null when no more records are available.
 */

// =====================================================================================================================
export class PackRatApiClient {

    static #sessionUserSchema = z.object({
        userId: z.string(), loginName: z.string(), name: z.string().optional(), avatarUrl: z.string().optional(),
        isAdmin: z.boolean(), csrfToken: z.string(), authenticatedAt: z.string(), expiresAt: z.string(),
    });

    static #monitoringLogSchema = z.object({
        id: z.coerce.number(),
        ts: z.string(),
        requestId: z.string().nullable(),
        actorType: z.enum(["session_user", "api_key_user", "system", "anonymous"]),
        actorUserId: z.string().nullable(),
        actorApiKeyId: z.string().nullable(),
        actorApiKeyLabel: z.string().nullable().optional(),
        isActorAdmin: z.boolean(),
        actorLogin: z.string().nullable(),
        authMethod: z.enum(["session", "api_key", "none"]).nullable(),
        action: z.string(),
        method: z.string().nullable(),
        path: z.string().nullable(),
        statusCode: z.number().nullable(),
        resourceType: z.string().nullable(),
        resourceId: z.string().nullable(),
        ip: z.string().nullable(),
        userAgent: z.string().nullable(),
        latencyMs: z.number().nullable(),
        errorCode: z.string().nullable(),
        details: z.record(z.string(), z.unknown()),
        createdAt: z.string()
    });

    // shared HTTP client used to send requests and decode response errors.
    /** @type {httpModule.HttpClient} */
    #http;

    // -----------------------------------------------------------------------------------------------------------------
    /** @param {httpModule.HttpClient} http */
    constructor(http) {
        this.#http = http;
    }

    // -----------------------------------------------------------------------------------------------------------------
    /** @returns {Promise<AuthResponse>} */
    async fetchMe() {
        return responseValidation.ResponseValidation.parse(z.object({user: PackRatApiClient.#sessionUserSchema.nullable()}), await this.#http.getJson("/api/me"));
    }

    // -----------------------------------------------------------------------------------------------------------------
    /**
     * @param {MonitoringFilters} [filters]
     * @returns {Promise<MonitoringResponse>}
     */
    async fetchMonitoringLogs(filters = {}) {
        /** @type {URLSearchParams} */
        const parameters = new URLSearchParams();
        for (const [key, value] of Object.entries(filters)) {
            if (value !== null && value !== undefined && value !== "") {
                parameters.set(key, String(value));
            }
        }
        /** @type {string} */
        const query = parameters.toString();
        return responseValidation.ResponseValidation.parse(z.object({
            items: z.array(PackRatApiClient.#monitoringLogSchema), nextCursor: z.string().nullable(),
        }), await this.#http.getJson(`/api/monitoring/logs${query ? `?${query}` : ""}`));
    }
}
