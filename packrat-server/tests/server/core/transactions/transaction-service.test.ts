// these tests exercise the shared lifecycle and its real publishers, including interrupted catalog writes.
import type {TestQueryResult} from "@/tests/support/test-database";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {TransactionFixture} from "@/tests/support/transactions/transaction-fixture";
import {Transaction} from "@/core/transactions/transaction";
import type {TransactionService} from "@/core/transactions/transaction-service";
import type {IncomingFile} from "@/core/transactions/transaction-publisher";
import type {TransactionFile} from "@/core/transactions/transaction";
import {MavenCoordinates} from "@/modules/maven/maven-coordinates";
import type {MavenReleaseRepository} from "@/modules/maven/persistence/maven-release-repository";
import {MavenCatalog} from "@/http/modules/maven/ui/maven-catalog";
import {Actor} from "@/core/auth/actor";
import {PypiTestPackage} from "@/tests/support/pypi/pypi-test-package";
import {PypiProject} from "@/modules/pypi/model/pypi-project";
import {ArtifactsModule} from "@/modules/artifacts/artifacts-module";
import {PypiModule} from "@/modules/pypi/pypi-module";
import {Mount} from "@/core/namespace/mount";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";
import type {EntityManager} from "@mikro-orm/sql";
import {TransactionClient} from "@/tests/support/transactions/transaction-client";

let transactionFixture: TransactionFixture;
beforeEach(async () => {
    transactionFixture = await TransactionFixture.create();
});
afterEach(async () => {
    vi.restoreAllMocks();
    await transactionFixture.close();
});

