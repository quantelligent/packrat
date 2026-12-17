// this publishes a Maven release of com.example:demo through a real transaction, as mvn deploy would: a jar and a POM,
// each followed by its SHA-1 and MD5 checksums, so tests read releases the way the server publishes them.
import * as crypto from "node:crypto";
import type {Actor} from "@/core/auth/actor";
import type {Transaction, TransactionSource} from "@/core/transactions/transaction";
import type {TransactionClient} from "@/tests/support/transactions/transaction-client";
import type {IncomingFile} from "@/core/transactions/transaction-publisher";
import {Mount} from "@/core/namespace/mount";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";

// =====================================================================================================================
// what a test may change about the release it publishes.
export type MavenTestReleaseOptions = {
    // the repository to publish to; releases when not given.
    repositoryName?: string;
    // Maven group; com.example when not given.
    groupId?: string;
    // Maven artifact; demo when not given.
    artifactId?: string;
    // who publishes it; an upload key that may write anywhere when not given.
    actor?: Actor;
    // the source the release was built from.
    source?: TransactionSource;
    // what the POM declares inside its project element, besides its coordinates.
    pomExtra?: string;
    // more files of the release, by file name, published with their checksums.
    extraFiles?: Map<string, Buffer>;
};

// =====================================================================================================================
// the POM of com.example:demo at a version.
export function demoPom(version: string, pomExtra: string = "", groupId: string = "com.example", artifactId: string = "demo"): string {
    const result: string = [
        "<project>",
        "<modelVersion>4.0.0</modelVersion>",
        `<groupId>${groupId}</groupId>`,
        `<artifactId>${artifactId}</artifactId>`,
        `<version>${version}</version>`,
        pomExtra,
        "</project>",
    ].join("");
    return result;
}

// =====================================================================================================================
// publish com.example:demo at a version in a transaction of its own, and return the committed transaction.
export async function publishMavenRelease(
    transactionClient: TransactionClient,
    version: string,
    options: MavenTestReleaseOptions = {},
): Promise<Transaction> {
    const actor: Actor = options.actor ?? uploadKeyFixture.uploadKeyActor();
    const mount: Mount = new Mount("maven", options.repositoryName ?? "releases");
    const groupId: string = options.groupId ?? "com.example";
    const artifactId: string = options.artifactId ?? "demo";
    const contents: Map<string, Buffer> = new Map([
        [`${artifactId}-${version}.jar`, Buffer.from(`jar ${version}`)],
        [`${artifactId}-${version}.pom`, Buffer.from(demoPom(version, options.pomExtra, groupId, artifactId))],
        ...(options.extraFiles ?? new Map()),
    ]);
    const files: IncomingFile[] = [];
    for (const [fileName, buffer] of contents) {
        const filePath: string = `${groupId.split(".").join("/")}/${artifactId}/${version}/${fileName}`;
        files.push({
            path: filePath,
            buffer,
            source: options.source,
        });
        for (const algorithm of ["sha1", "md5"]) {
            files.push({
                path: `${filePath}.${algorithm}`,
                buffer: Buffer.from(crypto.createHash(algorithm).update(buffer).digest("hex")),
            });
        }
    }
    const transaction: Transaction = await transactionClient.begin(actor);
    await transactionClient.stage(transaction.id, actor, mount, files);
    const result: Transaction = await transactionClient.commit(transaction.id, actor);
    return result;
}
