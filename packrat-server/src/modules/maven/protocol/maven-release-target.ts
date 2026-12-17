// this turns a release URL into a named request target. It distinguishes generated metadata from stored files and
// rejects paths that do not describe a safe Maven release request.

import {MavenCoordinates} from "@/modules/maven/maven-coordinates";

import {MavenRequestPath} from "@/modules/maven/protocol/maven-request-path";

// =====================================================================================================================
// this turns a release URL into a named request target.
export abstract class MavenReleaseTarget {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the one extra filename a version directory accepts besides the artifact-prefixed files.
    private static readonly README_FILE_NAME: string = "README.md";

    // -----------------------------------------------------------------------------------------------------------------
    // whether a file name is safe to publish as one file of a release folder.
    static isValidFileName(value: string): boolean {
        const isNamed: boolean = value.length > 0 && value !== "." && value !== "..";
        const hasForbiddenCharacter: boolean = /[<>:"/\\|?*\u0000-\u001F\u007F]/.test(value);
        const doesEndBadly: boolean = /[. ]$/.test(value);
        const result: boolean = isNamed && !hasForbiddenCharacter && !doesEndBadly;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // accept the supported SHA-1 or MD5 sidecar suffix and return null when none is requested.
    private static parseChecksumAlgorithm(value: string | undefined): "sha1" | "md5" | null {
        let result: "sha1" | "md5" | null;

        if (value === "sha1" || value === "md5") {
            result = value;
        }
        else {
            result = null;
        }

        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read group and artifact names from a release metadata path and reject unsafe parts.
    private static parseReleaseMetadataPath(
        segments: string[],
        checksum: "sha1" | "md5" | null
    ): ReleaseMetadataTarget | null {
        let result: ReleaseMetadataTarget | null;
        const artifactId: string = segments[segments.length - 2];
        const groupSegments: string[] = segments.slice(0, -2);
        const isEveryGroupPartValid: boolean = groupSegments.every((segment) => MavenCoordinates.isValidPart(segment));
        const hasValidCoordinates: boolean = !!artifactId
            && groupSegments.length > 0
            && MavenCoordinates.isValidPart(artifactId)
            && isEveryGroupPartValid;

        if (hasValidCoordinates) {
            result = new ReleaseMetadataTarget(groupSegments.join("."), artifactId, checksum);
        }
        else {
            result = null;
        }

        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // check that the filename starts with the expected artifact/version prefix and a valid separator.
    private static hasValidFileNameShape(fileName: string, prefix: string): boolean {
        let result: boolean;

        if (fileName.startsWith(prefix)) {
            const nextChar: string = fileName.charAt(prefix.length);
            result = nextChar === "." || nextChar === "-";
        }
        else {
            result = false;
        }

        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // validate a release file path and create its typed target, or return null for an unsupported shape.
    private static parseReleaseFilePath(segments: string[], fileName: string): ReleaseFileTarget | null {
        let result: ReleaseFileTarget | null;

        if (segments.length >= 4) {
            const version: string = segments[segments.length - 2];
            const artifactId: string = segments[segments.length - 3];
            const groupSegments: string[] = segments.slice(0, -3);
            const isEveryGroupPartValid: boolean = groupSegments.every((segment) => MavenCoordinates.isValidPart(segment));
            const hasValidCoordinates: boolean = !!artifactId
                && !!version
                && groupSegments.length > 0
                && MavenCoordinates.isValidPart(artifactId)
                && MavenCoordinates.isReleaseVersion(version)
                && isEveryGroupPartValid;

            if (hasValidCoordinates) {
                // the published README keeps its exact name; its checksum sidecars follow the usual suffix rule.
                const baseName: string = fileName.replace(/\.(sha1|md5)$/, "");
                const doesMatchShape: boolean = MavenReleaseTarget.isValidFileName(fileName) && (
                    MavenReleaseTarget.hasValidFileNameShape(fileName, `${artifactId}-${version}`)
                    || MavenReleaseTarget.hasValidFileNameShape(fileName, `${artifactId}-bom-${version}`)
                    || baseName === MavenReleaseTarget.README_FILE_NAME
                );

                if (doesMatchShape) {
                    result = new ReleaseFileTarget(groupSegments.join("."), artifactId, version, fileName);
                }
                else {
                    result = null;
                }
            }
            else {
                result = null;
            }
        }
        else {
            result = null;
        }

        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // distinguish release metadata from stored files and validate the path before returning a target.
    static parse(relativePath: string): ReleaseTarget | null {
        let result: ReleaseTarget | null;

        const segments: string[] = new MavenRequestPath(relativePath).segments;
        if (segments.length >= 3) {
            const fileName: string = segments[segments.length - 1];
            const metadataMatch: RegExpMatchArray | null = fileName.match(/^maven-metadata\.xml(?:\.(sha1|md5))?$/);

            if (metadataMatch) {
                const checksum: "sha1" | "md5" | null = MavenReleaseTarget.parseChecksumAlgorithm(metadataMatch[1]);
                result = MavenReleaseTarget.parseReleaseMetadataPath(segments, checksum);
            }
            else {
                result = MavenReleaseTarget.parseReleaseFilePath(segments, fileName);
            }
        }
        else {
            result = null;
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // name why an upload path was not accepted: a -SNAPSHOT version directory means a snapshot deploy, which this
    // server does not take, and anything else is an invalid path.
    static rejectionCode(relativePath: string): "snapshots_not_supported" | "invalid_maven_path" {
        const segments: string[] = new MavenRequestPath(relativePath).segments;
        const versionSegment: string = segments.length >= 2 ? segments[segments.length - 2] : "";
        const result: "snapshots_not_supported" | "invalid_maven_path" = versionSegment.endsWith("-SNAPSHOT")
            ? "snapshots_not_supported"
            : "invalid_maven_path";
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the Maven group name, such as com.example; dots become directories in storage.
    abstract readonly groupId: string;
    // the Maven artifact name within its group.
    abstract readonly artifactId: string;
}

// =====================================================================================================================
// this is a checked request for release version metadata and its optional checksum.
export class ReleaseMetadataTarget extends MavenReleaseTarget {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // marks this target as a metadata request.
    readonly kind: "metadata" = "metadata";

    // Maven group name, such as com.example; dots become directories in storage.
    readonly groupId: string;
    // Maven artifact name within its group.
    readonly artifactId: string;
    // the checksum sidecar requested (.sha1 or .md5), or null for the file itself.
    readonly checksum: "sha1" | "md5" | null;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(groupId: string, artifactId: string, checksum: "sha1" | "md5" | null) {
        super();
        this.groupId = groupId;
        this.artifactId = artifactId;
        this.checksum = checksum;
    }
}

// =====================================================================================================================
// this is a checked request for one stored release file.
export class ReleaseFileTarget extends MavenReleaseTarget {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // marks this target as a file request.
    readonly kind: "file" = "file";

    // Maven group name, such as com.example; dots become directories in storage.
    readonly groupId: string;
    // Maven artifact name within its group.
    readonly artifactId: string;
    // the version directory the file is in.
    readonly version: string;
    // name of one file inside the package or staging directory.
    readonly fileName: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(groupId: string, artifactId: string, version: string, fileName: string) {
        super();
        this.groupId = groupId;
        this.artifactId = artifactId;
        this.version = version;
        this.fileName = fileName;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // return the package identity, kept together for matching and storage lookup.
    get coordinate(): MavenCoordinates {
        return new MavenCoordinates(this.groupId, this.artifactId, this.version);
    }
}

// =====================================================================================================================
// what a release repository path names: a metadata file or an artifact file.
export type ReleaseTarget = ReleaseMetadataTarget | ReleaseFileTarget;
