// this publishes a generic package version through an ordinary transaction, as a client would, for tests that read
// published packages: its files, and a buildinfo.json that declares them and names the source they were built from.
import * as crypto from "node:crypto";
import {Actor} from "@/core/auth/actor";
import {ArtifactsModule} from "@/modules/artifacts/artifacts-module";
import type {IncomingFile} from "@/core/transactions/transaction-publisher";
import type {Transaction} from "@/core/transactions/transaction";
import type {PackRatServer} from "@/server/packrat-server";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
// where a test package says it was built from.
export type GenericPackageSource = {
    repo: string;
    commitSha: string;
};

// =====================================================================================================================
// one artifact file as buildinfo.json declares it.
type DeclaredOutput = {
    name: string;
    digest: string;
    size: number;
    mediaType: string;
};

// =====================================================================================================================
export class GenericPackage {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the package name.
    readonly name: string;
    // the package version.
    readonly version: string;
    // the artifact files' contents, by file name.
    readonly files: ReadonlyMap<string, string>;
    // where the build says it came from.
    readonly source: GenericPackageSource;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(name: string, version: string, files: ReadonlyMap<string, string>, source: GenericPackageSource) {
        this.name = name;
        this.version = version;
        this.files = files;
        this.source = source;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the build declaration naming and hashing every artifact file.
    buildInfo(): string {
        const outputs: DeclaredOutput[] = [...this.files].map(([name, content]) => ({
            name,
            digest: `sha256:${crypto.createHash("sha256").update(content).digest("hex")}`,
            size: Buffer.byteLength(content),
            mediaType: "text/plain",
        }));
        const result: string = JSON.stringify({
            schema: "packrat.v1.buildinfo",
            builder: "test",
            repo: this.source.repo,
            commit: this.source.commitSha,
            tools: {test: "1"},
            builtAt: new Date().toISOString(),
            outputs,
        });
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // write the declaration and every file in one transaction, and commit it.
    async publish(packRatServer: PackRatServer): Promise<void> {
        const actor: Actor = Actor.system("test");
        const prefix: string = `${this.name}/${this.version}`;
        const files: IncomingFile[] = [
            {
                path: `${prefix}/buildinfo.json`,
                buffer: Buffer.from(this.buildInfo()),
            },
            ...[...this.files].map(([name, content]) => ({
                path: `${prefix}/${name}`,
                buffer: Buffer.from(content),
            })),
        ];
        await packRatServer.entityManager.transactional(async (entityManager: EntityManager): Promise<void> => {
            const transaction: Transaction = packRatServer.transactionService.begin(entityManager, actor);
            await packRatServer.transactionService.stage(entityManager, transaction.id, actor, ArtifactsModule.mount, files);
            await packRatServer.transactionService.commit(entityManager, transaction.id, actor);
        });
    }
}
