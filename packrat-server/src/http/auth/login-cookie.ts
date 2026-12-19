// PackRat's session cookie uses the shared implementation: only the secret's hash is stored, the cookie is HttpOnly
// and SameSite=Lax, and its Secure flag follows the server's startup HTTP security setting.

import {SessionCookie} from "@quantgebra/barnowl-http/SessionCookie.js";

// the cookie name that carries the secret of a PackRat browser login session.
export const PACKRAT_SESSION_COOKIE_NAME: string = "packrat_session";

// =====================================================================================================================
// create the PackRat session cookie configured for the server's HTTP security mode.
export function createSessionCookie(isInsecureHttpAllowed: boolean = false): SessionCookie {
    const result: SessionCookie = new SessionCookie(
        PACKRAT_SESSION_COOKIE_NAME,
        {isInsecureHttpAllowed},
    );
    return result;
}
