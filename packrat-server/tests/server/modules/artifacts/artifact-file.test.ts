// this file checks artifact file behavior. These tests help catch changes that would break callers or stored data.
// the cases include: owns its bytes and checks a declaration without exposing mutable content.

import {describe, expect, it} from "vitest";
import {ArtifactFile} from "@/modules/artifacts/artifact-file";
import {DeclaredArtifact} from "@/modules/artifacts/declared-artifact";

describe("ArtifactFile", () => {
    it("owns its bytes and checks a declaration without exposing mutable content", () => {
        // check this behavior: owns its bytes and checks a declaration without exposing mutable content.
        const input: Buffer = Buffer.from("payload");
        const file: ArtifactFile = new ArtifactFile("payload.bin", input);
        const declaration: DeclaredArtifact = new DeclaredArtifact(
            file.name, file.size, file.checksum(), "application/octet-stream"
        );
        input.fill(0);
        file.buffer.fill(0);
        expect(file.buffer.toString()).toBe("payload");
        expect(declaration.mismatch(file)).toBeNull();
        expect(declaration.mismatch(new ArtifactFile(file.name, Buffer.from("short")))).toBe("size_mismatch");
        expect(declaration.mismatch(new ArtifactFile(file.name, Buffer.from("changed")))).toBe("checksum_mismatch");
    });
});
