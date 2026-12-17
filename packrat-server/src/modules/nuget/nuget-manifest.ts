// this represents the Nuspec XML document inside a NuGet package. It reads package information and builds a
// manifest from an artifact transaction for publication.

import * as z from "zod";

import * as xml2js from "xml2js";

// =====================================================================================================================
// one dependency declared in a Nuspec dependencies group.
export type NugetDependency = {
    // package identifier supplied to catalog or download operations.
    id: string;
    // version range declared for the dependency, or null when the entry carries none.
    version: string | null;
};

// =====================================================================================================================
// the dependencies declared for one target framework, or the ungrouped dependencies when no groups exist.
export type NugetDependencyGroup = {
    // target framework moniker of the group, or null for ungrouped dependencies.
    targetFramework: string | null;
    // dependencies declared inside this group.
    dependencies: NugetDependency[];
};

// =====================================================================================================================
// this represents the Nuspec XML document inside a NuGet package.
export class NugetManifest {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the license element carries its expression as text, with attributes such as type stored beside it.
    private static readonly licenseSchema = z.union([
        z.string(),
        z.looseObject({_: z.string()}).transform((value) => value._),
    ]);
    private static readonly metadataSchema = z.object({
        id: z.string().min(1),
        version: z.string().min(1),
        description: z.string().optional().catch(undefined),
        authors: z.string().optional().catch(undefined),
        releaseNotes: z.string().optional().catch(undefined),
        summary: z.string().optional().catch(undefined),
        tags: z.string().optional().catch(undefined),
        projectUrl: z.string().optional().catch(undefined),
        license: NugetManifest.licenseSchema.optional().catch(undefined),
        licenseUrl: z.string().optional().catch(undefined),
        dependencies: z.unknown().optional(),
    });
    private static readonly documentSchema = z.object({
        package: z.object({
            metadata: NugetManifest.metadataSchema,
        }),
    });

    // -----------------------------------------------------------------------------------------------------------------
    // check whether a loosely parsed XML node is an object with named children or attributes.
    private static isRecord(value: unknown): value is Record<string, unknown> {
        return typeof value === "object" && value !== null && !Array.isArray(value);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read dependency entries from a loosely parsed node list, skipping entries without an id.
    private static parseDependencyList(value: unknown): NugetDependency[] {
        const result: NugetDependency[] = [];
        const entries: unknown[] = Array.isArray(value) ? value : value === undefined ? [] : [value];
        for (const entry of entries) {
            if (NugetManifest.isRecord(entry) && NugetManifest.isRecord(entry.$) && typeof entry.$.id === "string" && entry.$.id) {
                result.push({
                    id: entry.$.id,
                    version: typeof entry.$.version === "string" ? entry.$.version : null,
                });
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read the dependencies element, keeping the target framework of each group and tolerating malformed nodes.
    private static parseDependencies(value: unknown): NugetDependencyGroup[] {
        const result: NugetDependencyGroup[] = [];
        if (NugetManifest.isRecord(value)) {
            const direct: NugetDependency[] = NugetManifest.parseDependencyList(value.dependency);
            if (direct.length > 0) {
                result.push({
                    targetFramework: null,
                    dependencies: direct,
                });
            }
            const groupEntries: unknown[] = Array.isArray(value.group) ? value.group : value.group === undefined ? [] : [value.group];
            for (const groupEntry of groupEntries) {
                if (NugetManifest.isRecord(groupEntry)) {
                    const dependencies: NugetDependency[] = NugetManifest.parseDependencyList(groupEntry.dependency);
                    const targetFramework: string | null = NugetManifest.isRecord(groupEntry.$) && typeof groupEntry.$.targetFramework === "string"
                        ? groupEntry.$.targetFramework
                        : null;
                    if (dependencies.length > 0) {
                        result.push({
                            targetFramework,
                            dependencies,
                        });
                    }
                }
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // use only checked metadata fields; unsupported optional XML elements remain ignored.
    private static parseMetadata(value: unknown): NugetManifest | null {
        let result: NugetManifest | null = null;
        const parsed: z.ZodSafeParseResult<z.infer<typeof NugetManifest.documentSchema>> = NugetManifest.documentSchema.safeParse(value);
        if (parsed.success) {
            const metadata: z.infer<typeof NugetManifest.metadataSchema> = parsed.data.package.metadata;
            const license: string | undefined = metadata.license || metadata.licenseUrl || undefined;
            result = new NugetManifest(metadata.id, metadata.version, metadata.description, metadata.authors,
                metadata.releaseNotes, metadata.summary, metadata.tags, metadata.projectUrl, license,
                NugetManifest.parseDependencies(metadata.dependencies));
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // parse the Nuspec XML and return checked package fields, or null if required fields are missing.
    static fromXml(xml: string): NugetManifest | null {
        let result: NugetManifest | null = null;
        xml2js.parseString(xml, {explicitArray: false}, (error: Error | null, parsed: unknown) => {
            if (!error) {
                result = NugetManifest.parseMetadata(parsed);
            }
        });
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the package id, such as Newtonsoft.Json.
    readonly id: string;
    // the package version.
    readonly version: string;
    // the package description from the Nuspec.
    readonly description?: string;
    // package author text stored in the NuGet manifest.
    readonly authors?: string;
    // notes about the package release, often containing its source commit.
    readonly releaseNotes?: string;
    // short package description or compact report of related values.
    readonly summary?: string;
    // searchable package labels stored in the NuGet manifest.
    readonly tags?: string;
    // browser URL of the package's source project.
    readonly projectUrl?: string;
    // license expression or URL declared by the package, when the Nuspec carries one.
    readonly license?: string;
    // dependencies declared by the package, grouped by target framework.
    readonly dependencyGroups: NugetDependencyGroup[];

    // -----------------------------------------------------------------------------------------------------------------
    constructor(id: string, version: string, description?: string, authors?: string,
        releaseNotes?: string, summary?: string, tags?: string, projectUrl?: string,
        license?: string, dependencyGroups: NugetDependencyGroup[] = []) {
        this.id = id;
        this.version = version;
        this.description = description;
        this.authors = authors;
        this.releaseNotes = releaseNotes;
        this.summary = summary;
        this.tags = tags;
        this.projectUrl = projectUrl;
        this.license = license;
        this.dependencyGroups = dependencyGroups;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // write the Nuspec XML used when a new NuGet archive is created.
    toXml(): string {
        const result: string = `<?xml version="1.0"?>
<package>
  <metadata>
    <id>${this.id}</id>
    <version>${this.version}</version>
    <authors>${this.authors || "packrat"}</authors>
    <description>${this.description || ""}</description>
    ${this.projectUrl ? `<projectUrl>${this.projectUrl}</projectUrl>` : ""}
    ${this.releaseNotes ? `<releaseNotes>${this.releaseNotes}</releaseNotes>` : ""}
  </metadata>
</package>`;
        return result;
    }
}
