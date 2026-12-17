// this file checks maven release request target behavior. These tests help catch changes that would break callers
// or stored data. The cases include: parses release artifact jar paths; parses release artifact pom paths.

import {MavenReleaseTarget} from "@/modules/maven/protocol/maven-release-target";
import {describe, expect, it} from "vitest";

describe("maven release path parser", () => {
    it("parses release artifact jar paths", () => {
        // check this behavior: parses release artifact jar paths.
        expect(MavenReleaseTarget.parse("com/example/demo/1.0.0/demo-1.0.0.jar")).toEqual({
            kind: "file",

            groupId: "com.example",
            artifactId: "demo",
            version: "1.0.0",
            fileName: "demo-1.0.0.jar",
        });
    });

    it("parses release artifact pom paths", () => {
        // check this behavior: parses release artifact pom paths.
        expect(MavenReleaseTarget.parse("com/example/demo/1.0.0/demo-1.0.0.pom")).toEqual({
            kind: "file",

            groupId: "com.example",
            artifactId: "demo",
            version: "1.0.0",
            fileName: "demo-1.0.0.pom",
        });
    });

    it("parses release metadata paths", () => {
        // check this behavior: parses release metadata paths.
        expect(MavenReleaseTarget.parse("com/example/demo/maven-metadata.xml")).toEqual({
            kind: "metadata",

            groupId: "com.example",
            artifactId: "demo",
            checksum: null,
        });
    });

    it("parses release metadata checksum paths", () => {
        // check this behavior: parses release metadata checksum paths.
        expect(MavenReleaseTarget.parse("com/example/demo/maven-metadata.xml.sha1")).toEqual({
            kind: "metadata",

            groupId: "com.example",
            artifactId: "demo",
            checksum: "sha1",
        });
    });

    it("parses release file checksum paths as the literal requested filename", () => {
        // check this behavior: parses release file checksum paths as the literal requested filename.
        expect(MavenReleaseTarget.parse("com/example/demo/1.0.0/demo-1.0.0.jar.sha1")).toEqual({
            kind: "file",

            groupId: "com.example",
            artifactId: "demo",
            version: "1.0.0",
            fileName: "demo-1.0.0.jar.sha1",
        });
    });

    it("parses release bom paths", () => {
        // check this behavior: parses release bom paths.
        expect(MavenReleaseTarget.parse("com/example/demo/1.0.0/demo-bom-1.0.0.pom")).toEqual({
            kind: "file",

            groupId: "com.example",
            artifactId: "demo",
            version: "1.0.0",
            fileName: "demo-bom-1.0.0.pom",
        });
    });

    it("parses arbitrary classified files, not just jar/pom/bom", () => {
        // check this behavior: parses arbitrary classified files, not just jar/pom/bom.
        expect(MavenReleaseTarget.parse("com/example/demo/1.0.0/demo-1.0.0-sources.jar")).toEqual({
            kind: "file",

            groupId: "com.example",
            artifactId: "demo",
            version: "1.0.0",
            fileName: "demo-1.0.0-sources.jar",
        });
        expect(MavenReleaseTarget.parse("com/example/demo/1.0.0/demo-1.0.0-sources.jar.md5")).toEqual({
            kind: "file",

            groupId: "com.example",
            artifactId: "demo",
            version: "1.0.0",
            fileName: "demo-1.0.0-sources.jar.md5",
        });
    });

    it("rejects release filenames containing path components", () => {
        // check this behavior: rejects release filenames containing path components.
        expect(
            MavenReleaseTarget.parse(String.raw`com/example/demo/1.0.0/demo-1.0.0-..\..\..\outside`
            )
        ).toBeNull();
        expect(
            MavenReleaseTarget.parse("com/example/demo/1.0.0/demo-1.0.0-subdirectory/../../demo-1.0.0.jar"
            )
        ).toBeNull();
    });

    it("rejects special dot coordinate components", () => {
        // check this behavior: rejects special dot coordinate components.
        expect(MavenReleaseTarget.parse("./demo/1.0.0/demo-1.0.0.jar")).toBeNull();
        expect(MavenReleaseTarget.parse("com/example/./1.0.0/.-1.0.0.jar")).toBeNull();
        expect(MavenReleaseTarget.parse("com/example/demo/../demo-...jar")).toBeNull();
    });

    it("rejects non-portable release filenames", () => {
        // check this behavior: rejects non-portable release filenames.
        for (const fileName of [
            "demo-1.0.0.jar:stream",
            "demo-1.0.0.jar::$DATA",
            "demo-1.0.0.jar.",
            "demo-1.0.0.jar ",
            "demo-1.0.0-|alias.jar",
            "demo-1.0.0-control\u0000.jar",
        ]) {
            expect(
                MavenReleaseTarget.parse(`com/example/demo/1.0.0/${fileName}`),
                fileName
            ).toBeNull();
        }
    });

    it("rejects invalid release paths", () => {
        // check this behavior: rejects invalid release paths.
        expect(MavenReleaseTarget.parse("com/example/demo/1.0-SNAPSHOT/demo-1.0-SNAPSHOT.jar")).toBeNull();
        expect(MavenReleaseTarget.parse("com/example/demo/1.0.0/wrong-1.0.0.jar")).toBeNull();
        expect(MavenReleaseTarget.parse("com/bad group/demo/1.0.0/demo-1.0.0.jar")).toBeNull();
    });
});