// ---------------------------------------------------------------------------------------------------------------------
function pythonFile(sample: PypiTestPackage): IncomingFile {
    const buffer: Buffer = sample.wheel();
    return { path: sample.fileName, buffer, input: { ":action": "file_upload", protocol_version: "1", name: sample.name,
            version: sample.version, metadata_version: "2.4", filetype: "bdist_wheel", pyversion: "py3",
            sha256_digest: crypto.createHash("sha256").update(buffer).digest("hex") } };
}
describe("shared transaction model and storage", () => {
    it("expires at the exact deadline, validates records and returns detached state", async () => {
        const transaction: Transaction = await transactionFixture.generic();
        const record: ReturnType<Transaction["toJSON"]> = transaction.toJSON();
        expect(transaction.isExpired(Date.parse(record.expiresAt) - 1)).toBe(false);
        expect(transaction.isExpired(Date.parse(record.expiresAt))).toBe(true);
        record.status = "committed";
        expect(transaction.status).toBe("open");
        expect(() => new Transaction({ ...record, id: "../escape" })).toThrow();
        expect(() => new Transaction({ ...record, files: [{}] })).toThrow();
        await expect(transactionFixture.load("../escape")).rejects.toThrow("invalid_transaction_id");
        await expect(transactionFixture.load(crypto.randomUUID())).rejects.toThrow("transaction_not_found");
        expect((await transactionFixture.load(transaction.id)).toJSON()).toEqual(transaction.toJSON());
    });
    it("stores files under subdirectories and rejects paths that leave the transaction", async () => {
        const transaction: Transaction = await transactionFixture.generic();
        const bytes: Buffer = Buffer.from("data");
        const readme: TransactionFile = {
            path: "/artifacts/main/docs/guide/readme.txt",
            size: bytes.length,
            sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
            package: {
                name: "docs",
                version: "guide",
            },
        };
        await transactionFixture.entityManager.transactional(
            (entityManager: EntityManager) => transactionFixture.transactionStore.writeFile(entityManager, transaction, readme, bytes, []),
        );
        transaction.received(readme);
        expect((await transactionFixture.transactionStore.readFile(transaction, "/artifacts/main/docs/guide/readme.txt")).toString()).toBe("data");
        const unsafePaths: string[] = [
            "/artifacts/main/../outside.txt",
            "/artifacts/main/docs/../../outside.txt",
            "relative/readme.txt",
            "/artifacts/main/docs//readme.txt",
            "/artifacts/main/docs/",
            "/artifacts/main/docs/./readme.txt",
            "/artifacts/main/docs\\readme.txt",
        ];
        for (const unsafe of unsafePaths) {
            const unsafeFile: TransactionFile = {
                ...readme,
                path: unsafe,
            };
            await expect(transactionFixture.entityManager.transactional(
                (entityManager: EntityManager) => transactionFixture.transactionStore.writeFile(entityManager, transaction, unsafeFile, bytes, []),
            )).rejects.toThrow("invalid_file_name");
        }
    });
    it("requires the owner on status, upload, metadata, commit and cancel", async () => {
        const transaction: Transaction = await transactionFixture.generic();
        const stranger: Actor = uploadKeyFixture.uploadKeyActor(["/"], crypto.randomUUID());
        for (const operation of [
            () => transactionFixture.transactionClient.inspect(transaction.id, stranger),
            () => transactionFixture.transactionClient.stage(transaction.id, stranger, ArtifactsModule.mount, []),
            () => transactionFixture.transactionClient.updateSource(transaction.id, stranger, {}),
            () => transactionFixture.transactionClient.commit(transaction.id, stranger),
            () => transactionFixture.transactionClient.cancel(transaction.id, stranger),
        ]) {
            await expect(operation()).rejects.toThrow("transaction_forbidden");
        }
    });
    it("rejects an invalid declaration when it is written, leaving the transaction open", async () => {
        const transaction: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        await expect(transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("buildinfo.json", "{}")])).rejects.toThrow("invalid_buildinfo");
        await expect(transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("buildinfo.json", "not json")])).rejects.toThrow("invalid_buildinfo");
        const saved: Transaction = await transactionFixture.load(transaction.id);
        expect(saved.status).toBe("open");
        expect(saved.files).toHaveLength(0);
    });
    it("expires uploads at the deadline without publishing", async () => {
        const transaction: Transaction = await transactionFixture.generic();
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "data")]);
        vi.spyOn(Date, "now").mockReturnValue(Date.parse(transaction.toJSON().expiresAt));
        await expect(transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).rejects.toThrow("transaction_expired");
        // the refused commit stores nothing; the status report stores the expiry it reports.
        expect((await transactionFixture.load(transaction.id)).status).toBe("open");
        expect((await transactionFixture.transactionClient.inspect(transaction.id, transactionFixture.actor)).status).toBe("expired");
        expect((await transactionFixture.load(transaction.id)).status).toBe("expired");
        expect(await transactionFixture.isGenericPublished()).toBe(false);
    });
    it("cancels idempotently and rejects every later lifecycle change", async () => {
        const transaction: Transaction = await transactionFixture.generic();
        await transactionFixture.transactionClient.cancel(transaction.id, transactionFixture.actor);
        expect((await transactionFixture.transactionClient.cancel(transaction.id, transactionFixture.actor)).status).toBe("cancelled");
        await expect(transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).rejects.toThrow("transaction_not_open");
        await expect(transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, ArtifactsModule.mount, [])).rejects.toThrow("transaction_not_open");
    });
    it("never resumes an open upload automatically during restart cleanup", async () => {
        const transaction: Transaction = await transactionFixture.generic();
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "data")]);
        await new TransactionClient(transactionFixture.entityManager, transactionFixture.reopen()).expireAbandoned();
        expect((await transactionFixture.load(transaction.id)).status).toBe("open");
        expect(await transactionFixture.isGenericPublished()).toBe(false);
    });
});
describe("generic packages", () => {
    it("leaves validation errors open, accepts retries and publishes only at commit", async () => {
        const transaction: Transaction = await transactionFixture.generic();
        await expect(transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).rejects.toThrow("missing_artifacts");
        await expect(transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "bad!")])).rejects.toThrow("checksum_mismatch");
        await expect(transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, ArtifactsModule.mount, [{path: "payload.bin", buffer: Buffer.from("data")}])).rejects.toThrow("invalid_file_name");
        for (let attempt: number = 0; attempt < 2; attempt++) {
            await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "data")]);
        }
        expect(await transactionFixture.isGenericPublished()).toBe(false);
        await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor);
        expect((await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).status).toBe("committed");
        expect(await transactionFixture.artifactRepository.listArtifacts(transactionFixture.reader(), "demo", "1.0.0")).toEqual(["payload.bin"]);
        expect((await transactionFixture.artifactRepository.readArtifact(transactionFixture.reader(), "demo", "1.0.0", "payload.bin"))?.toString()).toBe("data");
        expect(await transactionFixture.artifactRepository.readArtifact(transactionFixture.reader(), "demo", "1.0.0", "buildinfo.json")).toBeNull();
        expect(JSON.parse((await transactionFixture.artifactRepository.readBuildInfoJson(transactionFixture.reader(), "demo", "1.0.0"))!).builder).toBe("test");
    });

    it("publishes nothing but the files written, so no NuGet package appears", async () => {
        const transaction: Transaction = await transactionFixture.generic();
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "data")]);
        await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor);
        const published: TestQueryResult<{path: string}> = await transactionFixture.testDatabase.query<{path: string}>("SELECT path FROM catalog_files ORDER BY path");
        expect(published.rows.map((row) => row.path)).toEqual([
            "/artifacts/main/demo/1.0.0/buildinfo.json",
            "/artifacts/main/demo/1.0.0/payload.bin",
        ]);
    });

    it("goes straight from open to committed, and stays open when the catalog write fails", async () => {
        const transaction: Transaction = await transactionFixture.generic();
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "data")]);
        vi.spyOn(transactionFixture.transactionStore, "complete").mockRejectedValueOnce(new Error("database_unavailable"));
        await expect(transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).rejects.toThrow("database_unavailable");
        expect((await transactionFixture.load(transaction.id)).status).toBe("open");
        expect(await transactionFixture.isGenericPublished()).toBe(false);
        expect((await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).status).toBe("committed");
        expect(await transactionFixture.isGenericPublished()).toBe(true);
    });

    it("rechecks staged bytes and seals a published version against every other transaction", async () => {
        const first: Transaction = await transactionFixture.generic();
        const second: Transaction = await transactionFixture.generic();
        for (const transaction of [first, second]) {
            await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "data")]);
        }
        const payload: TransactionFile | undefined = (await transactionFixture.load(first.id)).files.find((file) => file.path.endsWith("/payload.bin"));
        await fs.writeFile(path.join(transactionFixture.root, "blobs", payload!.sha256.slice(0, 2), payload!.sha256), "oops");
        await expect(transactionFixture.transactionClient.commit(first.id, transactionFixture.actor)).rejects.toThrow("staged_file_changed");
        await transactionFixture.transactionClient.stage(first.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "data")]);
        const results: PromiseSettledResult<Transaction>[] = await Promise.allSettled([
            transactionFixture.transactionClient.commit(first.id, transactionFixture.actor), transactionFixture.transactionClient.commit(second.id, transactionFixture.actor),
        ]);
        expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
        const refused: PromiseRejectedResult[] = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
        expect(refused.map((result) => (result.reason as Error).message)).toEqual(["version_exists"]);
        const statuses: string[] = [(await transactionFixture.load(first.id)).status, (await transactionFixture.load(second.id)).status].sort();
        expect(statuses).toEqual(["committed", "open"]);
    });

    it("refuses a sealed version in the catalog even when the module's own check is passed", async () => {
        const earlier: Transaction = await transactionFixture.generic();
        await transactionFixture.transactionClient.stage(earlier.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "data")]);
        await transactionFixture.transactionClient.commit(earlier.id, transactionFixture.actor);
        const later: Transaction = await transactionFixture.generic();
        await transactionFixture.transactionClient.stage(later.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "data")]);
        vi.spyOn(transactionFixture.artifactRepository, "version").mockResolvedValueOnce(null);
        await expect(transactionFixture.transactionClient.commit(later.id, transactionFixture.actor)).rejects.toThrow("version_exists");
        expect((await transactionFixture.load(later.id)).status).toBe("open");
    });
});
describe("Maven adapter", () => {
    it("stages and explicitly commits a release", async () => {
        const transaction: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        await transactionFixture.stageMaven(transaction);
        const mavenCatalog: MavenCatalog = new MavenCatalog(transactionFixture.mavenModule);
        expect((await mavenCatalog.packages(transactionFixture.reader(), "releases"))?.packages).toHaveLength(0);
        await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor);
        expect((await mavenCatalog.packages(transactionFixture.reader(), "releases"))?.packages).toHaveLength(1);
        expect((await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).status).toBe("committed");
        const packageNames: string[] = (await transactionFixture.load(transaction.id)).groups().map((group) => `${group.mount.path} ${group.package.name} ${group.package.version}`);
        expect(packageNames).toEqual(["/maven/releases com.example/demo 1.0.0"]);
    });
    it("rejects a snapshot version with its own error code before accepting the file", async () => {
        const transaction: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        const file: IncomingFile = transactionFixture.file("jar");
        const snapshot: IncomingFile = {
            ...file,
            path: "com/example/demo/1.0-SNAPSHOT/demo-1.0-SNAPSHOT.jar",
        };
        await expect(transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, transactionFixture.releasesMount, [snapshot])).rejects.toThrow("snapshots_not_supported");
        expect((await transactionFixture.load(transaction.id)).files).toHaveLength(0);
    });
    it("rejects a write to a repository that is not configured, and to a module that is not enabled", async () => {
        const transaction: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        await expect(transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, new Mount("maven", "missing"), [transactionFixture.file("jar")])).rejects.toThrow("unknown_repository");
        await expect(transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, new Mount("npm", "main"), [transactionFixture.file("jar")])).rejects.toThrow("unknown_mount");
    });
    it("rejects unsafe paths and case-only aliases, and accepts another package in the same transaction", async () => {
        const transaction: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        const file: IncomingFile = transactionFixture.file("jar");
        await expect(transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, transactionFixture.releasesMount, [{ ...file, path: "../outside.jar" }])).rejects.toThrow();
        expect((await transactionFixture.load(transaction.id)).files).toHaveLength(0);
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, transactionFixture.releasesMount, [file]);
        await expect(transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, transactionFixture.releasesMount, [{ ...file, path: "com/example/demo/1.0.0/DEMO-1.0.0.jar" }])).rejects.toThrow();
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, transactionFixture.releasesMount, [{ ...file, path: "com/example/other/1.0.0/other-1.0.0.jar" }]);
        const saved: Transaction = await transactionFixture.load(transaction.id);
        expect(saved.files).toHaveLength(2);
        expect(saved.groups().map((group) => group.package.name)).toEqual(["com.example/demo", "com.example/other"]);
    });
    it("replaces a file and forgets its old checksums together, or not at all", async () => {
        const transaction: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        await transactionFixture.stageMaven(transaction);
        const before: Transaction = await transactionFixture.load(transaction.id);
        vi.spyOn(transactionFixture.blobStore, "put").mockRejectedValueOnce(new Error("disk_full"));
        await expect(transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, transactionFixture.releasesMount, [transactionFixture.file("jar", "replacement")])).rejects.toThrow("disk_full");
        expect((await transactionFixture.load(transaction.id)).files).toEqual(before.files);
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, transactionFixture.releasesMount, [transactionFixture.file("jar", "replacement")]);
        const names: string[] = (await transactionFixture.load(transaction.id)).files.map((file) => path.posix.basename(file.path)).sort();
        expect(names).toEqual(["demo-1.0.0.jar", "demo-1.0.0.pom", "demo-1.0.0.pom.md5", "demo-1.0.0.pom.sha1"]);
        await expect(transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).rejects.toThrow("missing_checksums");
    });
    it("leaves the release unpublished and the transaction open when the catalog write fails, so commit can be retried", async () => {
        const transaction: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        await transactionFixture.stageMaven(transaction);
        vi.spyOn(transactionFixture.transactionStore, "complete").mockRejectedValueOnce(new Error("save_interrupted"));
        await expect(transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).rejects.toThrow("save_interrupted");
        expect((await transactionFixture.load(transaction.id)).status).toBe("open");
        const mavenReleaseRepository: MavenReleaseRepository = transactionFixture.mavenModule.releases("releases")!;
        const coordinates: MavenCoordinates = new MavenCoordinates("com.example", "demo", "1.0.0");
        expect(await mavenReleaseRepository.release(transactionFixture.reader(), coordinates)).toBeNull();
        vi.restoreAllMocks();
        expect((await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).status).toBe("committed");
        expect(await mavenReleaseRepository.release(transactionFixture.reader(), coordinates)).not.toBeNull();
    });
});
describe("cleanup and commit locking", () => {
    it("continues cleanup when a different transaction record is damaged", async () => {
        const transaction: Transaction = await transactionFixture.generic();
        const damaged: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        await transactionFixture.testDatabase.query(
            "INSERT INTO transaction_files (transaction_id, path, sha256, size, package_name, package_version) VALUES ($1, 'not-a-namespace-path', $2, 0, 'demo', '1')",
            [damaged.id, "0".repeat(64)],
        );
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(Date, "now").mockReturnValue(Date.parse(transaction.toJSON().expiresAt));
        await transactionFixture.transactionClient.expireAbandoned();
        expect((await transactionFixture.load(transaction.id)).status).toBe("expired");
    });

    it("keeps the accepted file list locked while commit waits for publication", async () => {
        const transaction: Transaction = await transactionFixture.generic();
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "data")]);
        let release: () => void = () => undefined;
        let entered: () => void = () => undefined;
        const gate: Promise<void> = new Promise((resolve) => {release = resolve;});
        const publishing: Promise<void> = new Promise((resolve) => {entered = resolve;});
        const complete: typeof transactionFixture.transactionStore.complete = transactionFixture.transactionStore.complete.bind(transactionFixture.transactionStore);
        vi.spyOn(transactionFixture.transactionStore, "complete").mockImplementation(async (...args) => {
            entered();
            await gate;
            await complete(...args);
        });
        const commit: Promise<Transaction> = transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor);
        await publishing;
        const pending: Promise<Transaction> = transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "data")]);
        const assertion: Promise<void> = expect(pending).rejects.toThrow("transaction_not_open");
        release();
        await commit;
        await assertion;
    });
});

