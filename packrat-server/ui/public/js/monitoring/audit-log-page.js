// this controls the administrator audit-log page. It reads filters, loads pages of log records, and displays who
// performed each action and whether it succeeded.

import * as auth from "@/public/js/auth/auth-view.js";
import * as httpModule from "@/public/js/api/http-client.js";
import * as api from "@/public/js/api/packrat-api-client.js";

// =====================================================================================================================
/**
 * @typedef {object} MonitoringFilterState
 * @property {string} actor - user or service responsible for the recorded operation.
 * @property {string} action - name of the action recorded in the audit log.
 * @property {string} resourceType - kind of resource affected, such as a Maven release or transaction.
 * @property {string} statusCode - HTTP status reported for the request or action.
 * @property {string} from - start of a time range used when filtering records.
 * @property {string} to - end of a time range used when filtering records.
 * @property {string} q - text supplied to the search API.
 */

// =====================================================================================================================
/**
 * @typedef {object} MonitoringState
 * @property {string | null} cursor - encoded position used to request the next page of records.
 * @property {Awaited<ReturnType<api.PackRatApiClient["fetchMonitoringLogs"]>>["items"]} items - records or links included in this collection.
 * @property {boolean} loading - whether a request is in progress, so the page can prevent repeated loads.
 * @property {MonitoringFilterState} filters - selected conditions used to narrow the audit-log list.
 */

// =====================================================================================================================
/**
 * @typedef {object} LoadLogsOptions
 * @property {boolean} [append] - whether to add the next results after the rows already shown.
 */

// =====================================================================================================================
// this controls the administrator audit-log page.
class AuditLogPage {

    // feature API client used by this browser page.
    /** @type {api.PackRatApiClient} */
    #api;
    // shared sign-in view or authenticated request actor.
    /** @type {auth.AuthView} */
    #auth;
    // page element where package lists and status messages are displayed.
    /** @type {HTMLElement | null} */
    #contentElement;
    // element used to display success, information, or error messages.
    /** @type {HTMLElement | null} */
    #noteElement;
    // form containing the audit-log filter inputs.
    /** @type {HTMLFormElement | null} */
    #filtersElement;
    // button that requests the next page of audit events.
    /** @type {HTMLButtonElement | null} */
    #loadMoreButton;
    // loaded audit rows, current filters, next-page cursor, and loading state.
    /** @type {MonitoringState} */
    #state;

