// this exposes Python-only conveniences while reusing the same PackRat connection and transaction lifecycle.
import {Command} from "commander";
import type {PackRatClient} from "@/client/packrat-client";
import type {CliConfiguration} from "@/configuration/cli-configuration";
import type {CliOutput, OutputOptions} from "@/infrastructure/cli-output";
import {ArtifactFiles} from "@/artifacts/artifact-files";
import {PypiUploader} from "@/pypi/pypi-uploader";
import type {TransactionJsonType} from "@/client/protocol";

// =====================================================================================================================
type UploadOptions = OutputOptions & {python: string};
// =====================================================================================================================
type WithdrawalOptions = OutputOptions & {reason: string};

// =====================================================================================================================
export class PypiCommands {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // factory supplying the PackRat client after command options have been parsed.
    private readonly client: () => PackRatClient;
    // saved CLI configuration, used here for the API key.
    private readonly cliConfiguration: CliConfiguration;
    // destination for user-facing messages and JSON output.
    private readonly cliOutput: CliOutput;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(client: () => PackRatClient, cliConfiguration: CliConfiguration, cliOutput: CliOutput) {
        this.client = client;
        this.cliConfiguration = cliConfiguration;
        this.cliOutput = cliOutput;
    }

    // -----------------------------------------------------------------------------------------------------------------
    register(program: Command): void {
        const group: Command = program.command("pypi").description("Python upload and withdrawal helpers; use pip to install");
        group.command("upload").description("Run Twine for an existing transaction; does not commit or cancel")
            .argument("<id>", "Python transaction ID").argument("<files...>", "Wheels and source archives for one project/version")
            .option("--python <executable>", "Python environment with Twine installed", "python")
            .action(async (id: string, paths: string[], _options: UploadOptions, command: Command) => {
                const options: UploadOptions = command.optsWithGlobals<UploadOptions>();
                const pypiUploader: PypiUploader = new PypiUploader(this.client(), this.cliConfiguration.key()!, options.python, this.cliOutput);
                const report: TransactionJsonType = await pypiUploader.upload(id, new ArtifactFiles(paths));
                this.cliOutput.transaction(report, options);
            });
        group.command("withdraw").description("Discourage installation of a published Python version; files remain available")
            .argument("<project>").argument("<version>").requiredOption("--reason <text>", "Reason for withdrawing this version")
            .action(async (projectName: string, version: string, _options: WithdrawalOptions, command: Command) => {
                const options: WithdrawalOptions = command.optsWithGlobals<WithdrawalOptions>();
                const report: {status: "withdrawn"} = await this.client().withdraw(projectName, version, options.reason);
                this.cliOutput.print(report, options, `Withdrawn ${projectName} ${version}. Existing files were not deleted.`);
            });
    }
}

