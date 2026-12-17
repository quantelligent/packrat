// this builds the declaration required for generic uploads. Maven and Python already carry their own package metadata.
import * as fs from "node:fs";
import * as path from "node:path";
import {ArtifactFiles} from "@/artifacts/artifact-files";
import {BuildInfoSchema} from "@/client/protocol";
import type {BuildInfo} from "@/client/protocol";
import {CliError} from "@/infrastructure/cli-error";

// =====================================================================================================================
export type BuildOptions = {repo: string; commit: string; builder?: string; mediaType?: string; tool?: string[]};

// =====================================================================================================================
export class BuildInfoBuilder {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // selected local files hashed into the build declaration.
    private readonly files: ArtifactFiles;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(files: ArtifactFiles) {
        this.files = files;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // hash each selected file once and validate the complete document before writing it.
    async write(output: string, options: BuildOptions): Promise<BuildInfo> {
        this.files.checkGenericLimits();
        const destination: string = path.resolve(output);
        if (this.files.entries.some((file) => file.localPath === destination)) {
            throw new CliError("The build-info output must not replace one of the selected artifacts.");
        }
        const tools: Record<string, string> = {node: process.version.replace(/^v/, "")};
        for (const pair of options.tool ?? []) {
            const separator: number = pair.indexOf("=");
            if (separator <= 0 || separator === pair.length - 1) {
                throw new CliError("Use --tool name=version for each build tool.");
            }
            const name: string = pair.slice(0, separator).trim();
            const version: string = pair.slice(separator + 1).trim();
            if (!name || !version) {
                throw new CliError("Build tool names and versions must not be blank.");
            }
            tools[name] = version;
        }
        const outputs: BuildInfo["outputs"] = [];
        for (const file of this.files.entries) {
            outputs.push({
                name: file.name,
                digest: await ArtifactFiles.digest(file),
                size: file.size,
                mediaType: options.mediaType ?? "application/octet-stream",
            });
        }
        const result: BuildInfo = BuildInfoSchema.parse({
            schema: "packrat.v1.buildinfo",
            builder: options.builder ?? "packrat-cli",
            repo: options.repo,
            commit: options.commit,
            tools,
            outputs,
            builtAt: new Date().toISOString(),
        });
        fs.mkdirSync(path.dirname(destination), {recursive: true});
        fs.writeFileSync(destination, `${JSON.stringify(result, null, 2)}\n`, "utf8");
        return result;
    }
}
