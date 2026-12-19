// these checks cover credentials, command discovery, and the fixed Maven settings template.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const fixtures = require("./support/cli-fixture.cjs");

test("help exposes the shared commands and native-tool boundary", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    for (const args of [["--help"], ["transaction", "--help"], ["maven", "--help"], ["pypi", "--help"]]) {
        const result = await fixture.run(args);
        assert.equal(result.code, 0, result.stderr);
        assert.match(result.stdout, /Usage: packrat/);
    }
    const result = await fixture.run(["--version"]);
    assert.equal(result.code, 0);
    assert.match(result.stdout.trim(), /^\d+\.\d+\.\d+$/);
});

test("stdin authentication saves a private profile key and configuration never prints it", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    const configFile = path.join(fixture.root, "config.yaml");
    const saved = await fixture.run(["authenticate", "--stdin", "--profile", "local"], {input: "sample-local-secret\n", env: {PACKRAT_API_KEY: ""}});
    assert.equal(saved.code, 0, saved.stderr);
    assert.match(saved.stdout, /not been verified/);
    assert.doesNotMatch(saved.stdout + saved.stderr, /sample-local-secret/);
    assert.equal(fs.statSync(configFile).mode & 0o777, 0o600);
    assert.equal(fs.statSync(fixture.root).mode & 0o777, 0o700);
    const configured = await fixture.run(["config", "set-server", "https://repo.example/base/", "--profile", "local"]);
    assert.equal(configured.code, 0, configured.stderr);
    const report = await fixture.run(["config", "--profile", "local"], {env: {PACKRAT_API_KEY: ""}});
    assert.equal(JSON.parse(report.stdout).profile, "local");
    assert.equal(JSON.parse(report.stdout).serverUrl, "https://repo.example/base");
    assert.doesNotMatch(report.stdout, /sample-local-secret/);
    const removed = await fixture.run(["logout", "--profile", "local"]);
    assert.equal(removed.code, 0);
    assert.equal(fs.existsSync(configFile), true);
    assert.match(fs.readFileSync(configFile, "utf8"), /serverUrl: https:\/\/repo.example\/base/);
    assert.doesNotMatch(fs.readFileSync(configFile, "utf8"), /sample-local-secret/);
});

test("authentication never hangs in a noninteractive terminal and rejects multiple keys", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    assert.equal((await fixture.run(["authenticate"])).code, 2);
    const result = await fixture.run(["authenticate", "--stdin"], {input: "first\nsecond\n"});
    assert.equal(result.code, 2);
    assert.equal(fs.existsSync(path.join(fixture.root, "config.yaml")), false);
});

test("environment key takes precedence over the saved key; the old environment name is ignored", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    await fixture.listen((request, response) => fixtures.CliFixture.reply(response, 200, {packageNames: []}));
    fixture.file("config.yaml", `defaultProfile: local\nprofiles:\n  local:\n    serverUrl: ${fixture.base}\n    apiKey: saved-key\n`);
    for (const [env, expected] of [[{PACKRAT_API_KEY: "new-key", LEGACY_API_TOKEN: "old-key"}, "new-key"], [{PACKRAT_API_KEY: "", LEGACY_API_TOKEN: "old-key"}, "saved-key"], [{PACKRAT_API_KEY: "", LEGACY_API_TOKEN: ""}, "saved-key"]]) {
        assert.equal((await fixture.run(["packages", "--profile", "local"], {env})).code, 0);
        assert.equal(fixture.requests.at(-1).headers.authorization, `Basic ${Buffer.from(`token:${expected}`).toString("base64")}`);
    }
});

