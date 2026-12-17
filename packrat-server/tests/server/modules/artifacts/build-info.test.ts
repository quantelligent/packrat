// this file checks build info behavior. These tests help catch changes that would break callers or stored data.
// the cases include: restores declarations and isolates both input and serialized records; rejects duplicate and
// reserved declarations after schema validation.

import {describe, expect, it} from "vitest";
import {BuildInfo, BuildInfoRecord, BuildInfoValidationError} from "@/modules/artifacts/build-info";
import {ArtifactFile} from "@/modules/artifacts/artifact-file";
import {DeclaredArtifact} from "@/modules/artifacts/declared-artifact";

// ---------------------------------------------------------------------------------------------------------------------
// build a small valid build document that tests can modify for individual validation cases.
function manifest(): BuildInfoRecord {
    const file: ArtifactFile = new ArtifactFile("payload.bin", Buffer.from("payload"));
    const result: BuildInfoRecord = {
        schema: "packrat.v1.buildinfo", builder: "test", repo: "https://github.com/example/project", commit: "abcdef012345",
        tools: {test: "1"}, outputs: [{name: file.name, digest: `sha256:${file.checksum()}`, size: file.size, mediaType: "application/octet-stream"}],
        builtAt: "2026-01-01T00:00:00.000Z",
    };
    return result;
}

describe("BuildInfo", () => {
    it("restores declarations and isolates both input and serialized records", () => {
        // check this behavior: restores declarations and isolates both input and serialized records.
        const input: BuildInfoRecord = manifest();
        const original: BuildInfoRecord = structuredClone(input);
        const buildInfo: BuildInfo = BuildInfo.fromJson(input);
        input.outputs[0].size = 100;
        const output: BuildInfoRecord = buildInfo.toJSON();
        output.outputs[0].size = 200;
        output.tools.test = "changed";
        expect(buildInfo.artifact("payload.bin")).toBeInstanceOf(DeclaredArtifact);
        expect(buildInfo.artifact("payload.bin")?.size).toBe(7);
        expect(buildInfo.artifact("missing")).toBeNull();
        expect(JSON.parse(JSON.stringify(buildInfo))).toEqual(original);
        expect(BuildInfo.fromJson(buildInfo.toJSON()).artifact("payload.bin")?.size).toBe(7);
    });

    it("rejects duplicate and reserved declarations after schema validation", () => {
        // check this behavior: rejects duplicate and reserved declarations after schema validation.
        const input: BuildInfoRecord = manifest();
        expect(() => BuildInfo.fromJson({...input, outputs: [input.outputs[0], input.outputs[0]]}))
            .toThrow("duplicate_buildinfo_output");
        expect(() => BuildInfo.fromJson({...input, outputs: [{...input.outputs[0], name: "buildinfo.json"}]}))
            .toThrow("reserved_filename");
        expect(() => BuildInfo.fromJson({...input, outputs: [{...input.outputs[0], size: -1}]}))
            .toThrow(BuildInfoValidationError);
    });
});
