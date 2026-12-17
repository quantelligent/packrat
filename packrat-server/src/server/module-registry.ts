// this maps each module name to the factory that builds it from a config body, and provides the default set of all
// registered modules when no programmatic module subset is supplied.

import * as mavenModule from "@/modules/maven/maven-module";
import * as nugetModule from "@/modules/nuget/nuget-module";
import * as npmModule from "@/modules/npm/npm-module";
import * as pypiModule from "@/modules/pypi/pypi-module";
import * as artifactsModule from "@/modules/artifacts/artifacts-module";
import * as ociModule from "@/modules/oci/oci-module";
import type {PackRatModule, ModuleBootSettings} from "@/core/packrat-module";
import type {CatalogReader} from "@/core/catalog/catalog-reader";

// =====================================================================================================================
// one module factory: validates the raw config body, resolves defaults against the core data root, and builds it.
export type ModuleFactory = (config: unknown, context: ModuleBootSettings) => PackRatModule;

// =====================================================================================================================
// one module configuration entry: its registered name, where the entry came from, and its raw config body.
export type ModuleConfigEntry = {
    // registered module name.
    name: string;
    // origin label used in validation error messages.
    source: string;
    // raw config body validated by the module's own schema.
    config: unknown;
};

// =====================================================================================================================
// the static name-to-factory registry; every registered module is enabled by default.
export const MODULE_FACTORY_BY_NAME: Record<string, ModuleFactory> = {
    maven: mavenModule.createMavenModule,
    nuget: nugetModule.createNugetModule,
    npm: npmModule.createNpmModule,
    pypi: pypiModule.createPypiModule,
    artifacts: artifactsModule.createArtifactsModule,
    oci: ociModule.createOciModule,
};

// source label attached when all registered modules are enabled by default.
const DEFAULT_SOURCE: string = "<default>";

// source label attached to module bodies supplied programmatically.
const PROGRAMMATIC_SOURCE: string = "<programmatic>";

// =====================================================================================================================
// enable every registered module with its default empty configuration body.
export function defaultModuleConfigs(): ModuleConfigEntry[] {
    const names: string[] = Object.keys(MODULE_FACTORY_BY_NAME);
    const result: ModuleConfigEntry[] = names.map((name) => ({
        name,
        source: DEFAULT_SOURCE,
        config: {},
    }));
    return result;
}

// =====================================================================================================================
// turn a programmatic modules map into config entries; the source placeholder marks the programmatic origin.
export function moduleConfigsFromOptions(modules: Record<string, unknown>): ModuleConfigEntry[] {
    const result: ModuleConfigEntry[] = [];
    for (const name of Object.keys(modules)) {
        if (!Object.prototype.hasOwnProperty.call(MODULE_FACTORY_BY_NAME, name)) {
            throw new Error(`unknown_module: ${name} in ${PROGRAMMATIC_SOURCE}`);
        }
        result.push({
            name,
            source: PROGRAMMATIC_SOURCE,
            config: modules[name],
        });
    }
    return result;
}

// =====================================================================================================================
// build one module from its config entry through the registry.
export function buildModule(entry: ModuleConfigEntry, dataRoot: string, catalogReader: CatalogReader): PackRatModule {
    const factory: ModuleFactory | undefined = MODULE_FACTORY_BY_NAME[entry.name];
    if (factory === undefined) {
        throw new Error(`unknown_module: ${entry.name} in ${entry.source}`);
    }
    const context: ModuleBootSettings = {
        source: entry.source,
        dataRoot,
        catalogReader,
    };
    const result: PackRatModule = factory(entry.config, context);
    return result;
}
