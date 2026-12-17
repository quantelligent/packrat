// these tests inspect real CLI HTTP requests and outputs, including failures and the compatibility command names.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const fixtures = require("./support/cli-fixture.cjs");

test("a transaction starts empty through the root endpoint and keeps the server's upload URL", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    await fixture.listen((request, response) => {
        assert.equal(request.url, "/transactions");
        fixtures.CliFixture.reply(response, 201, fixtures.CliFixture.report(fixture.base));
    });
    const result = await fixture.run(["transaction", "start", "--json"]);
    assert.equal(result.code, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.match(report.uploadUrl, new RegExp(`/transactions/${report.id}$`));
    assert.equal(report.status, "open");
    assert.deepEqual(fixture.requests.map((entry) => JSON.parse(entry.body)), [{}]);
});

test("a generic upload sends the build declaration with its files and never publishes implicitly", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    const payload = fixture.file("payload.zip", "package bytes");
    const buildInfo = path.join(fixture.root, "buildinfo.json");
    const generated = await fixture.run(["buildinfo", "generate", payload, "--repo", "https://github.com/example/demo", "--commit", "deadbeef", "--out", buildInfo]);
    assert.equal(generated.code, 0, generated.stderr);
    assert.equal(JSON.parse(fs.readFileSync(buildInfo)).outputs[0].digest, `sha256:${crypto.createHash("sha256").update("package bytes").digest("hex")}`);
    let report;
    await fixture.listen((request, response) => {
        if (request.url === "/transactions") {
            report = fixtures.CliFixture.report(fixture.base);
            fixtures.CliFixture.reply(response, 201, report);
        }
        else if (request.method === "GET") {
            fixtures.CliFixture.reply(response, 200, report);
        }
        else if (request.url.endsWith("/artifacts/main/demo/1.0.0/")) {
            assert.match(request.headers["content-type"], /multipart\/form-data/);
            assert.match(request.body.toString(), /name="artifacts"; filename="buildinfo.json"/);
            assert.match(request.body.toString(), /name="artifacts"; filename="payload.zip"/);
            report.files = ["buildinfo.json", "payload.zip"].map((name) => ({
                path: `/artifacts/main/demo/1.0.0/${name}`,
                size: 1,
                sha256: "a".repeat(64),
                package: {name: "demo", version: "1.0.0"},
            }));
            fixtures.CliFixture.reply(response, 200, {id: report.id, status: "open", uploaded: ["buildinfo.json", "payload.zip"]});
        }
        else if (request.url.endsWith("/commit")) {
            report.status = "committed";
            fixtures.CliFixture.reply(response, 200, report);
        }
        else {
            fixtures.CliFixture.reply(response, 404, {error: "unexpected_request"});
        }
    });
    const started = await fixture.run(["transaction", "start"]);
    assert.equal(started.code, 0, started.stderr);
    assert.equal(started.stdout.trim(), report.id);
    const uploaded = await fixture.run(["transaction", "upload", report.id, payload, "--package", "demo", "--version", "1.0.0", "--buildinfo", buildInfo]);
    assert.equal(uploaded.code, 0, uploaded.stderr);
    assert.equal(fixture.requests.some((entry) => /commit|cancel/.test(entry.url)), false);
    const committed = await fixture.run(["transaction", "commit", report.id, "--json"]);
    assert.equal(committed.code, 0, committed.stderr);
    assert.equal(JSON.parse(committed.stdout).files[0].package.version, "1.0.0");
});

test("status field selection and metadata updates use the shared report", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    let report;
    await fixture.listen((request, response) => {
        if (request.method === "PATCH") {
            assert.equal(request.url, `/transactions/${report.id}/metadata`);
            assert.deepEqual(JSON.parse(request.body), {githubCommit: "deadbeef"});
        }
        fixtures.CliFixture.reply(response, 200, report);
    });
    report = fixtures.CliFixture.report(fixture.base, {files: [{
        path: "/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar",
        size: 3,
        sha256: "a".repeat(64),
        package: {name: "com.example/demo", version: "1.0.0"},
    }]});
    const url = await fixture.run(["transaction", "status", report.id, "--field", "uploadUrl"]);
    assert.equal(url.code, 0, url.stderr);
    assert.equal(url.stdout.trim(), report.uploadUrl);
    const status = await fixture.run(["transaction", "status", report.id]);
    assert.match(status.stdout, /com\.example\/demo 1\.0\.0/);
    assert.equal((await fixture.run(["transaction", "update-metadata", report.id, "--github-commit", "deadbeef"])).code, 0);
});

