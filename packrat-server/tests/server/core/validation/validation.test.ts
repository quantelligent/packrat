// these checks protect accepted document formats and ensure validation errors never include rejected secrets.

import {describe, expect, it} from "vitest";
import * as z from "zod";
import {Validation, ValidationIssue} from "@/core/validation/validation";
import {BuildInfo, BuildInfoRecord} from "@/modules/artifacts/build-info";

// ---------------------------------------------------------------------------------------------------------------------
function validBuild(): BuildInfoRecord {
    return {schema: "packrat.v1.buildinfo", builder: "ci", repo: "https://example.test/source", commit: "abcdef0",
        tools: {java: "21"}, outputs: [{name: "a.jar", digest: "sha256:" + "a".repeat(64), size: 0, mediaType: "application/java-archive"}],
        builtAt: "2026-09-14T12:00:00Z"};
}

describe("Zod document validation", () => {
    it("rejects malformed build fields and unknown upload properties", () => {
        for (const change of [{extra: true}, {tools: {}}, {outputs: []}, {commit: "wrong"}, {builtAt: "2026-02-30T12:00:00Z"}]) {
            expect(() => BuildInfo.fromJson({...validBuild(), ...change})).toThrow("invalid_build_info");
        }
    });

    it("uses standard Zod string length limits", () => {
        const build: BuildInfoRecord = validBuild();
        build.builder = "a".repeat(128);
        expect(BuildInfo.fromJson(build).builder).toBe(build.builder);
        expect(() => BuildInfo.fromJson({...build, builder: build.builder + "x"})).toThrow("invalid_build_info");
    });

    it("requires ISO dates with an explicit timezone", () => {
        for (const value of ["2024-02-29T12:00:00Z", "2026-09-14T12:00:00+01:00"]) {
            expect(Validation.dateTime.safeParse(value).success).toBe(true);
        }
        for (const value of ["2025-02-29T12:00:00Z", "2026-09-14T24:00:00Z", "yesterday", "2026-09-14 12:00:00+0100", "2016-12-31T23:59:60Z"]) {
            expect(Validation.dateTime.safeParse(value).success).toBe(false);
        }
    });

    it("keeps error codes and excludes rejected values from public details", () => {
        expect(() => Validation.parse(z.string(), 12, "invalid_name")).toThrow("invalid_name");
        const parsed: z.ZodSafeParseResult<string> = z.string().min(100).safeParse("private-token");
        if (parsed.success) throw new Error("expected invalid test data");
        const details: ValidationIssue[] = Validation.issues(parsed.error);
        expect(details[0]).toHaveProperty("path");
        expect(JSON.stringify(details)).not.toContain("private-token");
    });
});
