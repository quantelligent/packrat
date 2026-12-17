// checks that @quantgebra/packrat-skills ships valid SKILL.md files and installs/symlinks them cleanly into a target root.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {SkillsCatalog} = require("../dist/skills-catalog.js");
const {runCli} = require("../dist/cli.js");

test("SkillsCatalog discovers packrat-packages and packrat-server with valid SKILL.md files", () => {
    const catalog = new SkillsCatalog();
    assert.deepEqual(catalog.skillNames(), ["packrat-packages", "packrat-server"]);
    for (const skillName of catalog.skillNames()) {
        const skillMarkdown = path.join(catalog.skillsDirectory, skillName, "SKILL.md");
        assert.equal(fs.existsSync(skillMarkdown), true);
        assert.match(fs.readFileSync(skillMarkdown, "utf8"), new RegExp(`name:\\s*${skillName}`));
    }
});

test("SkillsCatalog.install copies skills and creates agent symlinks in isolated directories", (t) => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "packrat-skills-home-"));
    t.after(() => fs.rmSync(tempHome, {recursive: true, force: true}));

    const catalog = new SkillsCatalog();
    const targetDirectory = path.join(tempHome, ".agents", "skills");
    const agentLinks = SkillsCatalog.defaultAgentLinkDirectories(tempHome);
    const report = catalog.install({
        targetDirectory,
        agentLinkDirectories: agentLinks,
    });

    assert.deepEqual(report.skillNames, ["packrat-packages", "packrat-server"]);
    assert.equal(report.installedPaths.length, 2);
    assert.equal(report.linkedPaths.length, 6);

    for (const installedPath of report.installedPaths) {
        assert.equal(fs.existsSync(path.join(installedPath, "SKILL.md")), true);
    }
    for (const linkedPath of report.linkedPaths) {
        assert.equal(fs.lstatSync(linkedPath).isSymbolicLink(), true);
        assert.equal(fs.existsSync(path.join(linkedPath, "SKILL.md")), true);
    }

    const customTarget = path.join(tempHome, "project-skills");
    assert.equal(runCli(["install", "--target", customTarget, "--no-agent-links"], tempHome), 0);
    assert.equal(fs.existsSync(path.join(customTarget, "packrat-packages", "SKILL.md")), true);
    assert.equal(fs.existsSync(path.join(customTarget, "packrat-server", "SKILL.md")), true);
});
