// this creates real format publishers over temporary folders and the test database, without an HTTP server.
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as crypto from "node:crypto";
import {TransactionService} from "@/core/transactions/transaction-service";
import {TransactionStore} from "@/core/transactions/transaction-store";
import {BlobStore} from "@/core/storage/blobs/blob-store";
import {TestDatabase} from "@/tests/support/test-database";
import type {Transaction} from "@/core/transactions/transaction";
import type {IncomingFile} from "@/core/transactions/transaction-publisher";
import type {Actor} from "@/core/auth/actor";
import type {EntityManager} from "@mikro-orm/sql";
import {TransactionClient} from "@/tests/support/transactions/transaction-client";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";
import {MavenModule} from "@/modules/maven/maven-module";
import {ArtifactRepository} from "@/modules/artifacts/artifact-repository";
import {ArtifactTransactionPublisher} from "@/modules/artifacts/artifact-transaction-publisher";
import {CatalogReader} from "@/core/catalog/catalog-reader";
import {PypiRepository} from "@/modules/pypi/persistence/pypi-repository";
import {PypiTransactionPublisher} from "@/modules/pypi/pypi-transaction-publisher";
import {PypiModule} from "@/modules/pypi/pypi-module";
import type {PypiTestPackage} from "@/tests/support/pypi/pypi-test-package";
import {ArtifactsModule} from "@/modules/artifacts/artifacts-module";
import {Mount} from "@/core/namespace/mount";
import {NugetModule} from "@/modules/nuget/nuget-module";
import {NpmModule} from "@/modules/npm/npm-module";
import {RepositoryEntity} from "@/core/namespace/repository-entity";

// =====================================================================================================================
export class TransactionFixture {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    static async create(): Promise<TransactionFixture> {
        const testDatabase: TestDatabase = new TestDatabase();
        await testDatabase.reset();
        const result: TransactionFixture = new TransactionFixture(await fs.mkdtemp(path.join(os.tmpdir(), "packrat-transactions-")), testDatabase);
        await result.entityManager.transactional((entityManager: EntityManager) => result.openIn(entityManager));
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // temporary root folder holding this fixture's transactions and repositories.
    readonly root: string;
    // the test database holding transactions and the catalog.
    readonly testDatabase: TestDatabase;
    // the entity manager that the tests, as entry points, open transactions and forks on.
    readonly entityManager: EntityManager;
    // the blob store holding staged and published bytes.
    readonly blobStore: BlobStore;
    readonly actor: Actor = uploadKeyFixture.uploadKeyActor();
    readonly transactionStore: TransactionStore;
    // what is published, as modules read it.
    readonly catalogReader: CatalogReader;
    readonly mavenModule: MavenModule;
    // the published generic packages.
    readonly artifactRepository: ArtifactRepository;
    readonly pypiRepository: PypiRepository;
    // the upload lifecycle, driven as requests drive it: each call in a transaction of its own.
    readonly transactionClient: TransactionClient;
    // the Maven repository the tests publish to.
    readonly releasesMount: Mount = new Mount("maven", "releases");

    // -----------------------------------------------------------------------------------------------------------------
    constructor(root: string, testDatabase: TestDatabase) {
        this.root = root;
        this.testDatabase = testDatabase;
        this.entityManager = testDatabase.entityManager();
        this.blobStore = new BlobStore(path.join(root, "blobs"));
        this.transactionStore = new TransactionStore(this.blobStore);
        this.catalogReader = new CatalogReader(this.blobStore);
        this.mavenModule = new MavenModule(this.catalogReader);
        this.artifactRepository = new ArtifactRepository(this.catalogReader, ArtifactsModule.mount);
        this.pypiRepository = new PypiRepository(this.catalogReader, PypiModule.mount);
        this.transactionClient = new TransactionClient(this.entityManager, this.reopen());
    }

