// PackRat's session cookie uses the shared implementation: only the secret's hash is stored, the cookie is HttpOnly
// and SameSite=Lax, and its Secure flag follows whether the request reached the server over HTTPS.

import {SessionCookie} from "@quantgebra/barnowl-http/SessionCookie.js";

// =====================================================================================================================
// the cookie that carries the secret of a PackRat login.
export const PACKRAT_SESSION_COOKIE: SessionCookie = new SessionCookie("packrat_session");
