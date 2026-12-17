// this is a published npm tarball and the manifest read from it. The manifest is the package.json at the top of the
// archive, so what the registry says about a version always comes from the bytes that were published, never from what
// a client claimed beside them. Archives are read with limits and nothing in them is extracted or run.
import * as zlib from "node:zlib";
import * as z from "zod";
import {Parser, ReadEntry} from "tar";
import {NpmPackageName} from "@/modules/npm/npm-package-name";
import {NpmVersion} from "@/modules/npm/npm-version";

// =====================================================================================================================
// the package.json of a version: a name and a version, and whatever else the package declares, kept as written.
export const NpmManifestSchema = z.looseObject({
    name: z.string(),
    version: z.string(),
    description: z.string().optional(),
});
export type NpmManifest = z.infer<typeof NpmManifestSchema>;

// =====================================================================================================================
export class NpmTarball {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the most an archive may expand to.
    private static readonly MAXIMUM_EXPANDED_BYTES: number = 512 * 1024 * 1024;
    // the largest package.json read.
    private static readonly MAXIMUM_MANIFEST_BYTES: number = 1024 * 1024;
    // the most entries an archive may hold.
    private static readonly MAXIMUM_ENTRY_COUNT: number = 100000;

    // -----------------------------------------------------------------------------------------------------------------
    // read a tarball and its manifest; an archive that is not a tarball, has no single top-level package.json, or
    // whose name or version npm would not accept, is refused with the reason.
    static async fromBuffer(bytes: Buffer): Promise<NpmTarball> {
        const text: string = await NpmTarball.manifestText(bytes);
        let json: unknown;
        try {
            json = JSON.parse(text);
        }
        catch {
            throw new Error("invalid_package_json");
        }
        const parsed: z.ZodSafeParseResult<NpmManifest> = NpmManifestSchema.safeParse(json);
        if (!parsed.success) {
            throw new Error("invalid_package_json");
        }
        const manifest: NpmManifest = parsed.data;
        const name: NpmPackageName | null = NpmPackageName.parse(manifest.name);
        if (name === null) {
            throw new Error("invalid_package_name");
        }
        // a name is written in the manifest exactly as npm names the package, never in an encoded form.
        if (name.fullName !== manifest.name) {
            throw new Error("invalid_package_name");
        }
        const version: NpmVersion = new NpmVersion(manifest.version);
        if (!version.isValid) {
            throw new Error("invalid_version");
        }
        const result: NpmTarball = new NpmTarball(name, version, manifest, bytes);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the text of the one package.json directly inside the archive's top folder, which npm pack calls package/.
    private static async manifestText(bytes: Buffer): Promise<string> {
        let expanded: Buffer;
        try {
            expanded = zlib.gunzipSync(bytes, {maxOutputLength: NpmTarball.MAXIMUM_EXPANDED_BYTES});
        }
        catch {
            throw new Error("invalid_tarball");
        }
        const result: string = await new Promise<string>((resolve, reject) => {
            let manifest: Buffer | null = null;
            let count: number = 0;
            // why the archive was refused while it was read, reported instead of the parser's own error.
            let refusal: string | null = null;
            const parser: Parser = new Parser({
                strict: true,
                maxMetaEntrySize: NpmTarball.MAXIMUM_MANIFEST_BYTES,
            });
            const refuse: (reason: string) => void = (reason: string): void => {
                refusal = reason;
                parser.abort(new Error(reason));
            };
            parser.on("error", () => reject(new Error(refusal ?? "invalid_tarball")));
            parser.on("entry", (entry: ReadEntry): void => {
                count++;
                if (count > NpmTarball.MAXIMUM_ENTRY_COUNT) {
                    refuse("tarball_too_large");
                }
                const isTopManifest: boolean = /^[^/]+\/package\.json$/.test(entry.path);
                if (isTopManifest) {
                    const isReadable: boolean = manifest === null && entry.type === "File" && entry.size <= NpmTarball.MAXIMUM_MANIFEST_BYTES;
                    if (isReadable) {
                        const chunks: Buffer[] = [];
                        // reserve the slot at once, so a second package.json is refused even before this one is read.
                        manifest = Buffer.alloc(0);
                        entry.on("data", (chunk: Buffer): void => {
                            chunks.push(chunk);
                        });
                        entry.on("end", (): void => {
                            manifest = Buffer.concat(chunks);
                        });
                    }
                    else {
                        refuse("invalid_package_json");
                    }
                }
                else {
                    entry.resume();
                }
            });
            parser.on("end", (): void => {
                if (manifest !== null) {
                    resolve(manifest.toString("utf8"));
                }
                else {
                    reject(new Error("missing_package_json"));
                }
            });
            parser.end(expanded);
        });
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the package the tarball belongs to.
    readonly packageName: NpmPackageName;
    // the version it is.
    readonly version: NpmVersion;
    // its package.json.
    readonly manifest: NpmManifest;
    // the archive's bytes.
    readonly bytes: Buffer;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(packageName: NpmPackageName, version: NpmVersion, manifest: NpmManifest, bytes: Buffer) {
        this.packageName = packageName;
        this.version = version;
        this.manifest = manifest;
        this.bytes = bytes;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // where the tarball is written under the npm mount.
    get path(): string {
        return this.packageName.tarballPath(this.version.text);
    }
}
