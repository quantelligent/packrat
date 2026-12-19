// this reads the server's settings from environment variables. Only the program reads the environment: it names the
// variables, chooses their defaults, and hands the server a ServerConfig of resolved values.

import * as path from "node:path";
import {ServerConfig} from "@/server/server-config";

// =====================================================================================================================
// the server's settings as the environment gives them.
export class ServerEnvironment {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // read the environment variables and create one checked configuration for the server.
    static serverConfig(environment: NodeJS.ProcessEnv): ServerConfig {
        const packageRoot: string = path.resolve(__dirname, "..");
        const dataRoot: string = environment.PACKRAT_DATA_ROOT || packageRoot;
        const result: ServerConfig = new ServerConfig({
            core: {
                port: ServerEnvironment.parsePort(environment.PORT),
                host: environment.HOST?.trim() || undefined,
                databaseUrl: environment.DATABASE_URL?.trim() || null,
                dataRoot,
                publicPath: path.join(packageRoot, "ui", "public"),
                isStaticCacheEnabled: ServerEnvironment.isFlagOn(environment.STATIC_CACHE),
                isInsecureHttpAllowed: ServerEnvironment.isFlagOn(environment.PACKRAT_ALLOW_INSECURE_HTTP),
                cleanupIntervalMs: environment.NODE_ENV === "test" ? 0 : 60 * 60 * 1000,
            },
        });
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // parse a TCP port string when set; an unset or blank value stays undefined so ServerConfig applies its default.
    private static parsePort(raw: string | undefined): number | undefined {
        let result: number | undefined;
        if (raw !== undefined && raw.trim().length > 0) {
            result = Number(raw.trim());
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // whether an environment flag is on; an unset or blank value stays undefined so the default applies.
    private static isFlagOn(raw: string | undefined): boolean | undefined {
        let result: boolean | undefined;
        if (raw !== undefined && raw.trim().length > 0) {
            result = ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
        }
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
}