test("removed start options and missing credentials do not create remote transactions", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    await fixture.listen((_request, response) => fixtures.CliFixture.reply(response, 500, {error: "should_not_be_called"}));
    assert.notEqual((await fixture.run(["transaction", "start", "--format", "pypi"])).code, 0);
    assert.notEqual((await fixture.run(["transaction", "start", "--repository", "releases"])).code, 0);
    assert.equal((await fixture.run(["transaction", "start"], {env: {PACKRAT_API_KEY: ""}})).code, 3);
    assert.equal(fixture.requests.length, 0);
});

test("generic upload requires its package version and refuses an untrusted upload URL", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    const file = fixture.file("payload.zip", "bytes");
    const generated = await fixture.run(["buildinfo", "generate", file, "--repo", "https://github.com/example/demo", "--commit", "deadbeef", "--out", path.join(fixture.root, "valid.json")]);
    assert.equal(generated.code, 0, generated.stderr);
    let report;
    await fixture.listen((_request, response) => fixtures.CliFixture.reply(response, 200, report));
    report = fixtures.CliFixture.report(fixture.base);
    assert.notEqual((await fixture.run(["transaction", "upload", report.id, file])).code, 0);
    assert.notEqual((await fixture.run(["transaction", "upload", report.id, file, "--package", "demo", "--version", "1.0.0"])).code, 0);
    report = fixtures.CliFixture.report(fixture.base, {uploadUrl: "https://another.example/transactions/upload"});
    const untrusted = await fixture.run(["transaction", "upload", report.id, file, "--package", "demo", "--version", "1.0.0", "--buildinfo", path.join(fixture.root, "valid.json")]);
    assert.equal(untrusted.code, 2, untrusted.stderr);
    assert.equal(fixture.requests.every((request) => request.method === "GET"), true);
});

test("shared errors show filenames and distinguish expiry, permission, and uncertain commit results", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    let failure = {status: 400, body: {error: "missing_artifacts", problems: ["demo.pom"]}};
    await fixture.listen((_request, response) => fixtures.CliFixture.reply(response, failure.status, failure.body));
    const id = crypto.randomUUID();
    for (const [status, body, expected, exit] of [
        [400, {error: "missing_artifacts", problems: ["demo.pom"]}, /demo.pom/, 5],
        [410, {error: "transaction_expired"}, /Start a new transaction/, 5],
        [403, {error: "upload_forbidden"}, /CI publishing key/, 3],
        [403, {error: "transaction_forbidden"}, /identity that started/, 3],
        [503, {error: "transaction_operation_failed"}, /Inspect the same transaction/, 5],
    ]) {
        failure = {status, body};
        const result = await fixture.run(["transaction", "commit", id]);
        assert.equal(result.code, exit, result.stderr);
        assert.match(result.stderr, expected);
        assert.equal(result.stdout, "");
    }
    assert.equal(fixture.requests.length, 5);
    assert.equal(fixture.requests.every((entry) => entry.url.endsWith("/commit")), true);
});

test("malformed reports and unfinished commit replies never print publication success", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    let body = {id: "unexpected"};
    await fixture.listen((_request, response) => fixtures.CliFixture.reply(response, 200, body));
    const id = crypto.randomUUID();
    const malformed = await fixture.run(["transaction", "status", id]);
    assert.equal(malformed.code, 5);
    assert.match(malformed.stderr, /unexpected response/);
    body = fixtures.CliFixture.report(fixture.base, {id, status: "open"});
    const unfinished = await fixture.run(["transaction", "commit", id]);
    assert.equal(unfinished.code, 5);
    assert.equal(unfinished.stdout, "");
});

test("removed command aliases and --all fail before sending requests", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    await fixture.listen((_request, response) => fixtures.CliFixture.reply(response, 500, {error: "should_not_be_called"}));
    const id = crypto.randomUUID();
    for (const args of [
        ["transaction-init", "demo", "1.0.0"], ["transaction-upload", id, "file.zip"], ["transaction-commit", id],
        ["maven", "transaction-init"], ["maven", "transaction-commit", id], ["maven", "transaction-cancel", id],
        ["transaction", "start", "--format", "pypi", "--all"],
    ]) {
        assert.notEqual((await fixture.run(args)).code, 0);
    }
    assert.equal(fixture.requests.length, 0);
});

test("the shared client uses server and JSON options at any supported command level", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    fixture.file("config.yaml", "serverUrl: [broken");
    let report;
    await fixture.listen((_request, response) => fixtures.CliFixture.reply(response, 201, report));
    report = fixtures.CliFixture.report(fixture.base);
    for (const args of [
        ["--server", fixture.base, "--json", "transaction", "start"],
        ["transaction", "--server", fixture.base, "--json", "start"],
        ["transaction", "start", "--server", fixture.base, "--json"],
    ]) {
        const result = await fixture.run(args, {server: false});
        assert.equal(result.code, 0, result.stderr);
        assert.equal(JSON.parse(result.stdout).id, report.id);
        assert.equal(JSON.parse(result.stdout).transactionId, undefined);
    }
    assert.equal(fixture.requests.length, 3);
});

