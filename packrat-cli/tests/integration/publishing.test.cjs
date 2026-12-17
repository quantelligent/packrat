// these checks use the real server package with temporary storage and a fake CI key. No running PackRat is changed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const childProcess = require("node:child_process");
const fixtures = require("../support/packrat-server-fixture.cjs");

const serverProject = path.resolve(process.env.PACKRAT_SERVER_PROJECT || path.join(__dirname, "../../../packrat-server"));

// fail with the native tool's output, while keeping its subprocess asynchronous so HTTP requests can reach the server.
// ---------------------------------------------------------------------------------------------------------------------
async function native(executable, args, cwd, env = {}) {
    const result = await new Promise((resolve, reject) => {
        const child = childProcess.spawn(executable, args, {cwd, env: {...process.env, ...env}, stdio: ["ignore", "pipe", "pipe"]});
        let output = "";
        child.stdout.on("data", (chunk) => { output += chunk; });
        child.stderr.on("data", (chunk) => { output += chunk; });
        const timer = setTimeout(() => child.kill("SIGKILL"), 120000);
        child.once("error", (error) => { clearTimeout(timer); reject(error); });
        child.once("close", (code) => { clearTimeout(timer); resolve({code, output}); });
    });
    assert.equal(result.code, 0, result.output);
    return result.output;
}

// keeping this helper next to its callers makes every tested CLI invocation visible below.
// ---------------------------------------------------------------------------------------------------------------------
async function cli(fixture, args, options) {
    const result = await fixture.run(args, options);
    assert.equal(result.code, 0, `${args.join(" ")}\n${result.stderr}\n${result.stdout}`);
    return result.stdout.trim();
}

test("generic CLI publishing stays private until commit and produces downloadable files", async (t) => {
    const fixture = new fixtures.PackRatServerFixture();
    t.after(() => fixture.close());
    await fixture.start(serverProject);
    const payload = fixture.file("payload.txt", "real PackRat transaction bytes");
    const buildInfo = path.join(fixture.root, "buildinfo.json");
    await cli(fixture, ["buildinfo", "generate", payload, "--repo", "https://github.com/example/cli", "--commit", "deadbeef", "--out", buildInfo]);
    const id = await cli(fixture, ["transaction", "start"]);
    await cli(fixture, ["transaction", "upload", id, payload, "--package", "cli-example", "--version", "1.0.0", "--buildinfo", buildInfo]);
    assert.equal(await cli(fixture, ["transaction", "status", id, "--field", "status"]), "open");
    assert.equal((await fetch(`${fixture.base}/artifacts/main/packages/cli-example/versions/1.0.0/artifacts/payload.txt`, {headers: {authorization: fixture.authorization()}})).status, 404);
    const report = JSON.parse(await cli(fixture, ["transaction", "commit", id, "--json"]));
    assert.equal(report.status, "committed");
    assert.ok(report.files.every((file) => file.package.name === "cli-example"));
    assert.equal(JSON.parse(await cli(fixture, ["transaction", "commit", id, "--json"])).status, "committed");
    assert.deepEqual(JSON.parse(await cli(fixture, ["packages", "--json"])).packageNames, ["cli-example"]);
    assert.deepEqual(JSON.parse(await cli(fixture, ["versions", "cli-example", "--json"])).versions, ["1.0.0"]);
    assert.ok(JSON.parse(await cli(fixture, ["artifacts", "cli-example", "1.0.0", "--json"])).artifactFileNames.includes("payload.txt"));
    const downloaded = path.join(fixture.root, "download.txt");
    await cli(fixture, ["download", "cli-example", "1.0.0", "--file", "payload.txt", "--out", downloaded]);
    assert.equal(fs.readFileSync(downloaded, "utf8"), "real PackRat transaction bytes");
    const zip = path.join(fixture.root, "package.zip");
    await cli(fixture, ["download", "cli-example", "1.0.0", "--out", zip]);
    assert.equal(fs.readFileSync(zip).subarray(0, 2).toString(), "PK");
    const cancelled = await cli(fixture, ["transaction", "start"]);
    assert.equal(JSON.parse(await cli(fixture, ["transaction", "cancel", cancelled, "--json"])).status, "cancelled");
});

