// this file checks the shipped agent skills, /api/skills*, and the /llm-tools browser guide: frontmatter and reference
// links stay valid and in sync with the MCP tools catalog, API endpoints enforce API-key authentication (rejecting
// cookie-only requests), the .tar.gz archive extracts cleanly and matches source files, and signed-in browser users see
// the Integrate -> LLM tools sidebar page and download link.

import * as childProcess from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as util from "node:util";
import request from "supertest";
import {afterAll, describe, expect, it} from "vitest";
import {McpTools} from "@/http/mcp/mcp-tools";
import type {McpToolDefinition} from "@/http/mcp/mcp-tools";
import {SkillsArchive} from "@/http/skills/skills-archive";
import type {SkillSummary} from "@/http/skills/skills-archive";
import {TestServer} from "@/tests/support/test-server";
import * as testUtils from "@/tests/support/test-utils";
import * as uploadKeyFixture from "@/tests/support/upload-key-fixture";

const execFileAsync: (
    file: string,
    args: readonly string[],
) => Promise<{stdout: string; stderr: string}> = util.promisify(childProcess.execFile);

// matches relative markdown links (./references/...) inside SKILL.md files.
const RELATIVE_LINK_REGEXP: RegExp = /\]\((\.\/[^)#]+)(?:#[^)]+)?\)/g;
// path to the @quantgebra/packrat-skills package's shipped skills directory.
const SKILLS_DIRECTORY_PATH: string = path.join(
    path.dirname(require.resolve("@quantgebra/packrat-skills/package.json")),
    "skills",
);
// maximum time allowed for an HTTP skills archive round-trip and tar extraction test.
const TEST_TIMEOUT_MS: number = 15000;

// =====================================================================================================================
// parses a supertest binary response buffer when supertest collects raw gzip bytes.
function binaryParser(
    res: request.Response,
    callback: (error: Error | null, body: Buffer) => void,
): void {
    const chunks: Buffer[] = [];
    res.on("data", (chunk: Buffer | string) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    res.on("end", () => {
        callback(null, Buffer.concat(chunks));
    });
    res.on("error", (error: Error) => {
        callback(error, Buffer.alloc(0));
    });
}

afterAll(async (): Promise<void> => {
    await testUtils.testDatabase.close();
});

describe("shipped agent skills and LLM tools page", () => {
    it("ships packrat-packages and packrat-server skills with valid references and every MCP tool documented", async () => {
        const archive: SkillsArchive = SkillsArchive.fromDirectory(SKILLS_DIRECTORY_PATH);
        const summaries: SkillSummary[] = archive.summaries();

        expect(summaries.map((item) => item.name)).toEqual([
            "packrat-packages",
            "packrat-server",
        ]);

        for (const summary of summaries) {
            expect(summary.description.length).toBeGreaterThan(30);
            expect(summary.files).toContain("SKILL.md");

            const skillRoot: string = path.join(SKILLS_DIRECTORY_PATH, summary.name);
            const skillMarkdown: string = await fs.readFile(path.join(skillRoot, "SKILL.md"), "utf8");
            const matches: RegExpExecArray[] = [...skillMarkdown.matchAll(RELATIVE_LINK_REGEXP)];

            expect(matches.length).toBeGreaterThan(0);

            for (const match of matches) {
                const linkedRelativePath: string = match[1] ?? "";
                const resolvedTarget: string = path.resolve(skillRoot, linkedRelativePath);
                const statResult: Awaited<ReturnType<typeof fs.stat>> = await fs.stat(resolvedTarget);

                expect(statResult.isFile()).toBe(true);
            }
        }

        const apiAndMcpReferenceText: string = await fs.readFile(
            path.join(SKILLS_DIRECTORY_PATH, "packrat-server", "references", "api-and-mcp.md"),
            "utf8",
        );
        const toolDefinitions: McpToolDefinition[] = new McpTools({} as never, []).definitions();

        for (const definition of toolDefinitions) {
            expect(apiAndMcpReferenceText).toContain(`\`${definition.name}\``);
        }
    });

    it("serves skills over API-key endpoints and renders the logged-in /llm-tools guide and archive download", async () => {
        const testServer: TestServer = await TestServer.create(testUtils.testDatabase);
        const personalKey: string = await uploadKeyFixture.createPersonalApiKey(testUtils.testDatabase);
        const tempRoot: string = await fs.mkdtemp(path.join(os.tmpdir(), "packrat-skills-test-"));

        try {
            // unauthenticated requests are rejected on both API and browser endpoints.
            await request(testServer.app).get("/api/skills").expect(401);
            await request(testServer.app).get("/api/skills.tar.gz").expect(401);
            await request(testServer.app).get("/llm-tools").expect(303);
            await request(testServer.app).get("/llm-tools/skills.tar.gz").expect(303);

            const browser: ReturnType<typeof request.agent> = await testUtils.loginTestUser(
                testServer.app,
                {
                    loginName: "skills-reader",
                    isAdmin: false,
                },
            );

            // cookie-only requests to /api/skills* are rejected; an API key is required.
            await browser.get("/api/skills").expect(401);
            await browser.get("/api/skills.tar.gz").expect(401);

            // personal API key lists the shipped skills.
            const listResponse: request.Response = await request(testServer.app)
                .get("/api/skills")
                .set("Authorization", `Bearer ${personalKey}`)
                .expect(200);
            const listedBody: {skills: SkillSummary[]} = listResponse.body as {skills: SkillSummary[]};
            expect(listedBody.skills.map((item) => item.name)).toEqual([
                "packrat-packages",
                "packrat-server",
            ]);

            // personal API key downloads packrat-skills.tar.gz, which extracts cleanly and matches source files.
            const archiveResponse: request.Response = await request(testServer.app)
                .get("/api/skills.tar.gz")
                .set("Authorization", `Bearer ${personalKey}`)
                .buffer(true)
                .parse(binaryParser)
                .expect(200);
            expect(archiveResponse.headers["content-type"]).toMatch(/application\/gzip/);
            expect(archiveResponse.headers["content-disposition"]).toContain(
                'attachment; filename="packrat-skills.tar.gz"',
            );

            const archiveBytes: Buffer = archiveResponse.body as Buffer;
            const archiveFilePath: string = path.join(tempRoot, "packrat-skills.tar.gz");
            const extractDirectory: string = path.join(tempRoot, "extracted");
            await fs.mkdir(extractDirectory, {recursive: true});
            await fs.writeFile(archiveFilePath, archiveBytes);
            await execFileAsync("tar", ["-xzf", archiveFilePath, "-C", extractDirectory]);

            for (const skill of listedBody.skills) {
                for (const relativeFile of skill.files) {
                    const expectedBytes: Buffer = await fs.readFile(
                        path.join(SKILLS_DIRECTORY_PATH, skill.name, relativeFile),
                    );
                    const extractedBytes: Buffer = await fs.readFile(
                        path.join(extractDirectory, skill.name, relativeFile),
                    );
                    expect(extractedBytes.equals(expectedBytes)).toBe(true);
                }
            }

            // signed-in browser user sees Integrate -> LLM tools marked current, all snippets, and every MCP tool.
            const pageResponse: request.Response = await browser.get("/llm-tools").expect(200);
            expect(pageResponse.text).toContain('<div class="nav-heading">Integrate</div>');
            expect(pageResponse.text).toContain('href="/llm-tools" aria-current="page"');
            expect(pageResponse.text).toContain("packrat-packages");
            expect(pageResponse.text).toContain("packrat-server");
            expect(pageResponse.text).toContain("/llm-tools/skills.tar.gz");
            expect(pageResponse.text).toContain("/api/skills.tar.gz");
            expect(pageResponse.text).toContain("/mcp");
            expect(pageResponse.text).toContain("~/.config/packrat/credentials.env");
            expect(pageResponse.text).toContain("PACKRAT_API_KEY");
            expect(pageResponse.text).toContain("~/.kimi-code/skills");
            expect(pageResponse.text).toContain("~/.kimi-code/mcp.json");
            expect(pageResponse.text).toContain("bearerTokenEnvVar");
            expect(pageResponse.text).toContain("~/.gemini/config/mcp_config.json");

            const toolDefinitions: McpToolDefinition[] = new McpTools({} as never, []).definitions();
            for (const definition of toolDefinitions) {
                expect(pageResponse.text).toContain(definition.name);
            }

            // signed-in browser user can download the skills archive directly from /llm-tools/skills.tar.gz.
            const browserArchive: request.Response = await browser
                .get("/llm-tools/skills.tar.gz")
                .buffer(true)
                .parse(binaryParser)
                .expect(200);
            expect((browserArchive.body as Buffer).equals(archiveBytes)).toBe(true);
        }
        finally {
            await fs.rm(tempRoot, {
                recursive: true,
                force: true,
            });
        }
    }, TEST_TIMEOUT_MS);
});