describe("upload key repositories", () => {
    it("lets a key write only to its repositories, and checks them again at commit", async () => {
        const releasesOnly: Actor = uploadKeyFixture.uploadKeyActor(["/maven/releases"]);
        const transaction: Transaction = await transactionFixture.transactionClient.begin(releasesOnly);
        await transactionFixture.transactionClient.stage(transaction.id, releasesOnly, transactionFixture.releasesMount, [transactionFixture.file("pom")]);
        await expect(transactionFixture.transactionClient.stage(transaction.id, releasesOnly, PypiModule.mount, [pythonFile(new PypiTestPackage())])).rejects.toThrow("upload_forbidden");
        await expect(transactionFixture.transactionClient.stage(transaction.id, releasesOnly, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "data")])).rejects.toThrow("upload_forbidden");
        expect((await transactionFixture.load(transaction.id)).files).toHaveLength(1);
        // the same key, after an administrator narrowed it to Python, may no longer commit the Maven files.
        const narrowed: Actor = uploadKeyFixture.uploadKeyActor(["/pypi/main"]);
        await expect(transactionFixture.transactionClient.commit(transaction.id, narrowed)).rejects.toThrow("upload_forbidden");
        expect((await transactionFixture.load(transaction.id)).status).toBe("open");
    });

    it("belongs to the key that opened it, so another key cannot use it", async () => {
        const transaction: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        const otherKey: Actor = uploadKeyFixture.uploadKeyActor(["/"], crypto.randomUUID());
        await expect(transactionFixture.transactionClient.inspect(transaction.id, otherKey)).rejects.toThrow("transaction_forbidden");
        await expect(transactionFixture.transactionClient.stage(transaction.id, otherKey, transactionFixture.releasesMount, [transactionFixture.file("pom")])).rejects.toThrow("transaction_forbidden");
    });
});

