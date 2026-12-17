// this file checks maven metadata behavior. These tests help catch changes that would break callers or stored
// data. The cases include: preserves release XML bytes, version ordering and UTC timestamps; returns no XML for an
// artifact without releases.

import {describe, expect, it} from "vitest";
import {MavenMetadata} from "@/modules/maven/protocol/maven-metadata";
import {MavenRelease} from "@/modules/maven/maven-release";
import {MavenCoordinates} from "@/modules/maven/maven-coordinates";

describe("MavenMetadata wire compatibility", () => {
    it("preserves release XML bytes, version ordering and UTC timestamps", () => {
        // check this behavior: preserves release XML bytes, version ordering and UTC timestamps.
        const state: MavenRelease[] = ["2.0.0", "1.0.0"].map((version) => new MavenRelease(
            new MavenCoordinates("com.example", "demo", version),
            {
                id: "00000000-0000-4000-8000-000000000001",
                version,
                publishedAt: new Date("2026-09-02T01:02:03.000Z"),
                transactionId: "00000000-0000-4000-8000-000000000000",
                publishedBy: "test",
                source: {},
            },
            [],
            null,
        ));
        expect(new MavenMetadata(state).toXml()).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<metadata>
  <groupId>com.example</groupId>
  <artifactId>demo</artifactId>
  <versioning>
    <latest>2.0.0</latest>
    <release>2.0.0</release>
    <versions>
      <version>1.0.0</version>
      <version>2.0.0</version>
    </versions>
    <lastUpdated>20260902010203</lastUpdated>
  </versioning>
</metadata>
`);
    });

    it("has no XML for an artifact without published releases", () => {
        expect(new MavenMetadata([]).toXml()).toBeNull();
    });
});
