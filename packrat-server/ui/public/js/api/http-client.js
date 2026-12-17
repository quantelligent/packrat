// this is the browser’s shared HTTP connection. It adds the base URL, sends requests, and reads JSON or errors in
// one place so feature clients do not repeat that work.

// =====================================================================================================================
/** @typedef {Error & {status?: number, body?: unknown}} RequestError */

// this is the browser’s shared HTTP connection.
// =====================================================================================================================
export class HttpClient {

    // base server address added to relative API paths.
    /** @type {string} */
    #baseUrl;
    // injected browser request function, replaceable by a fake in tests.
    /** @type {typeof globalThis.fetch} */
    #fetch;

    // keep the supplied base url, fetch operation together for this http client object.
    // -----------------------------------------------------------------------------------------------------------------
    /** @param {string} [baseUrl] @param {typeof globalThis.fetch} [fetchOperation] */
    constructor(baseUrl = "", fetchOperation = globalThis.fetch.bind(globalThis)) {
        this.#baseUrl = baseUrl.replace(/\/+$/, "");
        this.#fetch = fetchOperation;
    }

    // send the request through the configured fetch function after adding the client's base URL.
    // -----------------------------------------------------------------------------------------------------------------
    /** @param {string} url @param {RequestInit} options @returns {Promise<Response>} */
    async request(url, options) {
        /** @type {Response} */
        const result = await this.#fetch(this.#baseUrl + url, options);
        return result;
    }

    // read the response body as JSON and include HTTP failure details in the error given to the page.
    // -----------------------------------------------------------------------------------------------------------------
    /** @param {string} url @param {RequestInit} options @returns {Promise<unknown>} */
    async #requestJson(url, options) {
        /** @type {Response} */
        const response = await this.request(url, options);
        /** @type {string} */
        const text = await response.text();
        /** @type {unknown} */
        let data = null;
        try {
            data = text ? JSON.parse(text) : null;
        }
        catch {
            if (response.ok) throw new Error("Invalid JSON response");
        }
        if (!response.ok) {
            /** @type {RequestError} */
            const error = new Error(`Request failed (${response.status})`);
            error.status = response.status;
            error.body = data;
            throw error;
        }
        return data;
    }

    // send a GET request and return the checked JSON decoding result.
    // -----------------------------------------------------------------------------------------------------------------
    /** @param {string} url @returns {Promise<unknown>} */
    async getJson(url) {
        /** @type {unknown} */
        const result = await this.#requestJson(url, {headers: {Accept: "application/json"}});
        return result;
    }

    // send a JSON POST body and return the decoded response.
    // -----------------------------------------------------------------------------------------------------------------
    /** @param {string} url @param {unknown} [body] @param {string | null} [csrfToken] @returns {Promise<unknown>} */
    async postJson(url, body = null, csrfToken = null) {
        /** @type {unknown} */
        const result = await this.#requestJson(url, {
            method: "POST",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
                ...(csrfToken ? {"X-CSRF-Token": csrfToken} : {}),
            },
            body: body === null ? null : JSON.stringify(body),
        });
        return result;
    }
}
