// this represents a NuGet archive and its manifest. An archive that was just pushed or built holds its bytes; one the
// catalog has published holds its catalog record and its Nuspec text, which the module keeps when the archive is
// committed, so listings never open archives and the bytes are read from the blob store only for a download.

import AdmZip from "adm-zip";
import {NugetManifest} from "@/modules/nuget/nuget-manifest";
import {NugetVersion} from "@/modules/nuget/nuget-version";
import type {PublishedFile} from "@/core/catalog/catalog-reader";

// =====================================================================================================================
// one file placed inside a newly built archive, under its name.
export type NugetArchiveEntry = {
    // file name inside the archive.
    name: string;
    // the file's bytes.
    buffer: Buffer;
};

// =====================================================================================================================
// this represents a NuGet archive and its manifest.
export class NugetPackage {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // the Nuspec text inside archive bytes, or null when the archive is unreadable or has none.
    private static nuspecOf(bytes: Buffer): string | null {
        let result: string | null = null;
        try {
            const zip: AdmZip = new AdmZip(bytes);
            const entry: AdmZip.IZipEntry | undefined = zip.getEntries().find((item) => item.entryName.endsWith(".nuspec"));
            result = entry ? entry.getData().toString("utf8") : null;
        }
        catch {
            // unparseable bytes are reported to the caller as an absent package
            result = null;
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read the manifest from archive bytes supplied by an upload and keep the bytes for later storage; null when the
    // bytes are not an archive with a readable Nuspec and a valid version.
    static fromBuffer(bytes: Buffer): NugetPackage | null {
        let result: NugetPackage | null = null;
        const nuspec: string | null = NugetPackage.nuspecOf(bytes);
        const manifest: NugetManifest | null = nuspec !== null ? NugetManifest.fromXml(nuspec) : null;
        const isUsable: boolean = manifest !== null && new NugetVersion(manifest.version).isValid;
        if (isUsable) {
            result = new NugetPackage(manifest!, nuspec!, bytes, null);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build a NuGet ZIP containing the generated Nuspec document and all supplied files.
    static create(manifest: NugetManifest, files: NugetArchiveEntry[]): NugetPackage {
        const nuspec: string = manifest.toXml();
        const zip: AdmZip = new AdmZip();
        zip.addFile(`${manifest.id}.nuspec`, Buffer.from(nuspec, "utf8"));
        for (const file of files) {
            zip.addFile(file.name, file.buffer);
        }
        const result: NugetPackage = new NugetPackage(manifest, nuspec, zip.toBuffer(), null);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a published archive, from its catalog record and the Nuspec text kept for it.
    static fromPublished(nuspec: string, file: PublishedFile): NugetPackage {
        const manifest: NugetManifest | null = NugetManifest.fromXml(nuspec);
        if (manifest === null) {
            throw new Error(`invalid_published_nuspec: ${file.path}`);
        }
        const result: NugetPackage = new NugetPackage(manifest, nuspec, null, file);
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // Nuspec document describing the NuGet package contents and identity.
    readonly manifest: NugetManifest;
    // the Nuspec text exactly as the archive holds it.
    readonly nuspec: string;
    // the bytes of an archive that was pushed or built, or null for a published one.
    private readonly archive: Buffer | null;
    // the catalog's record of a published archive, or null for one not yet published.
    readonly published: PublishedFile | null;

    // -----------------------------------------------------------------------------------------------------------------
    // keep the manifest with either the archive bytes or the archive's catalog record.
    private constructor(manifest: NugetManifest, nuspec: string, archive: Buffer | null, published: PublishedFile | null) {
        this.manifest = manifest;
        this.nuspec = nuspec;
        this.archive = archive;
        this.published = published;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the lower-cased package id, which names the package in the catalog and in URLs.
    get key(): string {
        return this.manifest.id.toLowerCase();
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the normalized, lower-cased version, which names the version in the catalog and in URLs.
    get versionKey(): string {
        return new NugetVersion(this.manifest.version).key;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the archive's file name, as the flat container serves it.
    get fileName(): string {
        return `${this.key}.${this.versionKey}.nupkg`;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // where the archive is written beneath the NuGet mount: its package and version, then its file name.
    get archivePath(): string {
        return `${this.key}/${this.versionKey}/${this.fileName}`;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the archive's size in bytes.
    get size(): number {
        let result: number;
        if (this.published !== null) {
            result = this.published.size;
        }
        else {
            result = this.toBuffer().length;
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // when the archive was published, as an ISO time; empty for one not yet published.
    get publishedAt(): string {
        return this.published !== null ? this.published.publishedAt.toISOString() : "";
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the bytes of an archive that was pushed or built; a published archive's bytes are read through the repository.
    toBuffer(): Buffer {
        if (this.archive === null) {
            throw new Error("nuget_archive_not_loaded");
        }
        return Buffer.from(this.archive);
    }
}
