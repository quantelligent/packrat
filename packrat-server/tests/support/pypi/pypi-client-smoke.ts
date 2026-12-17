// this runs real Python tools against a temporary PackRat server. It proves that ordinary build, Twine, and pip
// commands can publish and install the sample. The temporary key is passed privately and removed with test storage.

import * as z from "zod";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as childProcess from "node:child_process";
import {ChildProcessWithoutNullStreams} from "node:child_process";

// =====================================================================================================================
export class PypiClientSmoke {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // Python executable used to run build, Twine, and pip commands.
    private readonly python: string;
    // temporary working folder owned by this test.
    private readonly root: string;
    // base URL of the PackRat server under test.
    private readonly baseUrl: string;
    // generated API key passed privately and redacted from errors.
    private readonly apiKey: string;

    // -----------------------------------------------------------------------------------------------------------------
    // keep one test's Python executable, temporary working folder, server URL, and generated API key together.
    constructor(python: string, root: string, baseUrl: string, apiKey: string) {
        this.python = python;
        this.root = root;
        this.baseUrl = baseUrl;
        this.apiKey = apiKey;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // run one command with a time limit and redact the temporary key if a tool includes it in an error.
    private async run(args: string[], environment: NodeJS.ProcessEnv = {}): Promise<string> {
        const result: string = await new Promise<string>((resolve, reject) => {
            const child: ChildProcessWithoutNullStreams = childProcess.spawn(this.python, args, {cwd: this.root, env: {
                ...process.env, PIP_CONFIG_FILE: process.platform === "win32" ? "NUL" : "/dev/null",
                PIP_NO_INPUT: "1", PIP_DISABLE_PIP_VERSION_CHECK: "1", PIP_EXTRA_INDEX_URL: "",
                PYTHON_KEYRING_BACKEND: "keyring.backends.null.Keyring", ...environment,
            }});
            let output: string = "";
            const timer: NodeJS.Timeout = setTimeout(() => {child.kill("SIGKILL");}, 45000);
            child.stdout.on("data", (chunk: Buffer): void => {output += chunk.toString();});
            child.stderr.on("data", (chunk: Buffer): void => {output += chunk.toString();});
            child.on("error", (error: Error): void => {clearTimeout(timer); reject(error);});
            child.on("close", (code: number | null): void => {
                clearTimeout(timer);
                if (code === 0) resolve(output);
                else reject(new Error(`Python command failed (${code}): ${output.split(this.apiKey).join("[test key]")}`));
            });
            child.stdin.end();
        });
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build a copied fixture, upload both formats, download the wheel, and import the package installed by pip.
    async verify(): Promise<string> {
        const source: string = path.resolve(__dirname, "sample-package");
        const projectName: string = path.join(this.root, "sample-project");
        const built: string = path.join(this.root, "dist");
        await fs.cp(source, projectName, {recursive: true});
        await this.run(["-m", "build", "--no-isolation", "--outdir", built, projectName]);
        const names: string[] = await fs.readdir(built);
        if (!names.some((name) => name.endsWith(".whl")) || !names.some((name) => name.endsWith(".tar.gz"))) throw new Error("sample_build_incomplete");
        await this.run(["-m", "twine", "check", ...names.map((name) => path.join(built, name))]);
        const headers: {Authorization: string; "Content-Type": string} = {Authorization: `Basic ${Buffer.from(`__token__:${this.apiKey}`).toString("base64")}`, "Content-Type": "application/json"};
        const started: Response = await fetch(`${this.baseUrl}/transactions`, {method: "POST", headers});
        if (started.status !== 201) {throw new Error("transaction_start_failed");}
        const transaction: {id: string; uploadUrl: string} = z.object({id: z.uuid(), uploadUrl: z.string().url()}).parse(await started.json());
        await this.run(["-m", "twine", "upload", "--non-interactive", "--disable-progress-bar", "--repository-url", `${transaction.uploadUrl}/pypi/main/`, ...names.map((name) => path.join(built, name))], {
            TWINE_USERNAME: "__token__", TWINE_PASSWORD: this.apiKey,
        });
        const hidden: Response = await fetch(`${this.baseUrl}/pypi/main/simple/packrat-pypi-sample/`, {headers});
        if (hidden.status !== 404) {throw new Error("package_visible_before_commit");}
        const committed: Response = await fetch(`${this.baseUrl}/transactions/${transaction.id}/commit`, {method: "POST", headers});
        if (committed.status !== 200) {throw new Error(`transaction_commit_failed: ${await committed.text()}`);}
        // netrc supplies the same HTTP Basic password without placing the key in the command line or logs.
        const credentials: string = path.join(this.root, "client.netrc");
        const host: string = new URL(this.baseUrl).hostname;
        await fs.writeFile(credentials, `machine ${host}\nlogin __token__\npassword ${this.apiKey}\n`, {mode: 0o600});
        const environment: NodeJS.ProcessEnv = {NETRC: credentials};
        const index: string = `${this.baseUrl}/pypi/main/simple/`;
        const downloaded: string = path.join(this.root, "downloads");
        await this.run(["-m", "pip", "download", "--index-url", index, "--no-deps", "--only-binary=:all:", "--dest", downloaded, "packrat-pypi-sample==1.0.0"], environment);
        const wheel: string = names.find((name) => name.endsWith(".whl"))!;
        if (!(await fs.readFile(path.join(built, wheel))).equals(await fs.readFile(path.join(downloaded, wheel)))) throw new Error("download_bytes_changed");
        const installed: string = path.join(this.root, "installed");
        await this.run(["-m", "pip", "install", "--index-url", index, "--no-deps", "--no-compile", "--target", installed, "packrat-pypi-sample==1.0.0"], environment);
        const message: string = await this.run(["-c", "from packrat_pypi_sample import Greeting; print(Greeting().message())"], {PYTHONPATH: installed});
        return message.trim();
    }
}
