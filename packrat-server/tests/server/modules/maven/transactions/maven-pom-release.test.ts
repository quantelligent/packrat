// these tests check that a Maven package may use any supported packaging, such as a pom-only parent POM or a zip
// assembly, through the real publisher. The cases include: publishing a pom release without a main artifact;
// requiring each packaging's own main artifact; publishing jar, zip, and pom-packaged packages; and rejecting
// unsupported packagings.
import * as crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {TransactionFixture} from "@/tests/support/transactions/transaction-fixture";
import {TransactionError, Transaction} from "@/core/transactions/transaction";
import type {IncomingFile} from "@/core/transactions/transaction-publisher";
import {MavenCoordinates} from "@/modules/maven/maven-coordinates";
import type {MavenRelease} from "@/modules/maven/maven-release";

let transactionFixture: TransactionFixture;
beforeEach(async () => {
    transactionFixture = await TransactionFixture.create();
});
afterEach(async () => {
    await transactionFixture.close();
});

// ---------------------------------------------------------------------------------------------------------------------
// build the POM of the fixture's demo package with the packaging under test.
function pomXml(packaging: string): string {
    const result: string = `<project><modelVersion>4.0.0</modelVersion><groupId>com.example</groupId>`
        + `<artifactId>demo</artifactId><version>1.0.0</version><packaging>${packaging}</packaging></project>`;
    return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// stage one file followed by the checksums Maven sends with it.
async function stageWithChecksums(transaction: Transaction, file: IncomingFile): Promise<void> {
    await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, transactionFixture.releasesMount, [file]);
    for (const algorithm of ["sha1", "md5"] as const) {
        const checksum: IncomingFile = {
            path: `${file.path}.${algorithm}`,
            buffer: Buffer.from(crypto.createHash(algorithm).update(file.buffer).digest("hex")),
        };
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, transactionFixture.releasesMount, [checksum]);
    }
}

// ---------------------------------------------------------------------------------------------------------------------
async function beginRelease(): Promise<Transaction> {
    const result: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
    return result;
}

describe("pom-packaged Maven releases", () => {
    it("publishes a parent POM without a jar and records its packaging", async () => {
        const transaction: Transaction = await beginRelease();
        await stageWithChecksums(transaction, transactionFixture.file("pom", pomXml("pom")));
        await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor);

        const coordinates: MavenCoordinates = new MavenCoordinates("com.example", "demo", "1.0.0");
        const release: MavenRelease | null = await transactionFixture.mavenModule.releases("releases")!.release(transactionFixture.reader(), coordinates);
        expect(release?.packaging).toBe("pom");
        const fileNames: string[] = release!.files.map((file) => file.fileName).sort();
        expect(fileNames).toEqual(["demo-1.0.0.pom", "demo-1.0.0.pom.md5", "demo-1.0.0.pom.sha1"]);
    });

    it("still requires the jar for a jar release", async () => {
        const transaction: Transaction = await beginRelease();
        await stageWithChecksums(transaction, transactionFixture.file("pom", pomXml("jar")));
        await expect(transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).rejects.toThrow("missing_artifacts");
    });

    it("still requires the jar when the POM leaves packaging unspecified", async () => {
        const transaction: Transaction = await beginRelease();
        await stageWithChecksums(transaction, transactionFixture.file("pom"));
        await expect(transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).rejects.toThrow("missing_artifacts");
    });

    it("publishes a jar release as before", async () => {
        const transaction: Transaction = await beginRelease();
        await transactionFixture.stageMaven(transaction);
        await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor);

        const coordinates: MavenCoordinates = new MavenCoordinates("com.example", "demo", "1.0.0");
        const release: MavenRelease | null = await transactionFixture.mavenModule.releases("releases")!.release(transactionFixture.reader(), coordinates);
        expect(release?.packaging).toBe("jar");
    });

    it("publishes a zip release and records its packaging", async () => {
        const transaction: Transaction = await beginRelease();
        await stageWithChecksums(transaction, transactionFixture.file("pom", pomXml("zip")));
        await stageWithChecksums(transaction, transactionFixture.file("zip", "zip-bytes"));
        await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor);

        const coordinates: MavenCoordinates = new MavenCoordinates("com.example", "demo", "1.0.0");
        const release: MavenRelease | null = await transactionFixture.mavenModule.releases("releases")!.release(transactionFixture.reader(), coordinates);
        expect(release?.packaging).toBe("zip");
        const fileNames: string[] = release!.files.map((file) => file.fileName).sort();
        expect(fileNames).toEqual([
            "demo-1.0.0.pom", "demo-1.0.0.pom.md5", "demo-1.0.0.pom.sha1",
            "demo-1.0.0.zip", "demo-1.0.0.zip.md5", "demo-1.0.0.zip.sha1",
        ]);
    });

    it.each([
        ["zip", "zip"],
        ["war", "war"],
        ["ear", "ear"],
        ["maven-plugin", "jar"],
        ["bundle", "jar"],
    ])("requires the main artifact of packaging %s to be %s", async (packaging: string, extension: string) => {
        const transaction: Transaction = await beginRelease();
        await stageWithChecksums(transaction, transactionFixture.file("pom", pomXml(packaging)));
        const failure: unknown = await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(TransactionError);
        if (failure instanceof TransactionError) {
            expect(failure.message).toBe("missing_artifacts");
            expect(failure.problems).toEqual([`demo-1.0.0.${extension}`]);
        }
    });

    it("rejects unsupported packagings for a release", async () => {
        const transaction: Transaction = await beginRelease();
        const file: IncomingFile = transactionFixture.file("pom", pomXml("rar"));
        const failure: unknown = await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, transactionFixture.releasesMount, [file]).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(TransactionError);
        if (failure instanceof TransactionError) {
            expect(failure.message).toBe("invalid_pom");
            expect(failure.problems.join(" ")).toContain("rar");
            expect(failure.problems.join(" ")).toContain("maven-plugin");
        }
    });
});
