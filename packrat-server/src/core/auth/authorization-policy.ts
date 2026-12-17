// this answers whether an actor may perform an administrative action. Who may publish is decided by the repositories
// of the actor's upload key (Actor.canWrite), not here.

import type {Actor} from "@/core/auth/actor";
// =====================================================================================================================
// this answers whether an actor may perform an administrative action.
export class AuthorizationPolicy {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================

    // -----------------------------------------------------------------------------------------------------------------
    // check whether this is an administrator browser session.
    canViewAdministration(actor: Actor | null | undefined): boolean {
        const result: boolean = actor?.kind === "session_user" && actor.isAdmin;
        return result;
    }
}
