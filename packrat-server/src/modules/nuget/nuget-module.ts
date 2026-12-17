// this connects the NuGet module: it reads its one repository from the catalog, keeps the Nuspec of each archive in the
// database, and checks pushes through its transaction publisher; its routes live in
// http/modules/nuget/nuget-http-module.ts.

import * as z from "zod";
import {NugetRepository} from "@/modules/nuget/persistence/nuget-repository";
import {NugetCatalog} from "@/modules/nuget/nuget-catalog";
import {NugetTransactionPublisher} from "@/modules/nuget/nuget-transaction-publisher";
import {Mount} from "@/core/namespace/mount";
import type {CatalogReader} from "@/core/catalog/catalog-reader";
import type {PackRatModule, ModuleBootSettings} from "@/core/packrat-module";
import type {TransactionPublisher} from "@/core/transactions/transaction-publisher";

// =====================================================================================================================
// the NuGet module's config-file body; the module has no settings yet, so it must be an empty object.
const nugetModuleOptionsSchema: z.ZodType<Record<string, never>> = z.strictObject({});

// =====================================================================================================================
// validate the raw config body and build the NuGet module, naming the config source in errors.
export function createNugetModule(config: unknown, context: ModuleBootSettings): NugetModule {
    const parsed: z.ZodSafeParseResult<Record<string, never>> = nugetModuleOptionsSchema.safeParse(config);
    if (!parsed.success) {
        throw new Error(`invalid_module_config: ${context.source}`);
    }
    const result: NugetModule = new NugetModule(context.catalogReader);
    return result;
}

// =====================================================================================================================
export class NugetModule implements PackRatModule {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the module's one repository; its feed, package files and pushes are served beneath this path.
    static readonly mount: Mount = new Mount("nuget", "main");

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // module name matching its registry key and config file base name.
    readonly name: string = "nuget";
    // the published NuGet packages.
    readonly nugetRepository: NugetRepository;
    // service that searches and groups the published package versions.
    readonly nugetCatalog: NugetCatalog;
    // the transaction publisher connecting NuGet pushes to the shared transaction lifecycle.
    readonly publishers: TransactionPublisher[];

    // -----------------------------------------------------------------------------------------------------------------
    // build the module over what the catalog records in its repository.
    constructor(catalogReader: CatalogReader) {
        this.nugetRepository = new NugetRepository(catalogReader, NugetModule.mount);
        this.nugetCatalog = new NugetCatalog(this.nugetRepository);
        this.publishers = [new NugetTransactionPublisher(this.nugetRepository)];
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the module's one repository.
    mounts(): Mount[] {
        return [NugetModule.mount];
    }
}
