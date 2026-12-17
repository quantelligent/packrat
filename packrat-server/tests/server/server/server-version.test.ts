// this file checks ServerVersion loading and display formatting: stamped build-info.json files, local package.json
// development fallbacks, short commit truncation, hover tooltip text, and malformed metadata rejection.

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {ServerVersion} from "@/server/server-version";

// temporary folder removed after each test.
let root: string;

beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "packrat-server-version-"));
});

afterEach(async () => {
    await fs.rm(root, {recursive: true, force: true});
});

describe("ServerVersion", () => {
    it("reads stamped version, commit, and build timestamp from build-info.json", async () => {
        const buildInfoPath: string = path.join(root, "build-info.json");
        const packageJsonPath: string = path.join(root, "package.json");
        const fullCommit: string = "d6f9c1d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0";
        await fs.writeFile(
            buildInfoPath,
            JSON.stringify({
                version: "0.1.0-142-d6f9c1d",
                commit: fullCommit,
                builtAt: "2026-12-16T18:30:00Z",
            }),
            "utf8",
        );

        const serverVersion: ServerVersion = ServerVersion.load(buildInfoPath, packageJsonPath);

        expect(serverVersion.version).toBe("0.1.0-142-d6f9c1d");
        expect(serverVersion.commit).toBe(fullCommit);
        expect(serverVersion.shortCommit()).toBe("d6f9c1d");
        expect(serverVersion.builtAt).toBe("2026-12-16T18:30:00Z");
        expect(serverVersion.displayVersion()).toBe("v0.1.0-142-d6f9c1d");
        expect(serverVersion.tooltipText()).toBe(`Commit ${fullCommit} · Built 2026-12-16T18:30:00Z`);
    });

    it("falls back to <package.json version>-dev when build-info.json is absent", async () => {
        const missingBuildInfoPath: string = path.join(root, "missing-build-info.json");
        const packageJsonPath: string = path.join(root, "package.json");
        await fs.writeFile(
            packageJsonPath,
            JSON.stringify({
                name: "@quantgebra/packrat-server",
                version: "0.2.5",
            }),
            "utf8",
        );

        const serverVersion: ServerVersion = ServerVersion.load(missingBuildInfoPath, packageJsonPath);

        expect(serverVersion.version).toBe("0.2.5-dev");
        expect(serverVersion.commit).toBeNull();
        expect(serverVersion.shortCommit()).toBeNull();
        expect(serverVersion.builtAt).toBeNull();
        expect(serverVersion.displayVersion()).toBe("v0.2.5-dev");
        expect(serverVersion.tooltipText()).toBe("Local development build");
    });

    it("rejects malformed JSON or an empty version in build-info.json", async () => {
        const buildInfoPath: string = path.join(root, "build-info.json");
        const packageJsonPath: string = path.join(root, "package.json");

        await fs.writeFile(buildInfoPath, "{not-json", "utf8");
        expect(() => ServerVersion.load(buildInfoPath, packageJsonPath)).toThrow("invalid_server_version_json");

        await fs.writeFile(
            buildInfoPath,
            JSON.stringify({
                version: "   ",
                commit: null,
                builtAt: null,
            }),
            "utf8",
        );
        expect(() => ServerVersion.load(buildInfoPath, packageJsonPath)).toThrow("invalid_server_version");
    });
});