test("native Maven deploy stages releases through the CLI's returned URL", {skip: !process.env.PACKRAT_TEST_MAVEN}, async (t) => {
    const fixture = new fixtures.PackRatServerFixture();
    t.after(() => fixture.close());
    await fixture.start(serverProject);
    const sample = path.join(fixture.root, "java-sample");
    fs.cpSync(path.join(serverProject, "tests/support/maven/sample-package"), sample, {recursive: true});
    const template = fs.readFileSync(path.join(sample, "pom.xml"), "utf8");
    const cache = path.join(fixture.root, "maven-cache");
    if (process.env.PACKRAT_TEST_MAVEN_CACHE) {
        fs.cpSync(process.env.PACKRAT_TEST_MAVEN_CACHE, cache, {recursive: true});
    }
    const settings = path.join(fixture.root, "settings.xml");
    await cli(fixture, ["maven", "settings-generate", "--out", settings]);
    for (const version of ["1.0.0", "1.1.0"]) {
        fs.writeFileSync(path.join(sample, "pom.xml"), template.replace("${revision}", version));
        const repository = "releases";
        const report = JSON.parse(await cli(fixture, ["transaction", "start", "--json"]));
        await cli(fixture, ["transaction", "update-metadata", report.id, "--github-repo", "https://github.com/example/cli", "--github-commit", "deadbeef"]);
        await native(process.env.PACKRAT_TEST_MAVEN, ["-B", "-ntp", "-s", settings, `-Dmaven.repo.local=${cache}`, `-DaltDeploymentRepository=packrat::${report.uploadUrl}/maven/${repository}/`, "deploy"], sample, {PACKRAT_API_KEY: fixture.uploadKey});
        const staged = JSON.parse(await cli(fixture, ["transaction", "status", report.id, "--json"]));
        assert.equal(staged.status, "open");
        assert.ok(staged.files.length >= 6);
        // each staged file names its package; the jar's path is where it is served once committed.
        const jar = staged.files.find((file) => file.path.endsWith(".jar"));
        assert.equal(jar.package.version, version);
        assert.ok(jar.path.startsWith(`/maven/${repository}/`));
        const url = `${fixture.base}${jar.path}`;
        assert.equal((await fetch(url, {headers: {authorization: fixture.authorization()}})).status, 404);
        assert.equal(JSON.parse(await cli(fixture, ["transaction", "commit", report.id, "--json"])).status, "committed");
        assert.equal((await fetch(url, {headers: {authorization: fixture.authorization()}})).status, 200);
    }
});

test("real Twine stages Python packages, pip installs after commit, and withdrawal marks the version", {skip: !process.env.PACKRAT_TEST_PYTHON}, async (t) => {
    const fixture = new fixtures.PackRatServerFixture();
    t.after(() => fixture.close());
    await fixture.start(serverProject);
    const python = process.env.PACKRAT_TEST_PYTHON;
    const sample = path.join(fixture.root, "python-sample");
    fs.cpSync(path.join(serverProject, "tests/support/pypi/sample-package"), sample, {recursive: true});
    await native(python, ["-m", "build", "--no-isolation"], sample);
    const distributions = fs.readdirSync(path.join(sample, "dist")).map((name) => path.join(sample, "dist", name));
    const id = await cli(fixture, ["transaction", "start"]);
    await cli(fixture, ["pypi", "upload", id, ...distributions, "--python", python, "--json"]);
    assert.equal(await cli(fixture, ["transaction", "status", id, "--field", "status"]), "open");
    const indexUrl = `${fixture.base}/pypi/main/simple/packrat-pypi-sample/`;
    assert.equal((await fetch(indexUrl, {headers: {authorization: fixture.authorization()}})).status, 404);
    assert.equal(JSON.parse(await cli(fixture, ["transaction", "commit", id, "--json"])).files[0].package.name, "packrat-pypi-sample");
    assert.equal((await fetch(indexUrl, {headers: {authorization: fixture.authorization()}})).status, 200);
    const target = path.join(fixture.root, "installed");
    const authenticatedIndex = `${fixture.base.replace("http://", `http://token:${fixture.uploadKey}@`)}/pypi/main/simple/`;
    await native(python, ["-m", "pip", "install", "--no-deps", "--no-cache-dir", "--disable-pip-version-check", "--index-url", authenticatedIndex, "--target", target, "packrat-pypi-sample==1.0.0"], sample);
    const greeting = await native(python, ["-c", "from packrat_pypi_sample import Greeting; print(Greeting().message())"], sample, {PYTHONPATH: target});
    assert.match(greeting, /Hello from a Python package stored in PackRat/);
    await cli(fixture, ["pypi", "withdraw", "packrat-pypi-sample", "1.0.0", "--reason", "integration test withdrawal"]);
    assert.match(await (await fetch(indexUrl, {headers: {authorization: fixture.authorization()}})).text(), /data-yanked="integration test withdrawal"/);
});
