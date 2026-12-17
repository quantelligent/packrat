// this file checks npm versions: only canonical Semantic Versioning text is accepted, versions are ordered by the
// precedence the specification defines, and the latest version is the highest release, or the highest prerelease when
// there is no release.
import {describe, expect, it} from "vitest";
import {NpmVersion} from "@/modules/npm/npm-version";

describe("NpmVersion", () => {
    it("accepts only canonical versions", () => {
        for (const text of ["1.0.0", "0.0.1", "2.0.0-rc.1", "1.0.0-alpha-1.x"]) {
            expect(new NpmVersion(text).isValid).toBe(true);
        }
        for (const text of ["1.0", "v1.0.0", "01.0.0", "1.0.0-01", "1.0.0+build", " 1.0.0", "1.0.0-"]) {
            expect(new NpmVersion(text).isValid).toBe(false);
        }
    });

    it("orders versions by Semantic Versioning precedence", () => {
        const ordered: string[] = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0", "1.2.0", "1.10.0"];
        const shuffled: NpmVersion[] = [...ordered].reverse().map((text) => new NpmVersion(text));
        expect(shuffled.sort((a, b) => a.compare(b)).map((version) => version.text)).toEqual(ordered);
    });

    it("prefers the highest release as latest", () => {
        const versions: NpmVersion[] = ["1.0.0", "2.0.0-rc.1", "1.5.0"].map((text) => new NpmVersion(text));
        expect(NpmVersion.latest(versions)?.text).toBe("1.5.0");
        expect(NpmVersion.latest([new NpmVersion("2.0.0-rc.1"), new NpmVersion("2.0.0-rc.2")])?.text).toBe("2.0.0-rc.2");
        expect(NpmVersion.latest([])).toBeNull();
    });
});
