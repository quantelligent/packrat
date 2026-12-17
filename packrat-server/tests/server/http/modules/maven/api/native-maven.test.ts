// this optional test compiles a real Java package and deploys it using a transaction URL and ordinary Maven settings.
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as childProcess from "node:child_process";
import {ChildProcessWithoutNullStreams} from "node:child_process";
import type {Server} from "node:http";
import type {AddressInfo} from "node:net";
import request from "supertest";
import { afterAll, expect, it } from "vitest";
import {TestServer} from "@/tests/support/test-server";
import * as testUtils from "@/tests/support/test-utils";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";
afterAll(async () => {
    await testUtils.testDatabase.close();
});

// ---------------------------------------------------------------------------------------------------------------------
// run mvn deploy into a transaction's deployment URL, authenticating with an upload key.
async function deploy(projectName: string, settings: string, cache: string, uploadUrl: string, uploadKey: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        const child: ChildProcessWithoutNullStreams = childProcess.spawn(
            process.env.PACKRAT_TEST_MAVEN!,
            [
                "-B", "-ntp", "-s", settings, `-Dmaven.repo.local=${cache}`, `-DaltDeploymentRepository=packrat::${uploadUrl}`, "deploy",
            ],
            { cwd: projectName, env: { ...process.env, JAVA_HOME: process.env.PACKRAT_TEST_JAVA_HOME, PACKRAT_TEST_KEY: uploadKey } },
        );
        let output: string = "";
        const timeout: NodeJS.Timeout = setTimeout(() => child.kill("SIGKILL"), 60000);
        child.stdout.on("data", (chunk: Buffer) => {
            output += chunk.toString();
        });
        child.stderr.on("data", (chunk: Buffer) => {
            output += chunk.toString();
        });
        child.on("error", (error) => {
            clearTimeout(timeout);
            reject(error);
        });
        child.on("close", (code) => {
            clearTimeout(timeout);
            if (code === 0) {
                resolve();
            }
            else {
                reject(new Error(`Maven deploy failed: ${output}`));
            }
        });
        child.stdin.end();
    });
}
it.skipIf(!process.env.PACKRAT_TEST_MAVEN)("deploys real Maven releases through their deployment URLs", async () => {
    const testServer: TestServer = await TestServer.create(testUtils.testDatabase);
    const uploadKey: string = await uploadKeyFixture.createUploadKey(testUtils.testDatabase);
    const projectName: string = path.join(testServer.tempRoot, "java-project");
    const cache: string = path.join(testServer.tempRoot, "maven-cache");
    await fs.cp(path.join(process.cwd(), "tests/support/maven/sample-package"), projectName, { recursive: true });
    await fs.cp(process.env.PACKRAT_TEST_MAVEN_CACHE!, cache, { recursive: true });
    const settings: string = path.join(testServer.tempRoot, "settings.xml");
    await fs.writeFile(settings, '<settings><servers><server><id>packrat</id><username>token</username><password>${env.PACKRAT_TEST_KEY}</password></server></servers></settings>');
    const listener: Server = await new Promise((resolve) => {
        const server: Server = testServer.app.listen(0, "127.0.0.1", () => {
            resolve(server);
        });
    });
    try {
        const address: AddressInfo = listener.address() as AddressInfo;
        const base: string = `http://127.0.0.1:${address.port}`;
        const original: string = await fs.readFile(path.join(projectName, "pom.xml"), "utf8");
        for (const version of ["1.0.0", "1.1.0"]) {
            // use a literal published version because this MVP rejects unresolved POM properties.
            await fs.writeFile(path.join(projectName, "pom.xml"), original.replace("${revision}", version));
            const opened: request.Response = await request(base).post("/transactions").auth("token", uploadKey).expect(201);
            await deploy(projectName, settings, cache, `${opened.body.uploadUrl}/maven/releases/`, uploadKey);
            const staged: request.Response = await request(base).get(`/transactions/${opened.body.id}`).auth("token", uploadKey).expect(200);
            expect(staged.body.status).toBe("open");
            expect(staged.body.files.length).toBeGreaterThanOrEqual(6);
            const route: string = `/maven/releases/com/example/native-sample/${version}/native-sample-${version}.jar`;
            await request(base).get(route).auth("token", uploadKey).expect(404);
            await request(base).post(`/transactions/${opened.body.id}/commit`).auth("token", uploadKey).expect(200);
            await request(base).get(route).auth("token", uploadKey).expect(200);
        }
    }
    finally {
        await new Promise<void>((resolve, reject) => {
            listener.close((error) => {
                if (error) {
                    reject(error);
                }
                else {
                    resolve();
                }
            });
        });
    }
}, 120000);
