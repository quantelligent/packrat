// this builds npm packages for tests: a tarball laid out as npm pack lays it out, under package/, and the document npm
// publish sends for it.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as tar from "tar";

// =====================================================================================================================
// what a test package declares in its package.json.
export type NpmTestManifest = {
    name: string;
    version: string;
    description?: string;
    dependencies?: Record<string, string>;
};

// =====================================================================================================================
// the document npm publish sends: one version and its tarball.
export type NpmTestPublishDocument = {
    _id: string;
    name: string;
    "dist-tags": {
        latest: string;
    };
    // the published version's manifest, by version.
    versions: Record<string, NpmTestManifest & {
        _id: string;
        dist: {
            integrity: string;
            shasum: string;
            tarball: string;
        };
    }>;
    // the tarball, by file name.
    _attachments: Record<string, {
        content_type: string;
        data: string;
        length: number;
    }>;
};

// =====================================================================================================================
// the tarball of a package with the given package.json and an index.js, packed as npm pack does.
export function npmTarball(manifest: NpmTestManifest, packageJson: string = JSON.stringify(manifest)): Buffer {
    let result: Buffer;
    const root: string = fs.mkdtempSync(path.join(os.tmpdir(), "packrat-npm-package-"));
    try {
        fs.mkdirSync(path.join(root, "package"));
        fs.writeFileSync(path.join(root, "package", "package.json"), packageJson);
        fs.writeFileSync(path.join(root, "package", "index.js"), `module.exports = ${JSON.stringify(manifest.version)};\n`);
        const file: string = path.join(root, "package.tgz");
        tar.create(
            {
                gzip: true,
                cwd: root,
                file,
                sync: true,
                portable: true,
            },
            ["package"],
        );
        result = fs.readFileSync(file);
    }
    finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
    return result;
}

// =====================================================================================================================
// the document npm publish sends for a tarball: its manifest with the hashes the client computes, and the tarball as a
// base64 attachment.
export function publishDocument(manifest: NpmTestManifest, tarball: Buffer = npmTarball(manifest)): NpmTestPublishDocument {
    const baseName: string = manifest.name.split("/").pop()!;
    const fileName: string = `${baseName}-${manifest.version}.tgz`;
    const result: NpmTestPublishDocument = {
        _id: manifest.name,
        name: manifest.name,
        "dist-tags": {
            latest: manifest.version,
        },
        versions: {
            [manifest.version]: {
                ...manifest,
                _id: `${manifest.name}@${manifest.version}`,
                dist: {
                    integrity: `sha512-${crypto.createHash("sha512").update(tarball).digest("base64")}`,
                    shasum: crypto.createHash("sha1").update(tarball).digest("hex"),
                    tarball: `http://localhost/npm/main/${manifest.name}/-/${fileName}`,
                },
            },
        },
        _attachments: {
            [fileName]: {
                content_type: "application/octet-stream",
                data: tarball.toString("base64"),
                length: tarball.length,
            },
        },
    };
    return result;
}
