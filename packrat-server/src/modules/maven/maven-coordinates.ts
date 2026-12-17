// =====================================================================================================================
// this is the identity of one Maven package: group, artifact name, and version. It keeps these values together and
// checks them before they are used in paths or package comparisons.
// an artifact identity has no version and does not point to a folder.
export type MavenArtifactCoordinate = {
    groupId: string;
    artifactId: string;
};

// =====================================================================================================================
export class MavenCoordinates {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // text that identifies a Maven snapshot version, which this server does not publish.
    static readonly SNAPSHOT_SUFFIX: "-SNAPSHOT" = "-SNAPSHOT";

    // -----------------------------------------------------------------------------------------------------------------
    // check that one Maven path component contains allowed characters and never names a hidden or dot directory.
    static isValidPart(value: string): boolean {
        const result: boolean = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(value);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // split a Maven group on dots and reject empty or invalid group parts.
    private static groupSegments(groupId: string): string[] | null {
        const segments: string[] = groupId.split(".");
        const hasSegments: boolean = segments.length > 0;
        const isEveryPartValid: boolean = segments.every((segment) => MavenCoordinates.isValidPart(segment));
        const result: string[] | null = hasSegments && isEveryPartValid ? segments : null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // check that the Maven group can be split into safe nonempty path components.
    static isValidGroupId(groupId: string): boolean {
        const result: boolean = MavenCoordinates.groupSegments(groupId) !== null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // check that the version is safe and does not end with the snapshot suffix.
    static isReleaseVersion(version: string): boolean {
        const result: boolean = MavenCoordinates.isValidPart(version)
            && !version.endsWith(MavenCoordinates.SNAPSHOT_SUFFIX);
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // Maven group name, such as com.example; stored as one directory whose name is the full group id.
    readonly groupId: string;
    // Maven artifact name within its group.
    readonly artifactId: string;
    // the version, such as 1.2.0.
    readonly version: string;

    // -----------------------------------------------------------------------------------------------------------------
    // reject unsafe group, artifact, or version values before storing the package identity.
    constructor(groupId: string, artifactId: string, version: string) {
        if (!MavenCoordinates.isValidGroupId(groupId)
            || !MavenCoordinates.isValidPart(artifactId)
            || !MavenCoordinates.isValidPart(version)) {
            throw new Error("invalid_coordinates");
        }
        this.groupId = groupId;
        this.artifactId = artifactId;
        this.version = version;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // report whether this coordinate describes a release version.
    isRelease(): boolean {
        return MavenCoordinates.isReleaseVersion(this.version);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // compare all three coordinate fields to decide whether both objects identify the same package.
    isSameAs(other: MavenCoordinates): boolean {
        const result: boolean = other.groupId === this.groupId && other.artifactId === this.artifactId && other.version === this.version;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // format the package identity as group:artifact:version for logs and messages.
    toString(): string {
        return `${this.groupId}:${this.artifactId}:${this.version}`;
    }
}
