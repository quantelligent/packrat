// this loads the actual sibling PackRat server into an isolated test directory, with its own SQLite database and a real
// upload key generated in it. Authentication, routes, validation, storage, and publishers are all real.
const {createRequire} = require("node:module");
const path = require("node:path");
const fixtures = require("./cli-fixture.cjs");

// =====================================================================================================================
class PackRatServerFixture extends fixtures.CliFixture {

    // load the server's own TypeScript with its path aliases without importing any of it into the shipped CLI.
    // -----------------------------------------------------------------------------------------------------------------
    async start(serverProject) {
        const serverRequire = createRequire(path.join(serverProject, "package.json"));
        serverRequire("ts-node").register({transpileOnly: true, project: path.join(serverProject, "tsconfig.json")});
        serverRequire("tsconfig-paths").register({
            baseUrl: serverProject,
            paths: {
                "@/*": ["src/*"],
                "@/tests/*": ["tests/*"],
                "@/public/*": ["ui/public/*"],
            },
        });
        const mainModule = serverRequire(path.join(serverProject, "src", "main.ts"));
        const serverConfigModule = serverRequire(path.join(serverProject, "src", "server", "server-config.ts"));
        const databaseModule = serverRequire(path.join(serverProject, "src", "database.ts"));
        const uploadKeyFixture = serverRequire(path.join(serverProject, "tests", "support", "upload-key-fixture.ts"));
        const config = new serverConfigModule.ServerConfig({
            core: {
                isTestLoginEnabled: false,
                dataRoot: path.join(this.root, "repository"),
                databaseUrl: null,
                publicPath: path.join(serverProject, "ui", "public"),
                cleanupIntervalMs: 0,
            },
            modules: {
                maven: {},
                nuget: {},
                npm: {},
                pypi: {},
                artifacts: {},
            },
        });
        this.database = await databaseModule.Database.open(null, path.join(this.root, "packrat.db"));
        this.packrat = new mainModule.Main(config, {database: this.database});
        await this.packrat.packRatServer.open();
        // the CLI and the native tools publish with a key allowed to publish to every repository.
        this.uploadKey = await uploadKeyFixture.createUploadKey(this.database, "cli-integration", ["/"]);
        this.listener = await new Promise((resolve, reject) => {
            const listener = this.packrat.httpServer.application.listen(0, "127.0.0.1", () => resolve(listener));
            listener.once("error", reject);
        });
        this.base = `http://127.0.0.1:${this.listener.address().port}`;
    }

    // the Basic authorization header that carries the fixture's upload key.
    // -----------------------------------------------------------------------------------------------------------------
    authorization() {
        return `Basic ${Buffer.from(`token:${this.uploadKey}`).toString("base64")}`;
    }

    // stop listening, then close the server and its database, before the files go.
    // -----------------------------------------------------------------------------------------------------------------
    async close() {
        if (this.listener) {
            await new Promise((resolve) => this.listener.close(resolve));
            this.listener = null;
        }
        if (this.packrat) {
            await this.packrat.close();
        }
        if (this.database) {
            await this.database.close();
        }
        await super.close();
    }
}

module.exports = {PackRatServerFixture};
