// these checks cover the Twine wrapper's process boundary. Actual Twine publishing is checked in integration tests.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fixtures = require("./support/cli-fixture.cjs");

test("Twine gets the selected key through its environment and receives the server's Python upload URL", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    let report;
    await fixture.listen((_request, response) => fixtures.CliFixture.reply(response, 200, report));
    report = fixtures.CliFixture.report(fixture.base);
    const packageFile = fixture.file("sample.whl", "test file");
    const capture = fixture.file("capture.json", "");
    const python = fixture.file("fake-python", `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(capture)}, JSON.stringify({args:process.argv.slice(2), username:process.env.TWINE_USERNAME, password:process.env.TWINE_PASSWORD}));\n`);
    fs.chmodSync(python, 0o700);
    const result = await fixture.run(["pypi", "upload", report.id, packageFile, "--python", python, "--json"]);
    assert.equal(result.code, 0, result.stderr);
    const invoked = JSON.parse(fs.readFileSync(capture, "utf8"));
    assert.deepEqual(invoked.args, ["-m", "twine", "upload", "--non-interactive", "--repository-url", `${report.uploadUrl}/pypi/main/`, packageFile]);
    assert.equal(invoked.username, "__token__");
    assert.equal(invoked.password, fixtures.UPLOAD_KEY);
    assert.equal(JSON.parse(result.stdout).status, "open");
    assert.equal(fixture.requests.length, 2);
    assert.ok(fixture.requests.every((request) => request.method === "GET"));
});

test("failed native upload redacts its diagnostics and never commits or cancels", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    let report;
    await fixture.listen((_request, response) => fixtures.CliFixture.reply(response, 200, report));
    report = fixtures.CliFixture.report(fixture.base);
    const packageFile = fixture.file("sample.whl", "test file");
    const python = fixture.file("fake-python", `#!${process.execPath}\nprocess.stderr.write(process.env.TWINE_PASSWORD);process.exitCode=1;\n`);
    fs.chmodSync(python, 0o700);
    const result = await fixture.run(["pypi", "upload", report.id, packageFile, "--python", python]);
    assert.equal(result.code, 4);
    assert.match(result.stderr, /not committed or cancelled/);
    assert.match(result.stderr, /\[redacted\]/);
    assert.equal(result.stderr.includes(fixtures.UPLOAD_KEY), false);
    assert.equal(result.stdout, "");
    assert.equal(fixture.requests.length, 1);
    assert.equal(fixture.requests[0].method, "GET");
});
