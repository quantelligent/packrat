// this connects the Python module: it reads its one repository from the catalog, keeps the metadata of its files and
// its withdrawals in the database, and checks uploads through its transaction publisher; its pages and native upload
// routes live in http/modules/pypi/pypi-http-module.ts.

import * as z from "zod";
import {PypiRepository} from "@/modules/pypi/persistence/pypi-repository";
import {PypiTransactionPublisher} from "@/modules/pypi/pypi-transaction-publisher";
import type {CatalogReader} from "@/core/catalog/catalog-reader";
import type {PackRatModule, ModuleBootSettings} from "@/core/packrat-module";
import type {TransactionPublisher} from "@/core/transactions/transaction-publisher";
import {Mount} from "@/core/namespace/mount";

// =====================================================================================================================
// the Python module's config-file body; the module has no settings yet, so it must be an empty object.
const pypiModuleOptionsSchema: z.ZodType<Record<string, never>> = z.strictObject({});

// =====================================================================================================================
// validate the raw config body and build the Python module, naming the config source in errors.
export function createPypiModule(config: unknown, context: ModuleBootSettings): PypiModule {
    const parsed: z.ZodSafeParseResult<Record<string, never>> = pypiModuleOptionsSchema.safeParse(config);
    if (!parsed.success) {
        throw new Error(`invalid_module_config: ${context.source}`);
    }
    const result: PypiModule = new PypiModule(context.catalogReader);
    return result;
}

// =====================================================================================================================
export class PypiModule implements PackRatModule {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the module's one repository; its index, files and uploads are served beneath this path.
    static readonly mount: Mount = new Mount("pypi", "main");

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // module name matching its registry key and config file base name.
    readonly name: string = "pypi";
    // the published Python packages.
    readonly pypiRepository: PypiRepository;
    // the transaction publisher connecting Python uploads to the shared transaction lifecycle.
    readonly publishers: TransactionPublisher[];

    // -----------------------------------------------------------------------------------------------------------------
    // build the module over what the catalog records in its repository.
    constructor(catalogReader: CatalogReader) {
        this.pypiRepository = new PypiRepository(catalogReader, PypiModule.mount);
        this.publishers = [new PypiTransactionPublisher(this.pypiRepository)];
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the module's one repository.
    mounts(): Mount[] {
        return [PypiModule.mount];
    }
}
