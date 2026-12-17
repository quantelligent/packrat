// this loads the signed-in user for browser pages. The shared shell renders the account identity, sign-out, and
// administrator links on the server, so this view only hands the account state to page logic.

import * as api from "@/public/js/api/packrat-api-client.js";

// =====================================================================================================================
/**
 * @typedef {NonNullable<Awaited<ReturnType<api.PackRatApiClient["fetchMe"]>>["user"]>} AuthUser
 */

// this loads the signed-in user for browser pages.
// =====================================================================================================================
export class AuthView {

    // feature API client used by this browser page.
    /** @type {api.PackRatApiClient} */
    #api;

    // keep the supplied client together for this auth view object.
    // -----------------------------------------------------------------------------------------------------------------
    /** @param {api.PackRatApiClient} client */
    constructor(client) {
        this.#api = client;
    }

    // load the current user so page logic can react to the account state.
    // -----------------------------------------------------------------------------------------------------------------
    /** @returns {Promise<AuthUser | null>} */
    async refresh() {
        /** @type {AuthUser | null} */
        let result = null;
        try {
            /** @type {Awaited<ReturnType<api.PackRatApiClient["fetchMe"]>>} */
            const data = await this.#api.fetchMe();
            result = data.user;
        }
        catch {
            result = null;
        }
        return result;
    }
}