test("invalid build-info and empty or invalid metadata fail at the input boundary", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    await fixture.listen((_request, response) => fixtures.CliFixture.reply(response, 500, {error: "should_not_be_called"}));
    const declaration = fixture.file("invalid.json", JSON.stringify({schema: "packrat.v1.buildinfo", outputs: []}));
    const id = crypto.randomUUID();
    for (const args of [
        ["transaction", "upload", id, declaration, "--package", "demo", "--version", "1.0.0", "--buildinfo", declaration],
        ["transaction", "update-metadata", id],
        ["transaction", "update-metadata", id, "--github-commit", "not-a-commit"],
    ]) {
        const result = await fixture.run(args);
        assert.equal(result.code, 2, result.stderr);
    }
    assert.equal(fixture.requests.length, 0);
});

test("download preserves existing output and removes incomplete files", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    let truncate = false;
    await fixture.listen((_request, response) => {
        response.writeHead(200, {"Content-Type": "application/octet-stream", "Content-Length": truncate ? "100" : "4"});
        response.write("data");
        if (truncate) {
            response.flushHeaders();
            setTimeout(() => response.destroy(), 10);
        }
        else {
            response.end();
        }
    });
    const output = path.join(fixture.root, "download.bin");
    assert.equal((await fixture.run(["download", "demo", "1.0.0", "--file", "payload.bin", "--out", output])).code, 0);
    assert.equal(fs.readFileSync(output, "utf8"), "data");
    assert.notEqual((await fixture.run(["download", "demo", "1.0.0", "--out", output])).code, 0);
    assert.equal(fs.readFileSync(output, "utf8"), "data");
    truncate = true;
    const partial = path.join(fixture.root, "partial.bin");
    assert.notEqual((await fixture.run(["download", "demo", "1.0.0", "--out", partial])).code, 0);
    assert.equal(fs.existsSync(partial), false);
    assert.equal(fs.readdirSync(fixture.root).some((name) => name.endsWith(".part")), false);
});

test("build declarations reject duplicate names and never overwrite a selected artifact", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    const first = fixture.file("a/file.zip", "first");
    const second = fixture.file("b/FILE.zip", "second");
    const flags = ["--repo", "https://github.com/example/demo", "--commit", "deadbeef"];
    assert.equal((await fixture.run(["buildinfo", "generate", first, second, ...flags])).code, 2);
    assert.equal((await fixture.run(["buildinfo", "generate", first, ...flags, "--out", first])).code, 2);
    assert.equal(fs.readFileSync(first, "utf8"), "first");
});

test("transaction receipts retain the ID and refuse a second transaction using the same output file", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    let report;
    await fixture.listen((request, response) => {
        if (request.method === "POST" && request.url === "/transactions") {
            report = fixtures.CliFixture.report(fixture.base);
            fixtures.CliFixture.reply(response, 201, report);
        }
        else {
            assert.equal(request.url, `/transactions/${report.id}${request.method === "POST" ? "/commit" : ""}`);
            fixtures.CliFixture.reply(response, 200, {...report, status: "committed"});
        }
    });
    const destination = path.join(fixture.root, "transaction.json");
    const args = ["transaction", "start", "--out", destination];
    const started = await fixture.run(args);
    assert.equal(started.code, 0, started.stderr);
    const saved = JSON.parse(fs.readFileSync(destination, "utf8"));
    assert.equal(saved.id, started.stdout.trim());
    assert.equal(saved.uploadUrl, report.uploadUrl);
    assert.equal(fs.statSync(destination).mode & 0o777, 0o600);
    assert.doesNotMatch(fs.readFileSync(destination, "utf8"), /test-key/);
    assert.notEqual((await fixture.run(args)).code, 0);
    assert.equal(fixture.requests.length, 1);
    assert.equal((await fixture.run(["transaction", "status", saved.id])).code, 0);
    for (let retry = 0; retry < 2; retry++) {
        const committed = await fixture.run(["transaction", "commit", saved.id]);
        assert.equal(committed.code, 0, committed.stderr);
        assert.match(committed.stdout, /Already published/);
    }
    assert.equal(fixture.requests.filter((entry) => entry.url === "/transactions").length, 1);
});

test("failed starts remove the empty receipt without hiding the server failure", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    await fixture.listen((_request, response) => fixtures.CliFixture.reply(response, 403, {error: "upload_forbidden"}));
    const destination = path.join(fixture.root, "transaction.json");
    const result = await fixture.run(["transaction", "start", "--out", destination]);
    assert.equal(result.code, 3);
    assert.match(result.stderr, /upload_forbidden/);
    assert.equal(fs.existsSync(destination), false);
});
