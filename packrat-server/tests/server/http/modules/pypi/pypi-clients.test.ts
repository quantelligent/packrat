// this optional integration test uses real Twine and pip clients, not simulated upload requests.
// set PACKRAT_PYPI_TEST_PYTHON to a Python environment containing build, twine, setuptools, and wheel to run it.

import * as fs from "node:fs/promises";
import * as path from "node:path";
import type {Server} from "node:http";
import type {AddressInfo} from "node:net";
import request from "supertest";
import {afterAll, expect, it} from "vitest";
import * as testUtils from "@/tests/support/test-utils";
import {TestServer} from "@/tests/support/test-server";
import {PypiClientSmoke} from "@/tests/support/pypi/pypi-client-smoke";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";

afterAll(async () => {await testUtils.testDatabase.close();});

it.skipIf(!process.env.PACKRAT_PYPI_TEST_PYTHON)("builds and publishes a real wheel and source archive, then downloads and installs through pip", async () => {
    const testServer: TestServer = await TestServer.create(testUtils.testDatabase);
    // only an upload key publishes; it also reads, as pip does here.
    const uploadKey: string = await uploadKeyFixture.createUploadKey(testUtils.testDatabase);
    const listener: Server = await new Promise<Server>((resolve) => {
        const server: Server = testServer.app.listen(0, "127.0.0.1", () => {resolve(server);});
    });
    try {
        const address: AddressInfo = listener.address() as AddressInfo;
        const root: string = path.join(testServer.tempRoot, "python-client");
        await fs.mkdir(root);
        const smoke: PypiClientSmoke = new PypiClientSmoke(process.env.PACKRAT_PYPI_TEST_PYTHON!, root, `http://127.0.0.1:${address.port}`, uploadKey);
        expect(await smoke.verify()).toBe("Hello from a Python package stored in PackRat.");
        const index: request.Response = await request(testServer.app).get("/pypi/main/simple/packrat-pypi-sample/").auth("__token__", uploadKey).expect(200);
        expect(index.text).toContain(".whl#sha256=");
        expect(index.text).toContain(".tar.gz#sha256=");
    } finally {
        await new Promise<void>((resolve, reject) => {listener.close((error) => {if (error) reject(error); else resolve();});});
    }
}, 120000);
