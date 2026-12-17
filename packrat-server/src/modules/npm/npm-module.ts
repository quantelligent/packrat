// this connects the npm module: it reads its one registry from the catalog, keeps the manifest of each tarball in the
// database, and checks publishes through its transaction publisher; its routes live in
// http/modules/npm/npm-http-module.ts.

import * as z from "zod";
import {NpmRepository} from "@/modules/npm/persistence/npm-repository";
import {NpmTransactionPublisher} from "@/modules/npm/npm-transaction-publisher";
import {Mount} from "@/core/namespace/mount";
import type {CatalogReader} from "@/core/catalog/catalog-reader";
import type {PackRatModule, ModuleBootSettings} from "@/core/packrat-module";
import type {TransactionPublisher} from "@/core/transactions/transaction-publisher";

// =====================================================================================================================
// the npm module's config-file body; the module has no settings yet, so it must be an empty object.
const npmModuleOptionsSchema: z.ZodType<Record<string, never>> = z.strictObject({});

// =====================================================================================================================
// validate the raw config body and build the npm module, naming the config source in errors.
export function createNpmModule(config: unknown, context: ModuleBootSettings): NpmModule {
    const parsed: z.ZodSafeParseResult<Record<string, never>> = npmModuleOptionsSchema.safeParse(config);
    if (!parsed.success) {
        throw new Error(`invalid_module_config: ${context.source}`);
    }
    const result: NpmModule = new NpmModule(context.catalogReader);
    return result;
}

// =====================================================================================================================
export class NpmModule implements PackRatModule {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the module's one registry; package documents, tarballs and publishes are served beneath this path.
    static readonly mount: Mount = new Mount("npm", "main");

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // module name matching its registry key and config file base name.
    readonly name: string = "npm";
    // the published npm packages.
    readonly npmRepository: NpmRepository;
    // the transaction publisher connecting npm publishes to the shared transaction lifecycle.
    readonly publishers: TransactionPublisher[];

    // -----------------------------------------------------------------------------------------------------------------
    // build the module over what the catalog records in its registry.
    constructor(catalogReader: CatalogReader) {
        this.npmRepository = new NpmRepository(catalogReader, NpmModule.mount);
        this.publishers = [new NpmTransactionPublisher(this.npmRepository)];
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the module's one registry.
    mounts(): Mount[] {
        return [NpmModule.mount];
    }
}