test("named profiles keep server addresses, keys, and defaults separate", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    await fixture.listen((request, response) => fixtures.CliFixture.reply(response, 200, {packageNames: []}));
    const withoutOverride = {server: false, env: {PACKRAT_API_KEY: ""}};
    assert.equal((await fixture.run(["config", "set-server", fixture.base, "--profile", "local"], withoutOverride)).code, 0);
    assert.equal((await fixture.run(["authenticate", "--stdin", "--profile", "local"], {...withoutOverride, input: "local-secret\n"})).code, 0);
    assert.equal((await fixture.run(["config", "set-server", "https://packrat.example.com", "--profile", "production"], withoutOverride)).code, 0);
    assert.equal((await fixture.run(["authenticate", "--stdin", "--profile", "production"], {...withoutOverride, input: "production-secret\n"})).code, 0);
    assert.equal((await fixture.run(["config", "use", "production"], withoutOverride)).code, 0);

    const selected = await fixture.run(["config"], withoutOverride);
    assert.equal(selected.code, 0, selected.stderr);
    assert.equal(JSON.parse(selected.stdout).profile, "production");
    assert.equal(JSON.parse(selected.stdout).serverUrl, "https://packrat.example.com");
    assert.doesNotMatch(selected.stdout + selected.stderr, /local-secret|production-secret/);

    const listed = await fixture.run(["config", "list"], withoutOverride);
    assert.equal(listed.code, 0, listed.stderr);
    const listReport = JSON.parse(listed.stdout);
    assert.equal(listReport.defaultProfile, "production");
    assert.deepEqual(listReport.profiles.map((profile) => profile.name), ["local", "production"]);
    assert.deepEqual(listReport.profiles.map((profile) => profile.hasApiKey), [true, true]);
    assert.doesNotMatch(listed.stdout, /local-secret|production-secret/);

    const packages = await fixture.run(["packages", "--profile", "local"], {env: {PACKRAT_API_KEY: ""}});
    assert.equal(packages.code, 0, packages.stderr);
    assert.equal(fixture.requests.at(-1).headers.authorization, `Basic ${Buffer.from("token:local-secret").toString("base64")}`);

    const loggedOut = await fixture.run(["logout", "--profile", "production"], withoutOverride);
    assert.equal(loggedOut.code, 0, loggedOut.stderr);
    const saved = fs.readFileSync(path.join(fixture.root, "config.yaml"), "utf8");
    assert.match(saved, /local-secret/);
    assert.doesNotMatch(saved, /production-secret/);
    assert.match(saved, /serverUrl: https:\/\/packrat.example.com/);
    assert.equal((await fixture.run(["config", "use", "missing"], withoutOverride)).code, 2);
});

test("a direct server override does not receive a different profile's saved key", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    await fixture.listen((request, response) => fixtures.CliFixture.reply(response, 200, {packageNames: []}));
    fixture.file("config.yaml", "defaultProfile: local\nprofiles:\n  local:\n    serverUrl: https://packrat.example.com\n    apiKey: saved-secret\n");
    const anonymous = await fixture.run(["packages"], {env: {PACKRAT_API_KEY: ""}});
    assert.equal(anonymous.code, 0, anonymous.stderr);
    assert.equal(fixture.requests.length, 1);
    assert.equal(fixture.requests[0].headers.authorization, undefined);
    assert.doesNotMatch(anonymous.stdout + anonymous.stderr, /saved-secret/);
    const explicit = await fixture.run(["packages"], {env: {PACKRAT_API_KEY: "explicit-key"}});
    assert.equal(explicit.code, 0, explicit.stderr);
    assert.equal(fixture.requests.at(-1).headers.authorization, `Basic ${Buffer.from("token:explicit-key").toString("base64")}`);
});

test("PACKRAT_PROFILE selects a profile when the command has no explicit profile", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    fixture.file("config.yaml", "defaultProfile: local\nprofiles:\n  local:\n    serverUrl: http://localhost:3000\n  staging:\n    serverUrl: https://staging.example.com\n");
    const result = await fixture.run(["config"], {server: false, env: {PACKRAT_PROFILE: "staging"}});
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).profile, "staging");
    assert.equal(JSON.parse(result.stdout).serverUrl, "https://staging.example.com");
});

test("invalid configuration fails instead of falling back or echoing URL credentials", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    const invalid = await fixture.run(["config", "set-server", "https://token:private-value@repo.example"]);
    assert.equal(invalid.code, 2);
    assert.doesNotMatch(invalid.stdout + invalid.stderr, /private-value/);
    fixture.file("config.yaml", "serverUrl: [invalid");
    assert.notEqual((await fixture.run(["config"])).code, 0);
});

test("generated Maven settings are reusable and do not require a saved key or server", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    const destination = path.join(fixture.root, "settings.xml");
    const result = await fixture.run(["maven", "settings-generate", "--out", destination, "--json"], {env: {PACKRAT_API_KEY: ""}});
    assert.equal(result.code, 0, result.stderr);
    const xml = fs.readFileSync(destination, "utf8");
    assert.match(xml, /\$\{env.PACKRAT_API_KEY\}/);
    assert.doesNotMatch(xml, /Transaction|httpHeaders|test-key/);
    assert.equal(JSON.parse(result.stdout).serverId, "packrat");
    assert.match(xml, /<id>packrat<\/id>/);
    assert.match(xml, /<username>token<\/username>/);
    assert.equal((await fixture.run(["maven", "settings-generate", "--out", destination])).code, 2);
    assert.equal(fs.readFileSync(destination, "utf8"), xml);
});

