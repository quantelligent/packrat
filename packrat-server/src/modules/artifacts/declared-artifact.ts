// this is the description of one file that a build promises to upload. It checks an actual file against the
// promised size and checksum before the upload is accepted.

import * as pathSegments from "@/core/namespace/path-segments";
import type {ArtifactFile} from "@/modules/artifacts/artifact-file";

// =====================================================================================================================
// this error keeps a clear failure code and any related details together, so callers can report the failure without
// reading an unstructured message.
export class ArtifactDeclarationError extends Error {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // failure code naming which declaration rule the file broke.
    readonly code: "invalid_filename" | "reserved_filename" | "duplicate_buildinfo_output" | "invalid_checksum";

    // -----------------------------------------------------------------------------------------------------------------
    // create the error with its failure code or message and the extra details callers need to report it.
    constructor(code: "invalid_filename" | "reserved_filename" | "duplicate_buildinfo_output" | "invalid_checksum") {
        super(code);
        this.code = code;
    }
}

// =====================================================================================================================
// this is the description of one file that a build promises to upload.
export class DeclaredArtifact {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the file name the build info declares.
    readonly name: string;
    // file size measured in bytes.
    readonly size: number;
    // the SHA-256 content hash used to check file bytes.
    readonly sha256: string;
    // content type describing the file's format.
    readonly mediaType: string;

    // -----------------------------------------------------------------------------------------------------------------
    // check the promised filename, size, and hash and store the values used to verify later uploads.
    constructor(name: string, size: number, digest: string, mediaType: string) {
        const safeName: string | null = pathSegments.sanitizeFileName(name);
        if (!safeName) {
            throw new ArtifactDeclarationError("invalid_filename");
        }
        if (safeName === "buildinfo.json") {
            throw new ArtifactDeclarationError("reserved_filename");
        }
        const sha256: string = digest.trim().toLowerCase().replace(/^sha256:/, "");
        if (!/^[a-f0-9]{64}$/.test(sha256)) {
            throw new ArtifactDeclarationError("invalid_checksum");
        }
        if (!Number.isInteger(size) || size < 0) {
            throw new Error("invalid_artifact_size");
        }
        this.name = safeName;
        this.size = size;
        this.sha256 = sha256;
        this.mediaType = mediaType;
        Object.freeze(this);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // compare this declaration with the received file and return the size or checksum error, or null if it matches.
    mismatch(file: ArtifactFile): "size_mismatch" | "checksum_mismatch" | null {
        let result: "size_mismatch" | "checksum_mismatch" | null = null;
        if (this.size === file.size) {
            if (this.sha256 !== file.checksum()) {
                result = "checksum_mismatch";
            }
        } else {
            result = "size_mismatch";
        }
        return result;
    }
}
