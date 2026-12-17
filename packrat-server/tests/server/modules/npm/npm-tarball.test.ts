// this file checks npm package names and tarballs: a name is accepted only as npm accepts new names, and gives the
// tarball's path; a tarball's manifest is its one top-level package.json, and a tarball without one, with two, or whose
// manifest names a package or version npm would refuse, is refused.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as tar from "tar";
import {describe, expect, it} from "vitest";
import {NpmPackageName} from "@/modules/npm/npm-package-name";
import {NpmTarball} from "@/modules/npm/npm-tarball";
import * as npmTestPackage from "@/tests/support/npm/npm-test-package";

// ---------------------------------------------------------------------------------------------------------------------
// a gzipped tarball holding the given files, by path.
function archive(files: Record<string, string>): Buffer {
    let result: Buffer;
    const root: string = fs.mkdtempSync(path.join(os.tmpdir(), "packrat-npm-archive-"));
    try {
        for (const [relative, content] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(root, relative)), {recursive: true});
            fs.writeFileSync(path.join(root, relative), content);
        }
        const file: string = path.join(root, "archive.tgz");
        tar.create(
            {
                gzip: true,
                cwd: root,
                file,
                sync: true,
            },
            Object.keys(files),
        );
        result = fs.readFileSync(file);
    }
    finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
    return result;
}

describe("NpmPackageName", () => {
    it("accepts names as npm accepts new ones and gives the tarball's path", () => {
        expect(NpmPackageName.parse("demo")?.tarballPath("1.0.0")).toBe("demo/-/demo-1.0.0.tgz");
        expect(NpmPackageName.parse("@example%2Fdemo")?.fullName).toBe("@example/demo");
        expect(NpmPackageName.parse("@example/demo")?.tarballPath("1.0.0")).toBe("@example/demo/-/demo-1.0.0.tgz");
        for (const name of ["Demo", ".demo", "_demo", "de mo", "@example", "@example/", "a/b", "@a/b/c", "..", "node_modules", "x".repeat(215)]) {
            expect(NpmPackageName.parse(name)).toBeNull();
        }
    });
});

describe("NpmTarball", () => {
    it("reads the manifest from the package.json at the top of the archive", async () => {
        const tarball: NpmTarball = await NpmTarball.fromBuffer(npmTestPackage.npmTarball({
            name: "@example/demo",
            version: "1.0.0",
            description: "A demo",
        }));
        expect(tarball.path).toBe("@example/demo/-/demo-1.0.0.tgz");
        expect(tarball.manifest.description).toBe("A demo");
    });

    it("refuses an archive without one top-level package.json, or with a manifest npm would refuse", async () => {
        await expect(NpmTarball.fromBuffer(Buffer.from("not gzip"))).rejects.toThrow("invalid_tarball");
        await expect(NpmTarball.fromBuffer(archive({"package/index.js": "x"}))).rejects.toThrow("missing_package_json");
        await expect(NpmTarball.fromBuffer(archive({"package/lib/package.json": "{}"}))).rejects.toThrow("missing_package_json");
        const twice: Buffer = archive({
            "package/package.json": JSON.stringify({
                name: "demo",
                version: "1.0.0",
            }),
            "other/package.json": JSON.stringify({
                name: "evil",
                version: "1.0.0",
            }),
        });
        await expect(NpmTarball.fromBuffer(twice)).rejects.toThrow("invalid_package_json");
        const badName: Buffer = npmTestPackage.npmTarball({
            name: "Demo",
            version: "1.0.0",
        });
        await expect(NpmTarball.fromBuffer(badName)).rejects.toThrow("invalid_package_name");
        const badVersion: Buffer = npmTestPackage.npmTarball({
            name: "demo",
            version: "1.0",
        });
        await expect(NpmTarball.fromBuffer(badVersion)).rejects.toThrow("invalid_version");
    });
});
