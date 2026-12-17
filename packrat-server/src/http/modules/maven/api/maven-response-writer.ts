// this writes Maven HTTP responses. It keeps content types, checksum responses, and error formatting together so
// release controllers send matching results.

import * as crypto from "node:crypto";
import * as express from "express";

// =====================================================================================================================
// this writes Maven HTTP responses.
export class MavenResponseWriter {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // choose the HTTP content type from the requested Maven filename.
    static contentType(fileName: string): string {
        let result: string = "application/octet-stream";

        if (fileName.endsWith(".jar") || fileName.endsWith(".war") || fileName.endsWith(".ear")) {
            result = "application/java-archive";
        }
        else if (fileName.endsWith(".zip")) {
            result = "application/zip";
        }
        else if (fileName.endsWith(".pom") || fileName.endsWith(".xml")) {
            result = "application/xml";
        }
        else if (fileName.endsWith(".md")) {
            result = "text/markdown";
        }
        else if (fileName.endsWith(".sha1") || fileName.endsWith(".md5")) {
            result = "text/plain";
        }
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // HTTP response object used to send the result to the caller.
    private readonly response: express.Response;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(response: express.Response) {
        this.response = response;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // send the standard JSON error with the requested status code.
    invalid(error = "invalid_path", status = 400): express.Response {
        return this.response.status(status).json({error});
    }

    // -----------------------------------------------------------------------------------------------------------------
    // send metadata XML or a checksum of that XML when the client requests a checksum sidecar.
    xml(xml: string, checksum: "sha1" | "md5" | null): express.Response {
        let result: express.Response;
        if (checksum) {
            result = this.response.type("text/plain").send(crypto.createHash(checksum).update(Buffer.from(xml, "utf8")).digest("hex"));
        }
        else {
            result = this.response.type("application/xml").send(xml);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // send bytes with the right content type, or calculate and send their requested checksum.
    buffer(buffer: Buffer, checksum: "sha1" | "md5" | null, contentType: string): express.Response {
        let result: express.Response;
        if (checksum) {
            result = this.response.type("text/plain").send(crypto.createHash(checksum).update(buffer).digest("hex"));
        }
        else {
            result = this.response.type(contentType).send(buffer);
        }
        return result;
    }
}
