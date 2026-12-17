// this is one local selection of files. Build declarations and uploads share its path and duplicate-name checks.
import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import {Hash} from "node:crypto";
import {CliError} from "@/infrastructure/cli-error";

// =====================================================================================================================
export type LocalArtifact = {name: string; localPath: string; size: number};

// =====================================================================================================================
export class ArtifactFiles {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // stream hashes so a large file does not have to fit in memory.
    static async digest(file: LocalArtifact): Promise<string> {
        const hash: Hash = crypto.createHash("sha256");
        for await (const chunk of fs.createReadStream(file.localPath)) {
            hash.update(chunk);
        }
        return `sha256:${hash.digest("hex")}`;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    readonly entries: readonly LocalArtifact[];

    // -----------------------------------------------------------------------------------------------------------------
    // directories contribute their immediate files, matching the original CLI. Nested folders are not flattened.
    constructor(inputs: string[]) {
        const files: LocalArtifact[] = [];
        const names: Set<string> = new Set();
        for (const input of inputs) {
            const full: string = path.resolve(input);
            const paths: string[] = fs.statSync(full).isDirectory()
                ? fs.readdirSync(full, {withFileTypes: true}).filter((entry) => entry.isFile()).map((entry) => path.join(full, entry.name))
                : [full];
            for (const localPath of paths) {
                const stat: fs.Stats = fs.statSync(localPath);
                const name: string = path.basename(localPath);
                if (!stat.isFile()) {
                    throw new CliError(`Not a regular file: ${localPath}`);
                }
                if (names.has(name.toLowerCase())) {
                    throw new CliError(`Duplicate filename: ${name}. PackRat stores filenames without their local folders.`);
                }
                names.add(name.toLowerCase());
                files.push({name, localPath, size: stat.size});
            }
        }
        if (!files.length) {
            throw new CliError("No files found. Supply files or a directory containing files.");
        }
        this.entries = files;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // these limits belong to the generic multipart endpoint, not to Maven or Twine.
    checkGenericLimits(): void {
        if (this.entries.length > 20) {
            throw new CliError("A generic upload supports at most 20 files.");
        }
        for (const file of this.entries) {
            if (file.size > 128 * 1024 * 1024) {
                throw new CliError(`${file.name} exceeds the 128 MiB generic upload limit.`);
            }
            if (file.name.toLowerCase() === "buildinfo.json" || file.name.includes("..") || file.name.includes("\\") || /[\r\n\0]/.test(file.name)) {
                throw new CliError(`Unsupported or reserved artifact filename: ${file.name}`);
            }
        }
    }
}
