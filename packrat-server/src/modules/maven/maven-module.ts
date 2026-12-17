// this connects the Maven module: the repositories it serves, kept in the database, their releases read from the
// catalog, and the transaction publisher that checks deploys; its routes live in http/modules/maven/maven-http-module.ts.
import * as z from "zod";
import {MavenRepositoryRegistry} from "@/modules/maven/maven-repository-registry";
import {MavenReleaseRepository} from "@/modules/maven/persistence/maven-release-repository";
import {MavenTransactionPublisher} from "@/modules/maven/maven-transaction-publisher";
import type {CatalogReader} from "@/core/catalog/catalog-reader";
import type {TransactionPublisher} from "@/core/transactions/transaction-publisher";
import type {PackRatModule, ModuleBootSettings} from "@/core/packrat-module";
import {Mount} from "@/core/namespace/mount";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
// the Maven module's config-file body; the module has no settings, so it must be an empty object.
const mavenModuleOptionsSchema: z.ZodType<Record<string, never>> = z.strictObject({});

// =====================================================================================================================
// validate the raw config body and build the Maven module, naming the config source in errors.
export function createMavenModule(config: unknown, context: ModuleBootSettings): MavenModule {
    const parsed: z.ZodSafeParseResult<Record<string, never>> = mavenModuleOptionsSchema.safeParse(config);
    if (!parsed.success) {
        throw new Error(`invalid_module_config: ${context.source}`);
    }
    const result: MavenModule = new MavenModule(context.catalogReader);
    return result;
}

// =====================================================================================================================
export class MavenModule implements PackRatModule {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // module name matching its registry key and config file base name.
    readonly name: string = "maven";
    // what is published, which every repository's releases are read from.
    private readonly catalogReader: CatalogReader;
    // the served repositories; empty until the module is opened.
    readonly mavenRepositoryRegistry: MavenRepositoryRegistry;
    // the transaction publisher connecting Maven deploys to the shared transaction lifecycle.
    readonly publishers: TransactionPublisher[];

    // -----------------------------------------------------------------------------------------------------------------
    // build the module over the catalog, with its repositories saved in the database.
    constructor(catalogReader: CatalogReader) {
        this.catalogReader = catalogReader;
        this.mavenRepositoryRegistry = new MavenRepositoryRegistry();
        this.publishers = [new MavenTransactionPublisher(catalogReader, this.mavenRepositoryRegistry)];
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read the served repositories, so that they can be routed to.
    async open(entityManager: EntityManager): Promise<void> {
        await this.mavenRepositoryRegistry.open(entityManager);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the published releases of a served repository, or null when no repository has that name.
    releases(repositoryName: string): MavenReleaseRepository | null {
        let result: MavenReleaseRepository | null = null;
        if (this.mavenRepositoryRegistry.hasRepository(repositoryName)) {
            result = new MavenReleaseRepository(this.catalogReader, new Mount("maven", repositoryName));
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // one mount per served repository, including repositories created while running.
    mounts(): Mount[] {
        const result: Mount[] = this.mavenRepositoryRegistry.names().map((name) => new Mount("maven", name));
        return result;
    }
}
