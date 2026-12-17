// this represents one file and its bytes. Keeping the name, contents, size, and checksum together helps upload
// code check the same file at every step.

import * as crypto from "node:crypto";

// =====================================================================================================================
// this represents one file and its bytes.
export class ArtifactFile {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the file name, as declared in the build info.
    readonly name: string;
    // private bytes kept by the file object.
    private readonly contents: Buffer;

    // -----------------------------------------------------------------------------------------------------------------
    // copy the supplied bytes and keep their filename so outside buffer changes cannot alter this file.
    constructor(name: string, buffer: Buffer) {
        this.name = name;
        // own the bytes so later changes to the caller's buffer cannot alter the uploaded file
        this.contents = Buffer.from(buffer);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // return a copy of the bytes so callers cannot change the file.
    get buffer(): Buffer {
        return Buffer.from(this.contents);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // return file size measured in bytes.
    get size(): number {
        return this.contents.byteLength;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // calculate the file's content hash with the selected algorithm, using SHA-256 by default.
    checksum(algorithm: "sha256" | "sha1" | "md5" = "sha256"): string {
        const result: string = crypto.createHash(algorithm).update(this.contents).digest("hex");
        return result;
    }
}
