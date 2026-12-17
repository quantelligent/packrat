// this represents the useful information in a Maven POM file. A POM is an XML document describing a package. This
// class reads inherited coordinates and optional publication metadata, and checks that the upload matches the
// requested package.

import * as z from "zod";
import {Validation} from "@/core/validation/validation";

import * as xml2js from "xml2js";
import {MavenCoordinates} from "@/modules/maven/maven-coordinates";
import {MavenPackaging} from "@/modules/maven/maven-packaging";

// =====================================================================================================================
// keep a readable reason with a POM failure, without tying XML parsing to HTTP.
export class MavenPomError extends Error {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // readable reasons describing why the POM was rejected.
    readonly problems: string[];

    // -----------------------------------------------------------------------------------------------------------------
    constructor(problems: string[]) {
        super("invalid_pom");
        this.problems = problems;
    }
}

// =====================================================================================================================
// one dependency declared in a Maven POM; the version and scope are optional in the document.
export type MavenPomDependency = {
    // the Maven group name, such as com.example.
    groupId: string;
    // the Maven artifact name within its group.
    artifactId: string;
    // dependency version declared by the POM, when present.
    version?: string;
    // dependency scope declared by the POM, when present.
    scope?: string;
};

// =====================================================================================================================
export class MavenPom {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // xml2js may return text or repeated elements; the composed schema keeps the existing first-text behavior.
    private static readonly firstArrayItem: z.ZodType<unknown> = z.array(z.unknown()).transform((items) => items[0]);
    private static readonly textOrFirstItem: z.ZodType<unknown> = z.union([z.string(), MavenPom.firstArrayItem]);
    private static readonly trimmedText: z.ZodType<string> = MavenPom.textOrFirstItem.pipe(z.string().transform((value) => value.trim()));
    private static readonly textSchema: z.ZodType<string> = MavenPom.trimmedText.catch("");
    private static readonly parentSchema = z.object({
        groupId: MavenPom.textSchema,
        version: MavenPom.textSchema
    });
    private static readonly licenseSchema = z.object({
        name: MavenPom.textSchema,
    });
    // a single license arrives as one element, several as an array; malformed entries become an empty list.
    private static readonly licenseEntrySchema: z.ZodType<unknown> = z.union([MavenPom.licenseSchema, z.array(MavenPom.licenseSchema)]);
    private static readonly licensesSchema = z.object({
        license: MavenPom.licenseEntrySchema.catch([]),
    }).catch({
        license: [],
    });
    private static readonly scmSchema = z.object({
        url: MavenPom.textSchema,
    }).catch({
        url: "",
    });
    private static readonly dependencySchema = z.object({
        groupId: MavenPom.textSchema,
        artifactId: MavenPom.textSchema,
        version: MavenPom.textSchema,
        scope: MavenPom.textSchema,
    });
    // a single dependency arrives as one element, several as an array; malformed entries become an empty list.
    private static readonly dependencyEntrySchema: z.ZodType<unknown> = z.union([MavenPom.dependencySchema, z.array(MavenPom.dependencySchema)]);
    private static readonly dependenciesSchema = z.object({
        dependency: MavenPom.dependencyEntrySchema.catch([]),
    }).catch({
        dependency: [],
    });
    private static readonly projectSchema = z.object({
        modelVersion: MavenPom.textSchema,
        groupId: MavenPom.textSchema,
        artifactId: MavenPom.textSchema,
        version: MavenPom.textSchema,
        packaging: MavenPom.textSchema,
        name: MavenPom.textSchema,
        description: MavenPom.textSchema,
        url: MavenPom.textSchema,
        licenses: MavenPom.licensesSchema,
        scm: MavenPom.scmSchema,
        dependencies: MavenPom.dependenciesSchema,
        parent: MavenPom.parentSchema.catch({
            groupId: "",
            version: "",
        }),
    });
    private static readonly documentSchema = z.object({
        project: MavenPom.projectSchema
    });