describe("Python adapter", () => {
    it("publishes a batch together or not at all, and stays open when the catalog write fails", async () => {
        const transaction: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        const first: IncomingFile = pythonFile(new PypiTestPackage());
        const second: IncomingFile = {...first, path: first.path.replace("-py3", "-1-py3")};
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, PypiModule.mount, [first, second]);
        vi.spyOn(transactionFixture.transactionStore, "complete").mockRejectedValueOnce(new Error("database_unavailable"));
        await expect(transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).rejects.toThrow("database_unavailable");
        expect((await transactionFixture.load(transaction.id)).status).toBe("open");
        expect(await transactionFixture.pypiRepository.files(transactionFixture.reader(), new PypiProject("packrat-sample"))).toHaveLength(0);
        expect((await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).status).toBe("committed");
        expect(await transactionFixture.pypiRepository.files(transactionFixture.reader(), new PypiProject("packrat-sample"))).toHaveLength(2);
    });

    it("publishes several projects from one transaction and keeps them hidden until commit", async () => {
        const transaction: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, PypiModule.mount, [pythonFile(new PypiTestPackage())]);
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, PypiModule.mount, [pythonFile(new PypiTestPackage("other"))]);
        expect(await transactionFixture.pypiRepository.projects(transactionFixture.reader())).toEqual([]);
        await transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor);
        expect(await transactionFixture.pypiRepository.projects(transactionFixture.reader())).toHaveLength(2);
    });
});

