// this maps each module name to the factory that builds its HTTP adapter, alongside server/module-registry.ts, which
// builds the modules themselves. Adding a module means adding a line here too.

import * as mavenHttp from "@/http/modules/maven/maven-http-module";
import * as nugetHttp from "@/http/modules/nuget/nuget-http-module";
import * as npmHttp from "@/http/modules/npm/npm-http-module";
import * as pypiHttp from "@/http/modules/pypi/pypi-http-module";
import * as artifactsHttp from "@/http/modules/artifacts/artifacts-http-module";
import * as ociHttp from "@/http/modules/oci/oci-http-module";
import type {PackRatModule} from "@/core/packrat-module";
import type {HttpModule} from "@/http/http-module";

// =====================================================================================================================
// one adapter factory: checks that it was handed its own module and builds the module's HTTP face over it.
export type HttpModuleFactory = (module: PackRatModule) => HttpModule;

// =====================================================================================================================
// the static name-to-adapter registry, keyed like the module registry.
export const HTTP_MODULE_FACTORY_BY_NAME: Record<string, HttpModuleFactory> = {
    maven: mavenHttp.createMavenHttpModule,
    nuget: nugetHttp.createNugetHttpModule,
    npm: npmHttp.createNpmHttpModule,
    pypi: pypiHttp.createPypiHttpModule,
    artifacts: artifactsHttp.createArtifactsHttpModule,
    oci: ociHttp.createOciHttpModule,
};

// =====================================================================================================================
// build the HTTP adapter for one built module; a module without an adapter is a wiring mistake and fails boot.
export function buildHttpModule(module: PackRatModule): HttpModule {
    const factory: HttpModuleFactory | undefined = HTTP_MODULE_FACTORY_BY_NAME[module.name];
    if (factory === undefined) {
        throw new Error(`unknown_http_module: ${module.name}`);
    }
    return factory(module);
}
