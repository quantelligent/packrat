// a SHA-256 content digest in the form used by OCI: sha256 followed by 64 lower-case hexadecimal characters.
import * as crypto from "node:crypto";
import {OciError} from "@/modules/oci/oci-error";

// =====================================================================================================================
export class OciDigest {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    private static readonly SHA256_REGEXP: RegExp = /^sha256:[a-f0-9]{64}$/;

    // -----------------------------------------------------------------------------------------------------------------
    // whether a reference is a supported content digest.
    static isValid(value: string): boolean {
        const result: boolean = OciDigest.SHA256_REGEXP.test(value);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // parse a digest, refusing unsupported algorithms and malformed hexadecimal addresses.
    static parse(value: string): OciDigest {
        if (!OciDigest.isValid(value)) {
            throw new OciError(400, "DIGEST_INVALID", "The content digest is invalid.", value);
        }
        const result: OciDigest = new OciDigest(value);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // digest a complete content buffer.
    static fromBytes(bytes: Buffer): OciDigest {
        const hex: string = crypto.createHash("sha256").update(bytes).digest("hex");
        const result: OciDigest = new OciDigest(`sha256:${hex}`);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // wrap the bare SHA-256 address used by the shared blob store.
    static fromSha256(hex: string): OciDigest {
        const result: OciDigest = OciDigest.parse(`sha256:${hex}`);
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // complete algorithm-prefixed digest.
    readonly value: string;
    // bare lower-case SHA-256 address used by the blob store.
    readonly hex: string;

    // -----------------------------------------------------------------------------------------------------------------
    private constructor(value: string) {
        this.value = value;
        this.hex = value.slice("sha256:".length);
    }
}
