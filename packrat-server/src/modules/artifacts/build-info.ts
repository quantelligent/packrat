// this represents the build information sent with an artifact upload. It checks the document and creates the list
// of promised files, so upload code can trust their names, sizes, and checksums.

import * as pathSegments from "@/core/namespace/path-segments";
import * as z from "zod";
import {Validation, ValidationIssue} from "@/core/validation/validation";

import {ArtifactDeclarationError, DeclaredArtifact} from "@/modules/artifacts/declared-artifact";

// =====================================================================================================================
export type BuildInfoRecord = z.infer<typeof BuildInfo.schema>;

// =====================================================================================================================
export type BuildInfoOutputRecord = BuildInfoRecord["outputs"][number];

// =====================================================================================================================
export type BuildInfoTools = BuildInfoRecord["tools"];

// =====================================================================================================================
// this error keeps a clear failure code and any related details together, so callers can report the failure without
// reading an unstructured message.
export class BuildInfoValidationError extends Error {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the schema problems found in the document.
    readonly details: ValidationIssue[];

    // -----------------------------------------------------------------------------------------------------------------
    // create the error with its failure code or message and the extra details callers need to report it.
    constructor(details: ValidationIssue[]) {
        super("invalid_build_info");
        this.details = details;
    }
}

// =====================================================================================================================
// this represents the build information sent with an artifact upload.
export class BuildInfo {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // reject misspelled extra fields in upload documents, just as the published JSON schema does.
    static readonly schema = z.strictObject({
        schema: z.literal("packrat.v1.buildinfo"),
        builder: Validation.text(1, 128),
        repo: Validation.text(1, 500),
        commit: Validation.text(7, 128).regex(/^[a-fA-F0-9]+$/),
        tools: z.record(z.string(), Validation.text(1, 64)).refine((tools) => Object.keys(tools).length >= 1).meta({minProperties: 1}),
        outputs: z.array(z.strictObject({
            name: Validation.text(1, 256),
            digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
            size: Validation.nonnegativeInteger,
            mediaType: Validation.text(1, 128)
        })).min(1).max(20),
        builtAt: Validation.dateTime
    });

    // -----------------------------------------------------------------------------------------------------------------
    // validate the saved or uploaded document before checking file names and duplicate declarations.
    static fromJson(value: unknown): BuildInfo {
        const parsed: z.ZodSafeParseResult<BuildInfoRecord> = BuildInfo.schema.safeParse(value);
        if (!parsed.success) {
            throw new BuildInfoValidationError(Validation.issues(parsed.error));
        }
        return new BuildInfo(parsed.data);
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the validated build-info document, written back unchanged when saved.
    private readonly record: BuildInfoRecord;
    // files promised by the build document, including their size and content hash.
    readonly outputs: readonly DeclaredArtifact[];

    // -----------------------------------------------------------------------------------------------------------------
    // keep a private copy of the build document and construct each promised file declaration.
    private constructor(record: BuildInfoRecord) {
        this.record = structuredClone(record);
        const declared: Map<string, DeclaredArtifact> = new Map();
        for (const output of record.outputs) {
            // retain the original failure precedence: filename and duplicate checks precede digest validation
            const safeName: string | null = pathSegments.sanitizeFileName(output.name);
            if (!safeName) {
                throw new ArtifactDeclarationError("invalid_filename");
            }
            if (safeName === "buildinfo.json") {
                throw new ArtifactDeclarationError("reserved_filename");
            }
            if (declared.has(safeName)) {
                throw new ArtifactDeclarationError("duplicate_buildinfo_output");
            }
            const artifact: DeclaredArtifact = new DeclaredArtifact(
                output.name, output.size, output.digest, output.mediaType
            );
            declared.set(artifact.name, artifact);
        }
        this.outputs = Object.freeze(Array.from(declared.values()));
    }

    // -----------------------------------------------------------------------------------------------------------------
    // find the promised file by name, or return null when the build document does not declare it.
    artifact(name: string): DeclaredArtifact | null {
        const result: DeclaredArtifact | null = this.outputs.find((output) => output.name === name) || null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // return a separate plain-data record that can be saved as JSON without exposing the object's private state.
    toJSON(): BuildInfoRecord {
        return structuredClone(this.record);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // return name of the build system or person that produced the package.
    get builder(): string {
        return this.record.builder;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // return source repository URL recorded by the build document.
    get repo(): string {
        return this.record.repo;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // return source-code commit recorded for this build.
    get commit(): string {
        return this.record.commit;
    }
}