describe("catalog and blob store", () => {
    // ---------------------------------------------------------------------------------------------------------------------
    async function count(sql: string, values: unknown[] = []): Promise<number> {
        const result: TestQueryResult<{count: string}> = await transactionFixture.testDatabase.query<{count: string}>(sql, values);
        return Number(result.rows[0].count);
    }

    it("records a commit's files in the catalog with the next sequence number of its repository", async () => {
        const first: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        await transactionFixture.stageMaven(first);
        expect(await count("SELECT count(*) AS count FROM catalog_files")).toBe(0);
        await transactionFixture.transactionClient.commit(first.id, transactionFixture.actor);
        expect(await count("SELECT count(*) AS count FROM catalog_files JOIN repositories ON repositories.id = catalog_files.repository_id WHERE added_txn = $1 AND added_seq = 1 AND repositories.module_name = 'maven' AND repositories.name = 'releases'", [first.id])).toBe(6);
        expect(await count("SELECT count(*) AS count FROM catalog_versions JOIN catalog_packages ON catalog_packages.id = package_id WHERE name = 'com.example/demo' AND version = '1.0.0'")).toBe(1);

        // one transaction writing a generic package and a Python project numbers its change in each repository.
        const second: Transaction = await transactionFixture.generic();
        await transactionFixture.transactionClient.stage(second.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("payload.bin", "data")]);
        await transactionFixture.transactionClient.stage(second.id, transactionFixture.actor, PypiModule.mount, [pythonFile(new PypiTestPackage())]);
        await transactionFixture.transactionClient.commit(second.id, transactionFixture.actor);
        const commits: TestQueryResult<{module_name: string; name: string; seq: string}> = await transactionFixture.testDatabase.query<{module_name: string; name: string; seq: string}>(
            "SELECT repositories.module_name, repositories.name, seq FROM catalog_commits JOIN repositories ON repositories.id = catalog_commits.repository_id WHERE transaction_id = $1 ORDER BY repositories.module_name, repositories.name",
            [second.id],
        );
        expect(commits.rows.map((row) => `/${row.module_name}/${row.name} ${row.seq}`)).toEqual(["/artifacts/main 1", "/pypi/main 1"]);
        const manifestPaths: string[] = (await transactionFixture.load(second.id)).files.map((file) => file.path);
        expect(await count("SELECT count(*) AS count FROM catalog_files WHERE added_txn = $1", [second.id])).toBe(manifestPaths.length);
    });

    it("refuses in the catalog itself a file already published with different bytes, and leaves the transaction open", async () => {
        const sample: PypiTestPackage = new PypiTestPackage();
        await transactionFixture.publishPython([transactionFixture.pythonFile(sample)]);
        const changed: Buffer = sample.wheel("Metadata-Version: 2.4\nName: packrat-sample\nVersion: 1.0.0\n\nchanged");
        const transaction: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, PypiModule.mount, [transactionFixture.pythonFile(sample, changed)]);
        // the module's own check is passed over, so that the catalog's is the one that refuses the file.
        vi.spyOn(transactionFixture.pypiRepository, "published").mockResolvedValue(null);
        await expect(transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).rejects.toThrow("file_already_exists");
        expect((await transactionFixture.load(transaction.id)).status).toBe("open");
        expect(await count("SELECT count(*) AS count FROM catalog_commits WHERE transaction_id = $1", [transaction.id])).toBe(0);
    });

    it("sweeps blobs nothing refers to once the grace period has passed", async () => {
        const cancelled: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        await transactionFixture.transactionClient.stage(cancelled.id, transactionFixture.actor, ArtifactsModule.mount, [transactionFixture.genericFile("notes.txt", "only in the cancelled transaction")]);
        const orphan: string = (await transactionFixture.load(cancelled.id)).files[0].sha256;
        await transactionFixture.transactionClient.cancel(cancelled.id, transactionFixture.actor);
        const open: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        await transactionFixture.stageMaven(open);
        const staged: string = (await transactionFixture.load(open.id)).files[0].sha256;

        expect(await transactionFixture.sweepBlobs()).toBe(0);
        expect(await transactionFixture.sweepBlobs(Date.now() + 3 * 86400000)).toBe(1);
        await expect(transactionFixture.blobStore.get(orphan)).rejects.toThrow();
        expect((await transactionFixture.blobStore.get(staged)).length).toBeGreaterThan(0);
    });
});
