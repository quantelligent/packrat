// =====================================================================================================================
// this splits a Maven URL path into clean path parts. The release target parser uses this slash
// handling before it checks the meaning of those parts.
export class MavenRequestPath {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // normalized URL path parts used by the Maven target parser.
    readonly segments: string[];

    // -----------------------------------------------------------------------------------------------------------------
    constructor(relativePath: string) {
        const normalized: string = relativePath.replace(/^\/+/, "").replace(/\/+/g, "/");
        this.segments = normalized ? normalized.split("/").filter(Boolean) : [];
    }
}
