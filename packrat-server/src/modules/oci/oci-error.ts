// an expected OCI distribution failure, carried with the status and error code the protocol defines.

// =====================================================================================================================
export class OciError extends Error {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // HTTP status returned to the registry client.
    readonly status: number;
    // machine-readable OCI distribution error code.
    readonly code: string;
    // optional protocol detail, such as the offending digest.
    readonly detail: string | null;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(status: number, code: string, message: string, detail: string | null = null) {
        super(message);
        this.status = status;
        this.code = code;
        this.detail = detail;
    }
}
