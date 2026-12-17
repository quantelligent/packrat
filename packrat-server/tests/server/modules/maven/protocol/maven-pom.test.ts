// this file checks maven pom behavior. These tests help catch changes that would break callers or stored data. The
// cases include: resolves inherited coordinates and default packaging into a domain object; rejects incomplete XML
// and preserves explicit BOM packaging; reads the optional publication metadata and skips malformed entries.

import {describe, expect, it} from "vitest";
import {MavenPom} from "@/modules/maven/protocol/maven-pom";
import {MavenCoordinates} from "@/modules/maven/maven-coordinates";

describe("MavenPom", () => {
    it("explains unresolved properties before they become invalid coordinates", async () => {
        await expect(MavenPom.fromXml(`<project><modelVersion>4.0.0</modelVersion>
            <groupId>com.example</groupId><artifactId>demo</artifactId><version>\${version}</version></project>`))
            .rejects.toMatchObject({problems: [expect.stringContaining("POM version still contains ${version}")]});
    });

    it("explains missing coordinates, identity mismatches, and unsupported packaging", async () => {
        await expect(MavenPom.fromXml(`<project><modelVersion>4.0.0</modelVersion>
            <groupId>com.example</groupId><version>1.0</version></project>`))
            .rejects.toMatchObject({problems: ["The POM is missing artifactId."]});
        const pom: MavenPom = await MavenPom.fromXml(`<project><modelVersion>4.0.0</modelVersion>
            <groupId>com.example</groupId><artifactId>wrong</artifactId><version>1.0</version><packaging>war</packaging></project>`);
        expect(pom.problems(new MavenCoordinates("com.example", "demo", "1.0"), "jar"))
            .toEqual([expect.stringContaining("com.example:wrong:1.0"), expect.stringContaining("packaging is war")]);
    });

    it("resolves inherited coordinates and default packaging into a domain object", async () => {
        // check this behavior: resolves inherited coordinates and default packaging into a domain object.
        const pom: MavenPom = await MavenPom.fromXml(`<project>
            <modelVersion>4.0.0</modelVersion><parent><groupId>com.example</groupId><version>1.0</version></parent>
            <artifactId>demo</artifactId><name> Demo </name>
        </project>`);
        expect(pom.coordinates).toBeInstanceOf(MavenCoordinates);
        expect(pom.name).toBe("Demo");
        expect(pom.doesMatch(new MavenCoordinates("com.example", "demo", "1.0"), "jar")).toBe(true);
        expect(pom.doesMatch(new MavenCoordinates("com.example", "other", "1.0"), "jar")).toBe(false);
        expect(pom.doesMatch(pom.coordinates, "pom")).toBe(false);
    });

    it("rejects incomplete XML and preserves explicit BOM packaging", async () => {
        // check this behavior: rejects incomplete XML and preserves explicit BOM packaging.
        await expect(MavenPom.fromXml("<project/>")).rejects.toThrow("invalid_pom");
        const pom: MavenPom = await MavenPom.fromXml(`<project><modelVersion>4.0.0</modelVersion>
            <groupId>com.example</groupId><artifactId>demo-bom</artifactId><version>1.0</version><packaging>pom</packaging></project>`);
        expect(pom.doesMatch(pom.coordinates, "pom")).toBe(true);
    });

    it("reads the optional publication metadata and skips malformed entries", async () => {
        // check this behavior: reads the optional publication metadata and skips malformed entries.
        const pom: MavenPom = await MavenPom.fromXml(`<project>
            <modelVersion>4.0.0</modelVersion>
            <groupId>com.example</groupId><artifactId>demo</artifactId><version>1.0</version>
            <url>https://example.com/demo</url>
            <licenses>
                <license><name>MIT</name></license>
                <license><name>Apache-2.0</name></license>
                <license><comments>no name here</comments></license>
            </licenses>
            <scm><url>https://github.com/example/demo.git</url></scm>
            <dependencies>
                <dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId><version>2.0.13</version></dependency>
                <dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><scope>test</scope></dependency>
                <dependency><artifactId>missing-group</artifactId></dependency>
            </dependencies>
        </project>`);
        expect(pom.url).toBe("https://example.com/demo");
        expect(pom.scmUrl).toBe("https://github.com/example/demo.git");
        expect(pom.licenses).toEqual(["MIT", "Apache-2.0"]);
        expect(pom.dependencies).toEqual([
            {groupId: "org.slf4j", artifactId: "slf4j-api", version: "2.0.13"},
            {groupId: "org.junit.jupiter", artifactId: "junit-jupiter", scope: "test"},
        ]);
    });

    it("defaults to empty metadata when the POM declares none", async () => {
        // check this behavior: defaults to empty metadata when the POM declares none.
        const pom: MavenPom = await MavenPom.fromXml(`<project>
            <modelVersion>4.0.0</modelVersion>
            <groupId>com.example</groupId><artifactId>demo</artifactId><version>1.0</version>
        </project>`);
        expect(pom.url).toBeUndefined();
        expect(pom.scmUrl).toBeUndefined();
        expect(pom.licenses).toEqual([]);
        expect(pom.dependencies).toEqual([]);
    });
});
