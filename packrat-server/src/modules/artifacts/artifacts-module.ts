// this connects the generic-artifact module: it reads its one repository from the catalog and checks uploads through
// its transaction publisher; its routes live in http/modules/artifacts/artifacts-http-module.ts.

import * as z from "zod";
import {ArtifactRepository} from "@/modules/artifacts/artifact-repository";
import {ArtifactCatalog} from "@/modules/artifacts/artifact-catalog";
import {ArtifactTransactionPublisher} from "@/modules/artifacts/artifact-transaction-publisher";
import {Mount} from "@/core/namespace/mount";
import type {CatalogReader} from "@/core/catalog/catalog-reader";
import type {PackRatModule, ModuleBootSettings} from "@/core/packrat-module";
import type {TransactionPublisher} from "@/core/transactions/transaction-publisher";

// =====================================================================================================================
// the artifacts module's config-file body; the module has no settings yet, so it must be an empty object.
const artifactsModuleOptionsSchema: z.ZodType<Record<string, never>> = z.strictObject({});

// =====================================================================================================================
// validate the raw config body and build the artifacts module, naming the config source in errors.
export function createArtifactsModule(config: unknown, context: ModuleBootSettings): ArtifactsModule {
    const parsed: z.ZodSafeParseResult<Record<string, never>> = artifactsModuleOptionsSchema.safeParse(config);
    if (!parsed.success) {
        throw new Error(`invalid_module_config: ${context.source}`);
    }
    const result: ArtifactsModule = new ArtifactsModule(context.catalogReader);
    return result;
}

// =====================================================================================================================
export class ArtifactsModule implements PackRatModule {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the module's one repository; its packages and uploads are served beneath this path.
    static readonly mount: Mount = new Mount("artifacts", "main");

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // module name matching its registry key and config file base name.
    readonly name: string = "artifacts";
    // the published generic packages.
    readonly artifactRepository: ArtifactRepository;
    // service that prepares artifact package and version listings.
    readonly artifactCatalog: ArtifactCatalog;
    // the transaction publisher connecting generic uploads to the shared transaction lifecycle.
    readonly publishers: TransactionPublisher[];

    // -----------------------------------------------------------------------------------------------------------------
    // build the module over what the catalog records in its repository.
    constructor(catalogReader: CatalogReader) {
        this.artifactRepository = new ArtifactRepository(catalogReader, ArtifactsModule.mount);
        this.artifactCatalog = new ArtifactCatalog(this.artifactRepository);
        this.publishers = [new ArtifactTransactionPublisher(this.artifactRepository)];
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the module's one repository.
    mounts(): Mount[] {
        return [ArtifactsModule.mount];
    }
}
