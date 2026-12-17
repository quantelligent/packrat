// these tests check that a Maven release may carry attachments next to its jar and pom, such as the zip an assembly
// plugin produces, through the real publisher. The cases include: publishing a release with a -bin.zip attachment and
// serving it back; requiring checksums for the attachment; and rejecting files that do not belong to the release.
import * as crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {TransactionFixture} from "@/tests/support/transactions/transaction-fixture";
import type {Transaction} from "@/core/transactions/transaction";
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
// build the attachment the assembly plugin would upload for the fixture's demo package.
function binZip(content: string): IncomingFile {
    const fileName: string = "demo-1.0.0-bin.zip";
    const result: IncomingFile = {
        path: `com/example/demo/1.0.0/${fileName}`,
        buffer: Buffer.from(content),
    };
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

describe("Maven release attachments", () => {
    it("publishes a release with a -bin.zip attachment and records it", async () => {
        const transaction: Transaction = await beginRelease();
        await transactionFixture.stageMaven(transaction);
        await stageWithChecksums(transaction, binZip("zip-bytes"));
        await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor);

        const coordinates: MavenCoordinates = new MavenCoordinates("com.example", "demo", "1.0.0");
        const release: MavenRelease | null = await transactionFixture.mavenModule.releases("releases")!.release(transactionFixture.reader(), coordinates);
        const fileNames: string[] = release!.files.map((file) => file.fileName);
        expect(fileNames).toContain("demo-1.0.0-bin.zip");
        expect(fileNames).toContain("demo-1.0.0.jar");
        expect(release?.packaging).toBe("jar");
    });

    it("rejects an attachment whose checksum does not match", async () => {
        const transaction: Transaction = await beginRelease();
        await transactionFixture.stageMaven(transaction);
        const file: IncomingFile = binZip("zip-bytes");
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, transactionFixture.releasesMount, [file]);
        const wrong: IncomingFile = {
            path: `${file.path}.sha1`,
            buffer: Buffer.from("0".repeat(40)),
        };
        await expect(transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, transactionFixture.releasesMount, [wrong])).rejects.toThrow("checksum_mismatch");
    });

    it("rejects a file that does not belong to the release", async () => {
        const transaction: Transaction = await beginRelease();
        const stray: IncomingFile = {
            path: "com/example/demo/1.0.0/other-1.0.0-bin.zip",
            buffer: Buffer.from("zip-bytes"),
        };
        await expect(transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, transactionFixture.releasesMount, [stray])).rejects.toThrow();
    });
});
