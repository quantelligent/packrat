// this file checks maven version behavior. These tests help catch changes that would break callers or stored data.
// the cases include: parses release versions that end with a build suffix; returns null parts for plain or
// non-matching versions.

import {describe, expect, it} from "vitest";
import {MavenVersion} from "@/modules/maven/maven-version";

describe("parseReleaseBuildVersion", () => {
    it("parses release versions that end with a build suffix", () => {
        // check this behavior: parses release versions that end with a build suffix.
        expect(new MavenVersion("1.4.2-build731.1").display()).toEqual({
            baseVersion: "1.4.2",
            buildId: "build731.1",
        });

        expect(new MavenVersion("2.0.0-build912").display()).toEqual({
            baseVersion: "2.0.0",
            buildId: "build912",
        });
    });

    it("returns null parts for plain or non-matching versions", () => {
        // check this behavior: returns null parts for plain or non-matching versions.
        expect(new MavenVersion("1.0.0").display()).toEqual({
            baseVersion: null,
            buildId: null,
        });

        expect(new MavenVersion("1.0.0-RC1").display()).toEqual({
            baseVersion: null,
            buildId: null,
        });

        expect(new MavenVersion("build731").display()).toEqual({
            baseVersion: null,
            buildId: null,
        });
    });

    it("does not throw on malformed values", () => {
        // check this behavior: does not throw on malformed values.
        expect(() => new MavenVersion("1.0.0-build").display()).not.toThrow();
        expect(new MavenVersion("1.0.0-build").display()).toEqual({
            baseVersion: null,
            buildId: null,
        });
    });
});


describe("Maven comparison rules", () => {
    it.each([
        ["4.0-build-2", "4.0-build-10"], ["4.0-build-1", "4.0-build-999"],
        ["4.0-build-9007199254740992", "4.0-build-9007199254740993"],
        ["1-alpha1", "1-beta1"], ["1-beta1", "1-milestone1"], ["1-rc1", "1-SNAPSHOT"],
        ["1-SNAPSHOT", "1"], ["1", "1-sp"], ["1-sp", "1-unknown"], ["1-1", "1.1"],
        ["1.0.0.X1", "1.0.0-X2"],
    ])("orders %s before %s", (left, right) => {
        expect(new MavenVersion(left).compare(new MavenVersion(right))).toBeLessThan(0);
        expect(new MavenVersion(right).compare(new MavenVersion(left))).toBeGreaterThan(0);
    });
    it.each([["1", "1.0.0"], ["1-ga", "1"], ["1-final", "1-release"], ["1-a1", "1-alpha1"], ["1-cr1", "1-RC1"], ["1.0.0-0.0.0", "1"]])("normalizes %s and %s", (left, right) => {
        expect(new MavenVersion(left).compare(new MavenVersion(right))).toBe(0);
    });
});

// =====================================================================================================================
// Apache Maven 3.9.16 ComparableVersion produced these equivalence groups in ascending order.
// the Java oracle checked every pair; keeping the result here makes that check run without Java.
type MavenVersionGroup = {equivalent: string[]};

it("preserves all 784 comparisons checked against Apache Maven", () => {
    const groups: MavenVersionGroup[] = [
        {"equivalent": ["1-alpha1", "1-a1", "1.0-alpha-1"]},
        {"equivalent": ["1-beta2", "1-b2"]},
        {"equivalent": ["1-m1", "1-milestone1"]},
        {"equivalent": ["1-rc1", "1-cr1"]},
        {"equivalent": ["1-SNAPSHOT"]},
        {"equivalent": ["1", "1.0", "1.0.0", "1-ga", "1-final", "1-release", "1.0.0-0.0.0"]},
        {"equivalent": ["1-sp"]},
        {"equivalent": ["1.0.0.X1"]},
        {"equivalent": ["1.0.0-X2"]},
        {"equivalent": ["1-z"]},
        {"equivalent": ["1-1"]},
        {"equivalent": ["1.1"]},
        {"equivalent": ["4.0-build-2"]},
        {"equivalent": ["4.0-build-10"]},
        {"equivalent": ["4.0-build-999"]},
        {"equivalent": ["4.0-build-9007199254740992"]},
        {"equivalent": ["4.0-build-9007199254740993"]},
    ];
    for (const [leftRank, leftGroup] of groups.entries()) {
        for (const [rightRank, rightGroup] of groups.entries()) {
            for (const left of leftGroup.equivalent) {
                for (const right of rightGroup.equivalent) {
                    expect(Math.sign(new MavenVersion(left).compare(new MavenVersion(right))), `${left} compared with ${right}`)
                        .toBe(Math.sign(leftRank - rightRank));
                }
            }
        }
    }
});
