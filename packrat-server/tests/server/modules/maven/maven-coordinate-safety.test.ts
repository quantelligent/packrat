// this file checks maven coordinate safety behavior. These tests help catch changes that would break callers or
// stored data. The cases include: rejects special dot coordinate components; accepts portable Maven filenames and
// rejects filesystem aliases.

import {MavenReleaseTarget} from "@/modules/maven/protocol/maven-release-target";
import {MavenCoordinates} from "@/modules/maven/maven-coordinates";
import {describe, expect, it} from "vitest";

describe("Maven path safety", () => {
    it("rejects special dot coordinate components", () => {
        // check this behavior: rejects special dot coordinate components.
        expect(MavenCoordinates.isValidPart("com")).toBe(true);
        expect(MavenCoordinates.isValidPart("demo-core")).toBe(true);
        expect(MavenCoordinates.isValidPart("1.0.0")).toBe(true);
        expect(MavenCoordinates.isValidPart(".")).toBe(false);
        expect(MavenCoordinates.isValidPart("..")).toBe(false);
    });

    it("accepts portable Maven filenames and rejects filesystem aliases", () => {
        // check this behavior: accepts portable Maven filenames and rejects filesystem aliases.
        expect(MavenReleaseTarget.isValidFileName("demo-1.0.0-sources.jar.sha1")).toBe(true);

        for (const fileName of [
            ".",
            "..",
            "demo.jar/child",
            String.raw`demo.jar\child`,
            "demo.jar:stream",
            "demo<jar",
            "demo>jar",
            'demo"jar',
            "demo|jar",
            "demo?jar",
            "demo*jar",
            "demo.jar\u0000",
            "demo.jar\u001f",
            "demo.jar\u007f",
            "demo.jar.",
            "demo.jar ",
        ]) {
            expect(MavenReleaseTarget.isValidFileName(fileName), fileName).toBe(false);
        }
    });
});