    // -----------------------------------------------------------------------------------------------------------------
    // make a fresh service over the same files to test recovery after a process restart.
    reopen(): TransactionService {
        return new TransactionService(this.transactionStore, [
            new ArtifactTransactionPublisher(this.artifactRepository),
            ...this.mavenModule.publishers,
            new PypiTransactionPublisher(this.pypiRepository),
        ]);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a fresh entity manager for one read of what is stored, as a request would read it.
    reader(): EntityManager {
        return this.entityManager.fork();
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a transaction with its staged files, as it is stored now.
    async load(id: string): Promise<Transaction> {
        const result: Transaction = await this.transactionStore.load(this.reader(), id);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // remove the blobs nothing refers to that are older than the grace period at the given time, as the server's
    // cleanup does; returns how many were removed.
    async sweepBlobs(now: number = Date.now()): Promise<number> {
        const result: number = await this.transactionStore.sweepBlobs(
            (sha256s: string[]) => this.entityManager.transactional(
                (entityManager: EntityManager) => this.transactionStore.unreferenced(entityManager, sha256s),
            ),
            now,
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // whether the generic package demo 1.0.0 is published.
    async isGenericPublished(): Promise<boolean> {
        const result: boolean = await this.artifactRepository.version(this.reader(), "demo", "1.0.0") !== null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // one file of the generic package demo 1.0.0, written under its package version's folder.
    genericFile(name: string, content: string | Buffer): IncomingFile {
        const result: IncomingFile = {
            path: `demo/1.0.0/${name}`,
            buffer: Buffer.isBuffer(content) ? content : Buffer.from(content),
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // open a transaction holding the build declaration of demo 1.0.0, which names and hashes payload.bin.
    async generic(): Promise<Transaction> {
        const transaction: Transaction = await this.transactionClient.begin(this.actor);
        const buildInfo: string = JSON.stringify({
            schema: "packrat.v1.buildinfo",
            builder: "test",
            repo: "https://github.com/example/demo",
            commit: "abcdef0",
            tools: {test: "1"},
            builtAt: new Date().toISOString(),
            outputs: [
                {
                    name: "payload.bin",
                    digest: `sha256:${crypto.createHash("sha256").update("data").digest("hex")}`,
                    size: 4,
                    mediaType: "application/octet-stream",
                },
            ],
        });
        const result: Transaction = await this.transactionClient.stage(transaction.id, this.actor, ArtifactsModule.mount, [this.genericFile("buildinfo.json", buildInfo)]);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a Python wheel as Twine sends it: the file under its own name, with the upload form.
    pythonFile(sample: PypiTestPackage, bytes: Buffer = sample.wheel()): IncomingFile {
        const result: IncomingFile = {
            path: sample.fileName,
            buffer: bytes,
            input: {
                ":action": "file_upload",
                protocol_version: "1",
                name: sample.name,
                version: sample.version,
                metadata_version: "2.4",
                filetype: "bdist_wheel",
                pyversion: "py3",
                sha256_digest: crypto.createHash("sha256").update(bytes).digest("hex"),
            },
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // publish Python files in one transaction of their own and return it, committed.
    async publishPython(files: IncomingFile[]): Promise<Transaction> {
        const transaction: Transaction = await this.transactionClient.begin(this.actor);
        await this.transactionClient.stage(transaction.id, this.actor, PypiModule.mount, files);
        const result: Transaction = await this.transactionClient.commit(transaction.id, this.actor);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Maven decides paths from its own coordinates.
    file(extension: string, content?: string): IncomingFile {
        const version: string = "1.0.0";
        const fileName: string = `demo-${version}.${extension}`;
        const pom: string = `<project><modelVersion>4.0.0</modelVersion><groupId>com.example</groupId><artifactId>demo</artifactId><version>${version}</version></project>`;
        const result: IncomingFile = {
            path: `com/example/demo/${version}/${fileName}`,
            buffer: Buffer.from(content ?? (extension === "pom" ? pom : "jar")),
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // stage a complete release into the releases repository while leaving commit to the test caller.
    async stageMaven(transaction: Transaction): Promise<void> {
        for (const extension of ["jar", "pom"]) {
            const file: IncomingFile = this.file(extension);
            await this.transactionClient.stage(transaction.id, this.actor, this.releasesMount, [file]);
            for (const algorithm of ["sha1", "md5"] as const) {
                const checksum: IncomingFile = {
                    path: `${file.path}.${algorithm}`,
                    buffer: Buffer.from(crypto.createHash(algorithm).update(file.buffer).digest("hex")),
                };
                await this.transactionClient.stage(transaction.id, this.actor, this.releasesMount, [checksum]);
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    async close(): Promise<void> {
        await this.testDatabase.close();
        await fs.rm(this.root, { recursive: true, force: true });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // open the Maven repositories and make the rows of every repository the fixture writes to, as the server does when
    // it opens.
    private async openIn(entityManager: EntityManager): Promise<void> {
        await this.mavenModule.open(entityManager);
        const mounts: Mount[] = [...this.mavenModule.mounts(), ArtifactsModule.mount, PypiModule.mount, NugetModule.mount, NpmModule.mount];
        await RepositoryEntity.createMissing(entityManager, mounts);
    }
}
