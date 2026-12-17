// this file checks the Maven releases read from the catalog: a release reads back with its files, its publisher, the
// source it was built from and what its POM declares; releases are ordered by version and listed in maven-metadata.xml;
// and a published release is sealed, so a second deploy of it is refused.
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {TransactionFixture} from "@/tests/support/transactions/transaction-fixture";
import * as mavenTestRelease from "@/tests/support/maven/maven-test-release";
import {MavenReleaseRepository} from "@/modules/maven/persistence/maven-release-repository";
import {MavenCoordinates} from "@/modules/maven/maven-coordinates";
import type {MavenRelease} from "@/modules/maven/maven-release";
import type {PublishedFile} from "@/core/catalog/catalog-reader";

// the transactions and catalog the releases are published through.
let transactionFixture: TransactionFixture;
// the releases repository under test.
let mavenReleaseRepository: MavenReleaseRepository;

beforeEach(async () => {
    transactionFixture = await TransactionFixture.create();
    mavenReleaseRepository = new MavenReleaseRepository(transactionFixture.catalogReader, transactionFixture.releasesMount);
});
afterEach(async () => {
    await transactionFixture.close();
});

describe("MavenReleaseRepository", () => {
    it("reads a release back with its files, publisher, source and POM", async () => {
        const coordinates: MavenCoordinates = new MavenCoordinates("com.example", "demo", "1.0.0");
        expect(await mavenReleaseRepository.release(transactionFixture.reader(), coordinates)).toBeNull();
        await mavenTestRelease.publishMavenRelease(
            transactionFixture.transactionClient,
            "1.0.0",
            {
                source: {
                    githubCommit: "deadbeefcafebabe",
                    githubRepo: "https://github.com/example/demo",
                },
                pomExtra: [
                    "<packaging>jar</packaging>",
                    "<name>Demo</name>",
                    "<description>A demo</description>",
                    "<licenses><license><name>MIT</name></license></licenses>",
                    "<dependencies><dependency><groupId>org.example</groupId><artifactId>lib</artifactId><version>2.0</version></dependency></dependencies>",
                ].join(""),
            },
        );

        const release: MavenRelease | null = await mavenReleaseRepository.release(transactionFixture.reader(), coordinates);
        expect(release).toMatchObject({
            groupId: "com.example",
            artifactId: "demo",
            version: "1.0.0",
            packaging: "jar",
            createdBy: "service:ci-publisher",
            name: "Demo",
            description: "A demo",
            licenses: ["MIT"],
            dependencies: [
                {
                    groupId: "org.example",
                    artifactId: "lib",
                    version: "2.0",
                },
            ],
            githubCommit: "deadbeefcafebabe",
            githubRepo: "https://github.com/example/demo",
        });
        expect(release?.files.map((file) => file.fileName)).toEqual([
            "demo-1.0.0.jar",
            "demo-1.0.0.jar.md5",
            "demo-1.0.0.jar.sha1",
            "demo-1.0.0.pom",
            "demo-1.0.0.pom.md5",
            "demo-1.0.0.pom.sha1",
        ]);
        const jar: PublishedFile | null = await mavenReleaseRepository.file(transactionFixture.reader(), coordinates, "demo-1.0.0.jar");
        expect(jar?.path).toBe("/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar");
        expect((await mavenReleaseRepository.read(jar!)).toString()).toBe("jar 1.0.0");
        expect(await mavenReleaseRepository.file(transactionFixture.reader(), coordinates, "demo-1.0.0-sources.jar")).toBeNull();
    });

    it("orders releases by version and lists them in maven-metadata.xml", async () => {
        const artifact: {groupId: string; artifactId: string} = {
            groupId: "com.example",
            artifactId: "demo",
        };
        expect(await mavenReleaseRepository.metadataXml(transactionFixture.reader(), artifact)).toBeNull();
        for (const version of ["1.10.0", "1.2.0", "1.9.0"]) {
            await mavenTestRelease.publishMavenRelease(transactionFixture.transactionClient, version);
        }
        expect((await mavenReleaseRepository.releases(transactionFixture.reader(), artifact)).map((release) => release.version)).toEqual(["1.2.0", "1.9.0", "1.10.0"]);
        expect((await mavenReleaseRepository.allReleases(transactionFixture.reader())).map((release) => release.version)).toEqual(["1.2.0", "1.9.0", "1.10.0"]);
        const xml: string | null = await mavenReleaseRepository.metadataXml(transactionFixture.reader(), artifact);
        expect(xml).toContain("<latest>1.10.0</latest>");
        expect(xml).toContain("<version>1.2.0</version>");
    });

    it("refuses a second deploy of a published release and a deploy to an unknown repository", async () => {
        await mavenTestRelease.publishMavenRelease(transactionFixture.transactionClient, "1.0.0");
        await expect(mavenTestRelease.publishMavenRelease(transactionFixture.transactionClient, "1.0.0")).rejects.toThrow("version_exists");
        await expect(mavenTestRelease.publishMavenRelease(transactionFixture.transactionClient, "2.0.0", {repositoryName: "missing"})).rejects.toThrow("unknown_repository");
    });
});
