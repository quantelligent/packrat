// this acceptance test publishes real Java libraries and builds a separate consumer with an empty Maven cache.
// enable with PACKRAT_NATIVE_MAVEN_TEST=true, Java, Maven, and the built sibling CLI.
import * as fs from "node:fs/promises";
import type {Server} from "node:http";
import type {AddressInfo} from "node:net";
import * as path from "node:path";
import request from "supertest";
import {afterAll, expect, it} from "vitest";
import {TestDatabase} from "@/tests/support/test-database";
import {TestServer} from "@/tests/support/test-server";
import {NativeMavenFixture, NativeTransaction} from "@/tests/support/maven/native-maven-fixture";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";

const testDatabase: TestDatabase = new TestDatabase();
afterAll(async () => {await testDatabase.close();});

it.skipIf(process.env.PACKRAT_NATIVE_MAVEN_TEST !== "true")("publishes flattened POMs, authenticates downloads, resolves transitive dependencies and build ranges", async () => {
    const server: TestServer = await TestServer.create(testDatabase);
    const uploadKey: string = await uploadKeyFixture.createUploadKey(testDatabase);
    const listener: Server = server.app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {listener.once("listening", resolve); listener.once("error", reject);});
    try {
        const baseUrl: string = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
        const nativeMavenFixture: NativeMavenFixture = new NativeMavenFixture(server.tempRoot, baseUrl, uploadKey);
        await nativeMavenFixture.prepare();
        const projectB: string = await nativeMavenFixture.project("library-b");
        const projectA: string = await nativeMavenFixture.project("library-a");
        let publishedA: NativeTransaction | undefined;
        // publish the larger build first: metadata must sort versions, not simply remember the last upload.
        for (const publication of [{project: projectB, artifact: "library-b", version: "4.0-build-1"},
            {project: projectA, artifact: "library-a", version: "4.0-build-10"}, {project: projectA, artifact: "library-a", version: "4.0-build-2"}]) {
            const transaction: NativeTransaction = await nativeMavenFixture.start(`${publication.artifact}-${publication.version}`);
            await nativeMavenFixture.maven(publication.project, nativeMavenFixture.builderCache, ["clean", "deploy", `-Dversion=${publication.version}`,
                `-DaltDeploymentRepository=packrat::${transaction.uploadUrl}/maven/releases/`]);
            const file: string = `/maven/releases/io/packrat/acceptance/${publication.artifact}/${publication.version}/${publication.artifact}-${publication.version}.jar`;
            await request(server.app).get(file).auth("token", uploadKey).expect(404);
            expect(JSON.parse(await nativeMavenFixture.cli(["transaction", "status", transaction.id, "--json"])).status).toBe("open");
            await nativeMavenFixture.cli(["transaction", "commit", transaction.id]);
            await nativeMavenFixture.cli(["transaction", "commit", transaction.id]);
            await request(server.app).get(file).expect(401);
            await request(server.app).get(file).auth("token", uploadKey).expect(200);
            if (publication.artifact === "library-a") {
                publishedA = transaction;
            }
        }
        const pomPath: string = "/maven/releases/io/packrat/acceptance/library-a/4.0-build-2/library-a-4.0-build-2.pom";
        const pom: request.Response = await request(server.app).get(pomPath).auth("token", uploadKey).expect(200);
        expect(pom.text).not.toContain("${");
        expect(pom.text).toContain("<version>4.0-build-2</version>");
        expect(pom.text).toContain("<artifactId>library-b</artifactId>");
        expect(pom.text).toContain("<tag>deadbeef</tag>");
        const metadata: request.Response = await request(server.app).get("/maven/releases/io/packrat/acceptance/library-a/maven-metadata.xml").auth("token", uploadKey).expect(200);
        expect(metadata.text).toContain("<latest>4.0-build-10</latest>");
        expect(metadata.text.indexOf("<version>4.0-build-2</version>")).toBeLessThan(metadata.text.indexOf("<version>4.0-build-10</version>"));

        for (const selection of [{dependency: "4.0-build-2", selected: "4.0-build-2", cache: "consumer-exact"},
            {dependency: "[4.0-build-1,4.0-build-999]", selected: "4.0-build-10", cache: "consumer-range"}]) {
            const consumer: string = await nativeMavenFixture.project("consumer", selection.dependency);
            const cache: string = path.join(server.tempRoot, selection.cache);
            await fs.mkdir(cache);
            expect(await fs.readdir(cache)).toEqual([]);
            await nativeMavenFixture.maven(consumer, cache, ["clean", "verify", "-Dversion=1.0.0"]);
            expect(await nativeMavenFixture.runConsumer(consumer, cache, selection.selected)).toBe("A + from B / from B");
        }

        const duplicate: NativeTransaction = await nativeMavenFixture.start("duplicate");
        const conflict: request.Response = await request(server.app).put(new URL(duplicate.uploadUrl).pathname + "/maven/releases/io/packrat/acceptance/library-a/4.0-build-2/library-a-4.0-build-2.pom")
            .auth("token", uploadKey).set("Content-Type", "application/xml").send(pom.text).expect(409);
        expect(conflict.body.error).toBe("version_exists");
        expect(conflict.body.problems.join(" ")).toContain(publishedA!.id);
        expect(conflict.body.problems.join(" ")).toContain("cannot replace");
        await nativeMavenFixture.cli(["transaction", "cancel", duplicate.id]);
    }
    finally {
        await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
    }
}, 600000);
