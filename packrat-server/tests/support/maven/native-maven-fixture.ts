// this runs real Maven and the sibling CLI with private test files and credentials. It never uses ~/.m2 or a saved key.
// each public method performs only its named step, so the test can check files before and after commit.
import * as childProcess from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as util from "node:util";
import * as z from "zod";

// =====================================================================================================================
// only these response fields are needed by the native-tool test.
export type NativeTransaction = {id: string; status: string; uploadUrl: string};

// =====================================================================================================================
export class NativeMavenFixture {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // child_process adds captured output to errors; check it before including it in the test failure.
    private static readonly failureSchema = z.object({message: z.string(), stdout: z.string().default(""), stderr: z.string().default("")});

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // temporary directory owned by this fixture's test run.
    readonly root: string;
    // base URL of the PackRat server under test.
    readonly baseUrl: string;
    // the upload key the CLI and Maven authenticate with.
    readonly uploadKey: string;
    readonly settings: string;
    readonly builderCache: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(root: string, baseUrl: string, uploadKey: string) {
        this.root = root;
        this.baseUrl = baseUrl;
        this.uploadKey = uploadKey;
        this.settings = path.join(root, "settings.xml");
        this.builderCache = path.join(root, "builder-cache");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // keep process output in a log and include its useful end in a failure, rather than silently losing Maven errors.
    private async run(command: string, args: string[], cwd: string): Promise<string> {
        let result: string;
        try {
            const output: {stdout: string; stderr: string} = await util.promisify(childProcess.execFile)(
                command,
                args,
                {
                    cwd, timeout: 240000, maxBuffer: 16 * 1024 * 1024,
                    env: {...process.env, PACKRAT_API_KEY: this.uploadKey, PACKRAT_CONFIG_DIR: this.root},
                },
            );
            await fs.appendFile(path.join(this.root, "native-tools.log"), output.stdout + output.stderr);
            result = output.stdout;
        }
        catch (error: unknown) {
            const failure: z.infer<typeof NativeMavenFixture.failureSchema> = NativeMavenFixture.failureSchema.parse(error);
            throw new Error(`Native command failed: ${command}\n${failure.message}\n${failure.stdout.slice(-10000)}\n${failure.stderr.slice(-2000)}`);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    async cli(args: string[]): Promise<string> {
        const cli: string = process.env.PACKRAT_CLI_PATH || path.resolve("..", "packrat-cli", "dist", "cli.js");
        return this.run(process.execPath, [cli, ...args, "--server", this.baseUrl], this.root);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Maven settings must contain the download ID as well as the deployment ID; this exercises the real CLI generator.
    async prepare(): Promise<void> {
        await this.cli(["maven", "settings-generate", "--out", this.settings, "--download-repository", "packrat-dev-releases"]);
        await fs.mkdir(this.builderCache);
        if (process.env.MAVEN_TEST_SEED_CACHE) {
            await fs.cp(process.env.MAVEN_TEST_SEED_CACHE, this.builderCache, {recursive: true});
            // a seed may speed up public plugin downloads, but cannot provide any private package under test.
            await fs.rm(path.join(this.builderCache, "io", "packrat", "acceptance"), {recursive: true, force: true});
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // create either B, A depending on B, or a consumer depending only on A. Java compilation checks transitive resolution.
    async project(artifact: "library-b" | "library-a" | "consumer", dependencyVersion: string = "4.0-build-1"): Promise<string> {
        const result: string = path.join(this.root, artifact);
        const sourceDirectory: string = path.join(result, "src/main/java/example");
        await fs.mkdir(sourceDirectory, {recursive: true});
        const dependency: string = artifact === "library-b" ? "" : artifact === "library-a" ? "library-b" : "library-a";
        const dependencies: string = dependency ? `<dependencies><dependency><groupId>io.packrat.acceptance</groupId>
            <artifactId>${dependency}</artifactId><version>\${dependency.version}</version></dependency></dependencies>` : "";
        const template: string = await fs.readFile(path.resolve("tests/support/maven/consumer-publication/pom.xml"), "utf8");
        await fs.writeFile(path.join(result, "pom.xml"), template.replace(/@ARTIFACT@/g, artifact)
            .replace(/@DEPENDENCY_VERSION@/g, dependencyVersion).replace(/@DEPENDENCIES@/g, dependencies).replace(/@BASE_URL@/g, this.baseUrl));
        const className: string = artifact === "library-b" ? "LibraryB" : artifact === "library-a" ? "LibraryA" : "Consumer";
        const body: string = artifact === "library-b" ? 'public static String message() { return "from B"; }'
            : artifact === "library-a" ? 'public static String message() { return "A + " + LibraryB.message(); }'
                : 'public static void main(String[] args) { System.out.print(LibraryA.message() + " / " + LibraryB.message()); }';
        await fs.writeFile(path.join(sourceDirectory, `${className}.java`), `package example; public class ${className} { ${body} }\n`);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    async start(receiptName: string): Promise<NativeTransaction> {
        const response: string = await this.cli(["transaction", "start", "--out", path.join(this.root, `${receiptName}.json`), "--json"]);
        const result: NativeTransaction = z.object({id: z.uuid(), status: z.string(), uploadUrl: z.url()}).parse(JSON.parse(response));
        await this.cli(["transaction", "update-metadata", result.id,
            "--github-repo", "https://github.com/example/packrat-native-test", "--github-commit", "deadbeef"]);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    async maven(projectName: string, cache: string, args: string[]): Promise<string> {
        return this.run(process.env.MAVEN_BIN || "mvn", ["--batch-mode", "--no-transfer-progress", "-s", this.settings,
            `-Dmaven.repo.local=${cache}`, "-Dpackrat.repoUrl=https://github.com/example/packrat-native-test", "-Dpackrat.commit=deadbeef", ...args], projectName);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // run the consumer's compiled Java code with only the downloaded package JARs on its class path.
    async runConsumer(projectName: string, cache: string, version: string): Promise<string> {
        const groupId: string = path.join(cache, "io/packrat/acceptance");
        const classpath: string = [path.join(projectName, "target/classes"), path.join(groupId, `library-a/${version}/library-a-${version}.jar`),
            path.join(groupId, "library-b/4.0-build-1/library-b-4.0-build-1.jar")].join(path.delimiter);
        const java: string = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, "bin/java") : "java";
        return this.run(java, ["-cp", classpath, "example.Consumer"], projectName);
    }
}