test("local settings generation works with broken server configuration and replaces a file only explicitly", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    fixture.file("config.yaml", "serverUrl: [broken");
    const existing = fixture.file("packrat-settings.xml", "existing private Maven settings");
    const options = {env: {PACKRAT_API_KEY: ""}};
    const refused = await fixture.run(["maven", "settings-generate"], options);
    assert.equal(refused.code, 2);
    assert.equal(fs.readFileSync(existing, "utf8"), "existing private Maven settings");
    const replaced = await fixture.run(["maven", "settings-generate", "--overwrite"], options);
    assert.equal(replaced.code, 0, replaced.stderr);
    assert.match(fs.readFileSync(existing, "utf8"), /\$\{env.PACKRAT_API_KEY\}/);
    assert.equal(fs.statSync(existing).mode & 0o777, 0o600);
});

test("removed Maven settings flags and credential arguments fail without changing local files", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    const existing = fixture.file("settings.xml", "keep this XML unchanged");
    for (const args of [
        ["maven", "configure", "--settings", existing],
        ["maven", "settings-generate", "--out", existing, "--overwrite", "--transaction-id", "old-id"],
        ["maven", "settings-generate", "--out", existing, "--overwrite", "--password", "old-secret"],
        ["maven", "settings-generate", "--out", existing, "--overwrite", "--server-id", "another-id"],
        ["authenticate", "old-secret"],
    ]) {
        const result = await fixture.run(args);
        assert.notEqual(result.code, 0);
        assert.doesNotMatch(result.stdout + result.stderr, /old-secret/);
        assert.equal(fs.readFileSync(existing, "utf8"), "keep this XML unchanged");
    }
    assert.equal(fs.existsSync(path.join(fixture.root, "config.yaml")), false);
});

test("Maven settings optionally authenticate downloads and reject unsafe repository IDs", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    const destination = path.join(fixture.root, "settings.xml");
    const result = await fixture.run(["maven", "settings-generate", "--out", destination,
        "--download-repository", "packrat-dev-releases", "packrat-snapshots", "packrat", "packrat-dev-releases", "--json"]);
    assert.equal(result.code, 0, result.stderr);
    const xml = fs.readFileSync(destination, "utf8");
    assert.deepEqual(JSON.parse(result.stdout).serverIds, ["packrat", "packrat-dev-releases", "packrat-snapshots"]);
    assert.equal((xml.match(/<server>/g) || []).length, 3);
    assert.equal((xml.match(/\$\{env.PACKRAT_API_KEY\}/g) || []).length, 3);
    assert.doesNotMatch(xml, /test-key/);
    const refused = await fixture.run(["maven", "settings-generate", "--out", destination, "--overwrite", "--download-repository", "bad</id>"]);
    assert.equal(refused.code, 2);
    assert.equal(fs.readFileSync(destination, "utf8"), xml);
});

test("whoami reports the active API key's owner, ceiling, roles, and publish paths without leaking the secret", async (t) => {
    const fixture = new fixtures.CliFixture();
    t.after(() => fixture.close());
    let nextReport = {
        key: {
            id: "11111111-2222-3333-4444-555555555555",
            name: "workstation-key",
            prefix: "pr_abcd",
            isReadOnly: false,
            createdAt: "2026-12-17T00:00:00.000Z",
            expiresAt: null,
            lastUsedAt: null,
        },
        owner: {
            userId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
            username: "admin",
            displayName: "Admin",
            isServiceAccount: false,
        },
        permissions: {
            roleNames: ["publish:all"],
            isAdmin: false,
            canPublish: true,
            repositoryPaths: ["/"],
        },
    };
    await fixture.listen((request, response) => {
        assert.equal(request.url, "/api/whoami");
        fixtures.CliFixture.reply(response, 200, nextReport);
    });

    const human = await fixture.run(["whoami"]);
    assert.equal(human.code, 0, human.stderr);
    assert.match(human.stdout, /Key: workstation-key \(pr_abcd\.\.\.\)/);
    assert.match(human.stdout, /Ceiling: full owner permissions/);
    assert.match(human.stdout, /Roles: publish:all/);
    assert.match(human.stdout, /Can publish: yes \(all repositories \(\/\)\)/);
    assert.doesNotMatch(human.stdout + human.stderr, new RegExp(fixture.uploadKey));

    nextReport = {
        ...nextReport,
        key: {...nextReport.key, isReadOnly: true},
        permissions: {...nextReport.permissions, isAdmin: false, canPublish: false, repositoryPaths: []},
    };
    const capped = await fixture.run(["whoami"]);
    assert.equal(capped.code, 0, capped.stderr);
    assert.match(capped.stdout, /Ceiling: read-only ceiling/);
    assert.match(capped.stdout, /Can publish: no \(read \/ download only\)/);

    const jsonResult = await fixture.run(["whoami", "--json"]);
    assert.equal(jsonResult.code, 0, jsonResult.stderr);
    assert.equal(JSON.parse(jsonResult.stdout).permissions.canPublish, false);
});
