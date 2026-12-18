#!/usr/bin/env node
// the program: one running copy of the app, the repository (PackRatServer) and its HTTP face (HttpServer), built
// together and shut down in order. Starting this file as a program (see the end of it) runs Main.main, which reads the
// settings, opens the database and listens, or runs the command named on the command line; importing it, as the tests
// do, only makes the class available, so tests can run several copies side by side, each with its own settings and
// storage.

import * as dotenv from "dotenv";
import {PackRatServer, PackRatServerDependencies} from "@/server/packrat-server";
import {ServerConfig} from "@/server/server-config";
import {ServerEnvironment} from "@/server-environment";
import {HttpServer} from "@/http/http-server";
import * as path from "node:path";
import {Database} from "@/database";
import {AuthTool} from "@quantgebra/barnowl-auth/local/AuthTool.js";
import type {FirstAdministratorOutcome} from "@quantgebra/barnowl-auth/local/LocalAuthentication.js";

// =====================================================================================================================
// one running copy of the app: the repository and the HTTP server in front of it.
export class Main {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // run the program: load .env, read the settings and open the database, then serve, or run the command named on the
    // command line. The database is Postgres when DATABASE_URL names one, and otherwise SQLite in packrat.db under the
    // data root. It belongs to the program, not to the server, so it closes after the server has drained its writes.
    static async main(): Promise<void> {
        dotenv.config();
        const serverConfig: ServerConfig = ServerEnvironment.serverConfig(process.env);
        const database: Database = await Database.open(serverConfig.core.databaseUrl, path.join(serverConfig.core.dataRoot, "packrat.db"));
        const command: string | undefined = process.argv[2];
        if (command === undefined) {
            await Main.serve(serverConfig, database);
        }
        else if (command === "auth") {
            await Main.runAuthTool(serverConfig, database, process.argv.slice(3));
        }
        else {
            await database.close();
            throw new Error(`unknown_command: ${command}; the only command is auth`);
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the address on this machine for the listener, used only in links printed to whoever runs the server.
    private static addressOf(host: string | null, port: number): string {
        let name: string = host ?? "127.0.0.1";
        const isEveryAddress: boolean = name === "0.0.0.0" || name === "::" || name === "[::]";
        const isIpv6: boolean = name.includes(":") && !name.startsWith("[");
        if (isEveryAddress) {
            name = "127.0.0.1";
        }
        else if (isIpv6) {
            name = `[${name}]`;
        }
        const result: string = `http://${name}:${port}`;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the accounts of the server from the command line, for when nobody can sign in: an invitation for a new account,
    // or a link that chooses a new password (reset-link <user name>). It works on the database that the server uses,
    // which may be running.
    private static async runAuthTool(serverConfig: ServerConfig, database: Database, args: string[]): Promise<void> {
        const packRatServer: PackRatServer = new PackRatServer(serverConfig, {database});
        const shutDown: () => Promise<void> = async () => {
            await packRatServer.close();
            await database.close();
        };
        // the tool opens the accounts only for a command that it runs, and closes them when it is done
        let isOpened: boolean = false;
        const authTool: AuthTool = new AuthTool(
            {
                info: (line: string) => console.log(line),
                error: (line: string) => console.error(line),
            },
            async () => {
                isOpened = true;
                await packRatServer.open();
                return {
                    entityManager: packRatServer.entityManager,
                    localAuthentication: packRatServer.localAuthentication,
                    address: Main.addressOf(serverConfig.core.host, serverConfig.core.port),
                    close: shutDown,
                };
            },
            "It uses the database that the server does: DATABASE_URL, or packrat.db under PACKRAT_DATA_ROOT.",
        );
        const exitCode: number = await authTool.run(args);
        if (!isOpened) {
            await shutDown();
        }
        process.exitCode = exitCode;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // tell whoever runs the server how the first administrator chooses their password, when the server has no accounts:
    // the link goes to the log, which is where the person who started the server looks.
    private static reportFirstAdministrator(outcome: FirstAdministratorOutcome, address: string): void {
        if (outcome.kind === "link") {
            console.log(`PackRat has no accounts yet. The first administrator is "${outcome.user.username}"; open this link `
                + `to choose its password. It works once, until ${outcome.link.expiresAt.toISOString()}:`);
            console.log(`    ${address}${outcome.link.path}`);
            console.log("Where the server is reached at another address, use that address with the same path.");
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // make sure there is a first administrator, then listen until SIGINT or SIGTERM.
    private static async serve(serverConfig: ServerConfig, database: Database): Promise<void> {
        const port: number = serverConfig.core.port;
        const main: Main = new Main(serverConfig, {database});
        await main.packRatServer.open();
        const address: string = Main.addressOf(serverConfig.core.host, port);
        Main.reportFirstAdministrator(await main.packRatServer.ensureFirstAdministrator(), address);
        const shutDown: () => Promise<void> = async () => {
            await main.close();
            await database.close();
            process.exit(0);
        };
        process.on("SIGINT", () => void shutDown());
        process.on("SIGTERM", () => void shutDown());
        main.httpServer.listen(port, () => {
            console.log(`PackRat artifact repo listening on ${port}`);
        });
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the repository: services, enabled modules, and the shared transaction lifecycle.
    readonly packRatServer: PackRatServer;
    // the HTTP face that answers requests by calling the repository.
    readonly httpServer: HttpServer;

    // -----------------------------------------------------------------------------------------------------------------
    // build the repository, then the HTTP server in front of it; nothing listens until http.listen is called.
    constructor(serverConfig: ServerConfig, dependencies: PackRatServerDependencies) {
        this.packRatServer = new PackRatServer(serverConfig, dependencies);
        this.httpServer = new HttpServer(this.packRatServer);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // stop taking requests first, then let the repository finish its pending work; the repository still closes when
    // the HTTP server fails to.
    async close(): Promise<void> {
        try {
            await this.httpServer.close();
        }
        finally {
            await this.packRatServer.close();
        }
    }
}

// run the program when this file is what was started, and not when another file imports it.
if (require.main === module) {
    Main.main()
        .catch((error: unknown) => {
            console.error("PackRat failed to start", error);
            process.exit(1);
        });
}
