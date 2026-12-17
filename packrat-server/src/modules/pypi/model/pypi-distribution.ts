// this represents one downloadable Python file: a wheel or a source archive.
// it checks the archive's own metadata; its bytes live in the blob store. The server never runs uploaded code.

import * as crypto from "node:crypto";
import * as zlib from "node:zlib";
import AdmZip from "adm-zip";
import {Parser, ReadEntry} from "tar";
import {PypiMetadata} from "@/modules/pypi/model/pypi-metadata";
import {PypiProject} from "@/modules/pypi/model/pypi-project";
import {PypiVersion} from "@/modules/pypi/model/pypi-version";

// =====================================================================================================================
export class PypiDistribution {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // keep both upload and archive expansion sizes bounded, including for compressed source archives.
    static readonly MAXIMUM_BYTES: number = 64 * 1024 * 1024;
    private static readonly MAXIMUM_EXPANDED_BYTES: number = 256 * 1024 * 1024;

    // -----------------------------------------------------------------------------------------------------------------
    // reject paths and unsupported archive types before a filename reaches storage.
    static requireFileName(fileName: string): void {
        if (fileName.length > 240 || !/^[A-Za-z0-9_][A-Za-z0-9_.!+-]*\.(?:whl|tar\.gz)$/.test(fileName) || fileName.includes("..")) {
            throw new Error("invalid_distribution_filename");
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read the single metadata file from a wheel without unpacking the archive onto disk.
    private static wheelMetadata(fileName: string, bytes: Buffer): string {
        const archive: AdmZip = new AdmZip(bytes);
        const entries: AdmZip.IZipEntry[] = archive.getEntries();
        const expandedSize: number = entries.reduce((total, entry) => total + entry.header.size, 0);
        if (entries.length > 10000 || expandedSize > PypiDistribution.MAXIMUM_EXPANDED_BYTES) {
            throw new Error("archive_too_large");
        }
        const metadata: AdmZip.IZipEntry[] = entries.filter((entry) => /^[^/]+\.dist-info\/METADATA$/.test(entry.entryName));
        if (metadata.length !== 1) {
            throw new Error("missing_or_duplicate_metadata");
        }
        const entry: AdmZip.IZipEntry = metadata[0];
        if (entry.header.size <= 0 || entry.header.size > PypiMetadata.MAXIMUM_BYTES) {
            throw new Error("invalid_metadata_size");
        }
        const directory: string = entry.entryName.slice(0, -"METADATA".length);
        const expected: string = `${fileName.split("-").slice(0, 2).join("-")}.dist-info/`;
        if (directory !== expected) {
            throw new Error("wheel_metadata_directory_mismatch");
        }
        if (!archive.getEntry(`${directory}WHEEL`) || !archive.getEntry(`${directory}RECORD`)) {
            throw new Error("invalid_wheel");
        }
        return entry.getData().toString("utf8");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read only the top-level PKG-INFO document from a source archive, with limits on expanded data.
    private static async sourceMetadata(fileName: string, bytes: Buffer): Promise<string> {
        const expanded: Buffer = zlib.gunzipSync(bytes, {maxOutputLength: PypiDistribution.MAXIMUM_EXPANDED_BYTES});
        const result: string = await new Promise<string>((resolve, reject) => {
            let metadata: Buffer | null = null;
            let count: number = 0;
            const parser: Parser = new Parser({
                strict: true,
                maxMetaEntrySize: PypiMetadata.MAXIMUM_BYTES,
            });
            parser.on("error", reject);
            parser.on("entry", (entry: ReadEntry): void => {
                count++;
                if (count > 10000) {
                    parser.abort(new Error("archive_too_large"));
                }
                if (/^[^/]+\/PKG-INFO$/.test(entry.path)) {
                    if (metadata !== null || entry.path !== `${fileName.slice(0, -".tar.gz".length)}/PKG-INFO`
                        || entry.type !== "File" || entry.size > PypiMetadata.MAXIMUM_BYTES) {
                        parser.abort(new Error("invalid_source_metadata"));
                    } else {
                        const chunks: Buffer[] = [];
                        // reserve this metadata slot immediately, before another entry can appear.
                        metadata = Buffer.alloc(0);
                        entry.on("data", (chunk: Buffer): void => {chunks.push(chunk);});
                        entry.on("end", (): void => {metadata = Buffer.concat(chunks);});
                    }
                } else {
                    // package code and links are skipped, never extracted or executed.
                    entry.resume();
                }
            });
            parser.on("end", (): void => {
                if (metadata !== null) {
                    resolve(metadata.toString("utf8"));
                } else {
                    reject(new Error("missing_metadata"));
                }
            });
            parser.end(expanded);
        });
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // reject a filename that claims a different project or release from the archive metadata.
    private static checkIdentity(fileName: string, metadata: PypiMetadata): void {
        const match: RegExpMatchArray | null = fileName.endsWith(".whl")
            ? fileName.match(/^([A-Za-z0-9_.]+)-([A-Za-z0-9_.!+]+)-(?:[0-9][A-Za-z0-9_.]*-)?[A-Za-z0-9_.]+-[A-Za-z0-9_.]+-[A-Za-z0-9_.]+\.whl$/)
            : fileName.match(/^(.+)-([^-]+)\.tar\.gz$/);
        if (!match) {
            throw new Error("invalid_distribution_filename");
        }
        const project: PypiProject = new PypiProject(match[1]);
        const version: PypiVersion = new PypiVersion(match[2]);
        if (project.normalizedName !== metadata.project.normalizedName || version.compare(metadata.version) !== 0) {
            throw new Error("package_identity_mismatch");
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // accept a complete upload only after checking its archive, identity, and calculated checksum.
    static async fromUpload(fileName: string, bytes: Buffer): Promise<PypiDistribution> {
        PypiDistribution.requireFileName(fileName);
        if (bytes.length === 0 || bytes.length > PypiDistribution.MAXIMUM_BYTES) {
            throw new Error("invalid_file_size");
        }
        const text: string = fileName.endsWith(".whl")
            ? PypiDistribution.wheelMetadata(fileName, bytes) : await PypiDistribution.sourceMetadata(fileName, bytes);
        const metadata: PypiMetadata = new PypiMetadata(text);
        PypiDistribution.checkIdentity(fileName, metadata);
        const sha256: string = crypto.createHash("sha256").update(bytes).digest("hex");
        return new PypiDistribution(fileName, bytes.length, sha256, metadata, "", "");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a published file, from what the catalog records of it and the metadata read from its archive when it was
    // committed; the metadata is checked again, so a damaged record cannot reach an installer.
    static fromPublished(fileName: string, size: number, sha256: string, metadataText: string, uploadedAt: string, uploadedBy: string): PypiDistribution {
        PypiDistribution.requireFileName(fileName);
        const metadata: PypiMetadata = new PypiMetadata(metadataText);
        PypiDistribution.checkIdentity(fileName, metadata);
        return new PypiDistribution(fileName, size, sha256, metadata, uploadedAt, uploadedBy);
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // filename, byte size, and content checksum describe the original uploaded file.
    readonly fileName: string;
    readonly size: number;
    readonly sha256: string;
    // checked metadata belongs to this particular file; different platform wheels may have different dependencies.
    readonly metadata: PypiMetadata;
    // publication details shown in the browser; empty for a file not yet published.
    readonly uploadedAt: string;
    readonly uploadedBy: string;

    // -----------------------------------------------------------------------------------------------------------------
    // construct only through the upload and published-file readers above.
    private constructor(fileName: string, size: number, sha256: string, metadata: PypiMetadata, uploadedAt: string, uploadedBy: string) {
        this.fileName = fileName;
        this.size = size;
        this.sha256 = sha256;
        this.metadata = metadata;
        this.uploadedAt = uploadedAt;
        this.uploadedBy = uploadedBy;
    }
}
