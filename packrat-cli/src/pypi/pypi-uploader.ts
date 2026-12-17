// this runs Twine for an existing Python transaction. Twine owns Python's upload protocol; PackRat still owns commit.
import * as childProcess from "node:child_process";
import {ChildProcessByStdio} from "node:child_process";
import {Readable} from "node:stream";
import {PackRatClient} from "@/client/packrat-client";
import type {TransactionJsonType} from "@/client/protocol";
import type {ArtifactFiles} from "@/artifacts/artifact-files";
import {CliError} from "@/infrastructure/cli-error";
import type {CliOutput} from "@/infrastructure/cli-output";

// =====================================================================================================================
export class PypiUploader {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // PackRat client for the transaction's status and upload URL.
    private readonly packRatClient: PackRatClient;
    // API key passed to Twine through the child environment.
    private readonly apiKey: string;
    // Python executable that has Twine installed.
    private readonly python: string;
    // destination for user-facing warnings and output.
    private readonly cliOutput: CliOutput;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(packRatClient: PackRatClient, apiKey: string, python: string, cliOutput: CliOutput) {
        this.packRatClient = packRatClient;
        this.apiKey = apiKey;
        this.python = python;
        this.cliOutput = cliOutput;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // pass credentials through the child environment, never through command arguments or shell interpolation.
    private async twine(url: string, files: ArtifactFiles): Promise<void> {
        await new Promise<void>((resolve, reject) => {
            const child: ChildProcessByStdio<null, Readable, Readable> = childProcess.spawn(this.python, ["-m", "twine", "upload", "--non-interactive", "--repository-url", url, ...files.entries.map((file) => file.localPath)], {
                stdio: ["ignore", "pipe", "pipe"],
                shell: false,
                env: {
                    ...process.env,
                    TWINE_USERNAME: "__token__",
                    TWINE_PASSWORD: this.apiKey,
                    TWINE_NON_INTERACTIVE: "1",
                },
            });
            let text: string = "";
            // keep bounded diagnostics and redact after combining chunks, so split secrets cannot leak.
            const collect: (chunk: string) => void = (chunk) => {
                text = `${text}${chunk}`.slice(-1024 * 1024);
            };
            child.stdout.setEncoding("utf8").on("data", collect);
            child.stderr.setEncoding("utf8").on("data", collect);
            const interrupt: () => void = () => {
                child.kill("SIGINT");
            };
            process.once("SIGINT", interrupt);
            child.once("error", () => {
                process.off("SIGINT", interrupt);
                reject(new CliError("Cannot start Python. Use --python <executable> and install Twine in that environment.", 4));
            });
            child.once("close", (code: number | null) => {
                process.off("SIGINT", interrupt);
                const diagnostic: string = text.split(this.apiKey).join("[redacted]").trim();
                if (code === 0) {
                    if (diagnostic) {
                        this.cliOutput.warn(diagnostic);
                    }
                    resolve();
                }
                else {
                    reject(new CliError(`Twine upload did not finish. The transaction was not committed or cancelled. Inspect it before retrying.\n${diagnostic}`, 4));
                }
            });
        });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // do not start, commit, or cancel anything implicitly, even when the native upload fails.
    async upload(id: string, files: ArtifactFiles): Promise<TransactionJsonType> {
        const transaction: TransactionJsonType = await this.packRatClient.status(id);
        if (transaction.status !== "open") {
            throw new CliError(`Transaction ${id} is ${transaction.status}; inspect it before uploading.`);
        }
        await this.twine(this.packRatClient.uploadAddress(transaction, PackRatClient.pypiMount), files);
        return this.packRatClient.status(id);
    }
}