    // -----------------------------------------------------------------------------------------------------------------
    // read the license names from the checked licenses element, skipping entries without a name.
    private static licenseNames(licenses: z.infer<typeof MavenPom.licensesSchema>): string[] {
        const entries: Array<z.infer<typeof MavenPom.licenseSchema>> = Array.isArray(licenses.license) ? licenses.license : [licenses.license];
        const result: string[] = entries.map((entry) => entry.name).filter((name) => name.length > 0);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read the declared dependencies from the checked dependencies element, skipping incomplete entries.
    private static dependencyList(dependencies: z.infer<typeof MavenPom.dependenciesSchema>): MavenPomDependency[] {
        const result: MavenPomDependency[] = [];
        const entries: Array<z.infer<typeof MavenPom.dependencySchema>> = Array.isArray(dependencies.dependency) ? dependencies.dependency : [dependencies.dependency];
        for (const entry of entries) {
            if (entry.groupId && entry.artifactId) {
                result.push({
                    groupId: entry.groupId,
                    artifactId: entry.artifactId,
                    ...(entry.version ? {version: entry.version} : {}),
                    ...(entry.scope ? {scope: entry.scope} : {}),
                });
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // parse the POM XML, use parent coordinates when necessary, and construct the package description.
    static async fromXml(rawXml: string): Promise<MavenPom> {
        const parsed: unknown = await new Promise<unknown>((resolve, reject) => {
            xml2js.parseString(
                rawXml,
                {
                    explicitArray: false,
                    trim: true,
                },
                (error: Error | null, value: unknown) => {
                    if (error) {
                        reject(error);
                    } else {
                        resolve(value);
                    }
                },
            );
        });

        const document: z.infer<typeof MavenPom.documentSchema> = Validation.parse(MavenPom.documentSchema, parsed, "invalid_pom");
        const project: z.infer<typeof MavenPom.projectSchema> = document.project;
        const groupId: string = project.groupId || project.parent.groupId;
        const artifactId: string = project.artifactId;
        const version: string = project.version || project.parent.version;
        const packaging: string = project.packaging || "jar";
        const modelVersion: string = project.modelVersion;

        const fields: Map<string, string> = new Map([["modelVersion", modelVersion], ["groupId", groupId], ["artifactId", artifactId], ["version", version], ["packaging", packaging]]);
        const problems: string[] = [];
        for (const [field, value] of fields) {
            if (!value) {
                problems.push(`The POM is missing ${field}.`);
            }
            else if (/\$\{[^}]*\}/.test(value)) {
                problems.push(`The POM ${field} still contains ${value}. Resolve project properties before uploading, for example with the flatten plugin.`);
            }
        }
        if (problems.length) {
            throw new MavenPomError(problems);
        }

        const result: MavenPom = new MavenPom(
            modelVersion, new MavenCoordinates(groupId, artifactId, version), packaging,
            project.name || undefined, project.description || undefined, project.url || undefined, project.scm.url || undefined,
            MavenPom.licenseNames(project.licenses), MavenPom.dependencyList(project.dependencies)
        );
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // POM model version declared by the Maven XML document.
    readonly modelVersion: string;
    // the group, artifact, and version that identify a Maven package.
    readonly coordinates: MavenCoordinates;
    // Maven package kind, such as jar, pom, or zip.
    readonly packaging: string;
    // the project name the POM declares, when it declares one.
    readonly name?: string;
    // the project description the POM declares, when it declares one.
    readonly description?: string;
    // browser URL of the package's project page declared by the POM.
    readonly url?: string;
    // source-control URL declared by the POM's scm element.
    readonly scmUrl?: string;
    // license names declared by the POM.
    readonly licenses: string[];
    // dependencies declared by the POM.
    readonly dependencies: MavenPomDependency[];

    // -----------------------------------------------------------------------------------------------------------------
    // keep the supplied model version, coordinates, packaging, and publication metadata together for this pom.
    constructor(
        modelVersion: string,
        coordinates: MavenCoordinates,
        packaging: string,
        name?: string,
        description?: string,
        url?: string,
        scmUrl?: string,
        licenses: string[] = [],
        dependencies: MavenPomDependency[] = []
    ) {
        if (!modelVersion || !packaging) {
            throw new Error("invalid_pom");
        }
        this.modelVersion = modelVersion;
        this.coordinates = coordinates;
        this.packaging = packaging;
        this.name = name;
        this.description = description;
        this.url = url;
        this.scmUrl = scmUrl;
        this.licenses = licenses;
        this.dependencies = dependencies;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // compare the published identity with the native upload URL and report every mismatch together.
    problems(coordinates: MavenCoordinates, packaging: string): string[] {
        const result: string[] = [];
        if (this.modelVersion !== "4.0.0") {
            result.push(`The POM modelVersion is ${this.modelVersion}; PackRat requires 4.0.0.`);
        }
        if (!this.coordinates.isSameAs(coordinates)) {
            result.push(`The POM declares ${this.coordinates.toString()}, but the upload URL identifies ${coordinates.toString()}.`);
        }
        if (this.packaging !== packaging) {
            result.push(`The POM packaging is ${this.packaging}; this upload requires ${packaging}.`);
        }
        else if (!MavenPackaging.isSupported(packaging)) {
            result.push(MavenPackaging.unsupportedProblem(packaging));
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // check that this POM describes the expected coordinates and packaging.
    doesMatch(coordinates: MavenCoordinates, packaging: string): boolean {
        const result: boolean = this.problems(coordinates, packaging).length === 0;
        return result;
    }
}