    // -----------------------------------------------------------------------------------------------------------------
    // keep the supplied client and auth view together for this audit log page object.
    /** @param {api.PackRatApiClient} client @param {auth.AuthView} authView */
    constructor(client, authView) {
        this.#api = client;
        this.#auth = authView;
        this.#contentElement = document.getElementById("monitoring-content");
        this.#noteElement = document.getElementById("monitoring-note");
        this.#filtersElement = /** @type {HTMLFormElement | null} */ (document.getElementById("monitoring-filters"));
        this.#loadMoreButton = /** @type {HTMLButtonElement | null} */ (
            document.getElementById("monitoring-load-more")
        );
        this.#state = {
            cursor: null,
            items: [],
            loading: false,
            filters: {
                actor: "",
                action: "",
                resourceType: "",
                statusCode: "",
                from: "",
                to: "",
                q: "",
            },
        };
    }

    // -----------------------------------------------------------------------------------------------------------------
    // show or disable the next-page button according to the audit-log loading state.
    /** @returns {void} */
    #updateLoadMore() {
        if (this.#loadMoreButton) {
            this.#loadMoreButton.hidden = !this.#state.cursor || this.#state.loading;
            this.#loadMoreButton.disabled = this.#state.loading;
            this.#loadMoreButton.textContent = this.#state.loading ? "Loading..." : "Load more";
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // show a page message with the requested tone and optional automatic clearing time.
    /**
     * @param {string} message
     * @param {"info" | "error"} [tone]
     * @returns {void}
     */
    #setNote(message, tone = "info") {
        if (this.#noteElement) {
            this.#noteElement.hidden = !message;
            this.#noteElement.textContent = message || "";
            this.#noteElement.className = "inline-note";
            if (message && tone !== "info") {
                this.#noteElement.classList.add(`is-${tone}`);
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // show a readable local date, keeping the original value when it cannot be parsed.
    /**
     * @param {string} value
     * @returns {string}
     */
    #formatDate(value) {
        /** @type {Date} */
        const date = new Date(value);
        /** @type {string} */
        const result = Number.isNaN(date.getTime()) ? value : date.toLocaleString();
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // choose a semantic badge tone for an HTTP status code.
    /**
     * @param {number | null | undefined} statusCode
     * @returns {string}
     */
    #statusClass(statusCode) {
        /** @type {string} */
        let result = "queued";
        if (typeof statusCode === "number") {
            if (statusCode >= 200 && statusCode < 300) {
                result = "success";
            }
            else if (statusCode >= 300 && statusCode < 500) {
                result = "running";
            }
            else if (statusCode >= 500) {
                result = "failure";
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // replace special characters so data is displayed as text instead of being interpreted as HTML.
    /**
     * @param {unknown} value
     * @returns {string}
     */
    #escapeHtml(value) {
        /** @type {string} */
        const result = String(value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build the audit-log rows currently loaded by the page.
    /** @returns {void} */
    #renderRows() {
        if (this.#contentElement) {
            if (this.#state.items.length > 0) {
                this.#contentElement.innerHTML = `
                  <div class="monitoring-table">
                    <div class="monitoring-head">
                      <span>Timestamp</span>
                      <span>Action</span>
                      <span>Resource</span>
                      <span>Actor</span>
                      <span class="cell-right">Status</span>
                    </div>
                    ${this.#state.items
                        .map((item) => {
                            /** @type {string} */
                            const statusTone = this.#statusClass(item.statusCode);
                            /** @type {string} */
                            const statusLabel = item.statusCode ? String(item.statusCode) : "-";
                            /** @type {string} */
                            const apiKeyDisplay = item.actorApiKeyLabel || item.actorApiKeyId || "";
                            /** @type {string} */
                            const apiKeyRow = apiKeyDisplay
                                ? `<div class="kv-row"><span class="kv-key">API key</span><span class="kv-val mono-small">${
                                    item.actorApiKeyId
                                        ? `<a href="/account/keys/${this.#escapeHtml(item.actorApiKeyId)}">${this.#escapeHtml(apiKeyDisplay)}</a>`
                                        : this.#escapeHtml(apiKeyDisplay)
                                }</span></div>`
                                : "";
                            return `
                              <details class="monitoring-row">
                                <summary>
                                  <span class="monitoring-col monitoring-col-time">${this.#escapeHtml(this.#formatDate(item.ts))}</span>
                                  <span class="monitoring-col monitoring-col-action">${this.#escapeHtml(item.action)}</span>
                                  <span class="monitoring-col monitoring-col-resource">${this.#escapeHtml(item.resourceId || item.resourceType || "-")}</span>
                                  <span class="monitoring-col monitoring-col-actor"><code>${this.#escapeHtml(item.actorLogin || item.actorType)}</code></span>
                                  <span class="monitoring-col monitoring-col-status"><span class="badge ${statusTone} status-dot">${this.#escapeHtml(statusLabel)}</span></span>
                                </summary>
                                <div class="monitoring-details">
                                  <div>
                                    <div class="kv-row"><span class="kv-key">Actor</span><span class="kv-val mono-small">${this.#escapeHtml(item.actorLogin || item.actorType)}</span></div>
                                    <div class="kv-row"><span class="kv-key">Auth method</span><span class="kv-val mono-small">${this.#escapeHtml(item.authMethod || "-")}</span></div>
                                    ${apiKeyRow}
                                    <div class="kv-row"><span class="kv-key">HTTP path</span><span class="kv-val mono-small">${this.#escapeHtml(item.path || "-")}</span></div>
                                    <div class="kv-row"><span class="kv-key">Resource</span><span class="kv-val mono-small">${this.#escapeHtml(item.resourceType || "-")} ${this.#escapeHtml(item.resourceId || "")}</span></div>
                                  </div>
                                  <pre>${this.#escapeHtml(JSON.stringify(item.details || {}, null, 2))}</pre>
                                </div>
                              </details>
                            `;
                        })
                        .join("")}
                  </div>
                `;
            }
            else {
                this.#contentElement.innerHTML = '<div class="empty-card"><h2>No logs found</h2><p>Try changing the filters.</p></div>';
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // load the first or next page of audit records and update the list, cursor, and status message.
    /**
     * @param {LoadLogsOptions} [options]
     * @returns {Promise<void>}
     */
    async #loadLogs(options = {}) {
        /** @type {boolean} */
        const append = options.append === true;
        this.#state.loading = true;
        this.#updateLoadMore();
        this.#setNote("");

        try {
            /** @type {Awaited<ReturnType<api.PackRatApiClient["fetchMonitoringLogs"]>>} */
            const response = await this.#api.fetchMonitoringLogs({
                cursor: append ? this.#state.cursor : "",
                actor: this.#state.filters.actor,
                action: this.#state.filters.action,
                resourceType: this.#state.filters.resourceType,
                statusCode: this.#state.filters.statusCode,
                from: this.#state.filters.from,
                to: this.#state.filters.to,
                q: this.#state.filters.q,
            });
            this.#state.items = append ? this.#state.items.concat(response.items) : response.items;
            this.#state.cursor = response.nextCursor;
            this.#renderRows();
        }
        catch {
            this.#setNote("Failed to load monitoring logs.", "error");
        }
        finally {
            this.#state.loading = false;
            this.#updateLoadMore();
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read and trim the text of the named filter input.
    /**
     * @param {string} elementId
     * @returns {string}
     */
    #inputValue(elementId) {
        /** @type {HTMLInputElement | null} */
        const input = /** @type {HTMLInputElement | null} */ (document.getElementById(elementId));
        /** @type {string} */
        const result = input?.value || "";
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // stop normal form navigation and reload audit logs using the selected filters.
    /**
     * @param {SubmitEvent} event
     * @returns {void}
     */
    #handleFiltersSubmit(event) {
        event.preventDefault();
        this.#state.cursor = null;
        this.#state.filters = {
            actor: this.#inputValue("monitoring-actor"),
            action: this.#inputValue("monitoring-action"),
            resourceType: this.#inputValue("monitoring-resource-type"),
            statusCode: this.#inputValue("monitoring-status"),
            from: this.#inputValue("monitoring-from"),
            to: this.#inputValue("monitoring-to"),
            q: this.#inputValue("monitoring-q"),
        };
        void this.#loadLogs();
    }

    // -----------------------------------------------------------------------------------------------------------------
    // request the next page of audit records when a cursor is available.
    /** @returns {void} */
    #handleLoadMoreClick() {
        if (this.#state.cursor && !this.#state.loading) {
            void this.#loadLogs({append: true});
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // connect the page's click, input, and navigation events to this object's handlers.
    /** @returns {void} */
    #bindEvents() {
        if (this.#filtersElement) {
            this.#filtersElement.addEventListener("submit", (event) => {
                this.#handleFiltersSubmit(event);
            });
        }
        if (this.#loadMoreButton) {
            this.#loadMoreButton.addEventListener("click", () => {
                this.#handleLoadMoreClick();
            });
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // initialize the page and connect the browser events that keep it up to date.
    /** @returns {Promise<void>} */
    async start() {
        this.#bindEvents();
        await this.#auth.refresh();
        await this.#loadLogs();
    }
}

// shared API client used by this page to load data and sign-in state.
/** @type {api.PackRatApiClient} */
const client = new api.PackRatApiClient(new httpModule.HttpClient());
// audit page object that connects the filter controls to the event list.
/** @type {AuditLogPage} */
const monitoringMain = new AuditLogPage(client, new auth.AuthView(client));
void monitoringMain.start();
