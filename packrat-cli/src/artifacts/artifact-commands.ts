// this connects generic package commands to the shared client and local build-info builder.
import {Command} from "commander";
import * as z from "zod";
import * as path from "node:path";
import type {PackRatClient} from "@/client/packrat-client";
import {ArtifactsSchema, PackagesSchema, VersionsSchema} from "@/client/protocol";
import type {BuildInfo} from "@/client/protocol";
import type {CliOutput, OutputOptions} from "@/infrastructure/cli-output";
import {BuildInfoBuilder} from "@/artifacts/build-info-builder";
import type {BuildOptions} from "@/artifacts/build-info-builder";
import {ArtifactFiles} from "@/artifacts/artifact-files";

// =====================================================================================================================
type BuildCommandOptions = BuildOptions & OutputOptions & {out: string};
// =====================================================================================================================
type DownloadOptions = OutputOptions & {out: string; file?: string};

// =====================================================================================================================
export class ArtifactCommands {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // lazy client factory shared by all generic package commands.
    private readonly client: () => PackRatClient;
    // prints command reports to the terminal.
    private readonly cliOutput: CliOutput;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(client: () => PackRatClient, cliOutput: CliOutput) {
        this.client = client;
        this.cliOutput = cliOutput;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // generic catalog commands deliberately do not pretend to list Maven or Python packages.
    register(program: Command): void {
        program.command("packages").description("List published generic packages")
            .action(async (_options: OutputOptions, command: Command) => {
                const options: OutputOptions = command.optsWithGlobals<OutputOptions>();
                const report: z.infer<typeof PackagesSchema> = await this.client().packages();
                this.cliOutput.print(report, options, report.packageNames.join("\n") || "No generic packages found.");
            });
        program.command("versions").description("List versions of a generic package").argument("<package>")
            .action(async (name: string, _options: OutputOptions, command: Command) => {
                const options: OutputOptions = command.optsWithGlobals<OutputOptions>();
                const report: z.infer<typeof VersionsSchema> = await this.client().versions(name);
                this.cliOutput.print(report, options, report.versions.join("\n") || "No versions found.");
            });
        program.command("artifacts").description("List files in a generic package version").argument("<package>").argument("<version>")
            .action(async (name: string, version: string, _options: OutputOptions, command: Command) => {
                const options: OutputOptions = command.optsWithGlobals<OutputOptions>();
                const report: z.infer<typeof ArtifactsSchema> = await this.client().artifacts(name, version);
                this.cliOutput.print(report, options, report.artifactFileNames.join("\n") || "No artifacts found.");
            });
        program.command("download").description("Download a generic version ZIP, or one file; existing output files are preserved")
            .argument("<package>").argument("<version>").requiredOption("--out <file>", "Local destination")
            .option("--file <name>", "Download one artifact instead of the version ZIP")
            .action(async (name: string, version: string, _options: DownloadOptions, command: Command) => {
                const options: DownloadOptions = command.optsWithGlobals<DownloadOptions>();
                await this.client().download(name, version, options.out, options.file);
                this.cliOutput.print({outputPath: path.resolve(options.out)}, options, `Downloaded: ${path.resolve(options.out)}`);
            });
        program.command("buildinfo").description("Generic package build declarations").command("generate")
            .description("Hash files once and write their build declaration").argument("<files...>", "Files or flat directories")
            .requiredOption("--repo <url>", "Source repository").requiredOption("--commit <sha>", "Source commit")
            .option("--builder <name>", "Build system", "packrat-cli")
            .option("--media-type <type>", "Media type for all selected files", "application/octet-stream")
            .option("--tool <name=version>", "Build tool (repeatable)", (value: string, previous: string[] = []) => [...previous, value])
            .option("-o, --out <file>", "Build-info output", "buildinfo.json")
            .action(async (paths: string[], _options: BuildCommandOptions, command: Command) => {
                const options: BuildCommandOptions = command.optsWithGlobals<BuildCommandOptions>();
                const buildInfoBuilder: BuildInfoBuilder = new BuildInfoBuilder(new ArtifactFiles(paths));
                const report: BuildInfo = await buildInfoBuilder.write(options.out, options);
                this.cliOutput.print(report, options, `Wrote buildinfo: ${path.resolve(options.out)}\nOutputs: ${report.outputs.length}`);
            });
    }
}
