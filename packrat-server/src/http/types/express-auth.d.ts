// this tells TypeScript about the actor, the login, request ID, and start time attached to Express requests. It adds
// compile-time field definitions; the HTTP middleware supplies the actual values.

import type {Actor} from "@/core/auth/actor";
import type {UserRecord} from "@quantgebra/barnowl-auth/UserRecord.js";
import type {LoginSessionRecord} from "@quantgebra/barnowl-auth/LoginSessionRecord.js";

declare global {
    namespace Express {
        // =============================================================================================================
        // the fields PackRat adds to every Express request: its actor, id, and start time.
        interface Request {
            // shared sign-in view or authenticated request actor.
            auth?: Actor;
            // the login that the browser's cookie stands for, when the actor is a signed-in browser user.
            loginSession?: LoginSessionRecord;
            // who the signed-in browser user is, as the auth package recognized them.
            authUser?: UserRecord;
            // the ID linking audit records and other work from one HTTP request.
            requestId?: string;
            // request start time used to measure how long the operation took.
            requestStartedAt?: number;
        }
    }
}

export {};
