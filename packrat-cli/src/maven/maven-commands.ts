// this exposes the reusable settings template. Maven itself builds and deploys packages to the transaction URL.
import * as path from "node:path";
import {Command} from "commander";
import {MavenSettings} from "@/maven/maven-settings";
import type {CliOutput, OutputOptions} from "@/infrastructure/cli-output";

// =====================================================================================================================
type SettingsOptions = OutputOptions & {out: string; overwrite?: boolean; downloadRepository?: string[]};

// =====================================================================================================================
export class MavenCommands {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // destination for user-facing messages and JSON output.
    private readonly cliOutput: CliOutput;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(cliOutput: CliOutput) {
        this.cliOutput = cliOutput;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // settings work without a running server, saved configuration, or API key.
    register(program: Command): void {
        program.command("maven").description("Reusable Maven settings").command("settings-generate")
            .description("Create local settings referencing PACKRAT_API_KEY")
            .option("--out <file>", "Output file", "packrat-settings.xml")
            .option("--download-repository <ids...>", "Also provide credentials for these repository IDs from pom.xml")
            .option("--overwrite", "Replace an existing output file")
            .action((_options: SettingsOptions, command: Command) => {
                const options: SettingsOptions = command.optsWithGlobals<SettingsOptions>();
                const destination: string = path.resolve(options.out);
                const mavenSettings: MavenSettings = new MavenSettings(destination, options.downloadRepository);
                mavenSettings.write(options.overwrite);
                this.cliOutput.print({
                    outputPath: destination,
                    serverId: "packrat",
                    serverIds: mavenSettings.serverIds,
                }, options,
                    `Maven settings saved: ${destination}\nServer IDs: ${mavenSettings.serverIds.join(", ")}\nUse server ID packrat and the transaction uploadUrl when deploying.`);
            });
    }
}
