// this is a repository's place in PackRat's single namespace: /<module>/<repository>. A module owns the mounts under its
// name and decides the layout beneath each one.

// =====================================================================================================================
export class Mount {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // a module or repository name is one lower-case URL path segment.
    private static readonly SEGMENT_REGEXP: RegExp = /^[a-z0-9][a-z0-9._-]*$/;

    // -----------------------------------------------------------------------------------------------------------------
    // whether a name can be one segment of a mount path.
    static isValidSegment(value: string): boolean {
        const result: boolean = Mount.SEGMENT_REGEXP.test(value);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the mount a path in the namespace falls under, read from its first two segments.
    static ofPath(namespacePath: string): Mount {
        const segments: string[] = namespacePath.split("/");
        if (segments.length < 4 || segments[0] !== "") {
            throw new Error(`invalid_namespace_path: ${namespacePath}`);
        }
        const result: Mount = new Mount(segments[1], segments[2]);
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the module that owns this mount, such as maven.
    readonly moduleName: string;
    // the repository's name within its module, such as releases.
    readonly repositoryName: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(moduleName: string, repositoryName: string) {
        if (!Mount.isValidSegment(moduleName) || !Mount.isValidSegment(repositoryName)) {
            throw new Error(`invalid_mount: /${moduleName}/${repositoryName}`);
        }
        this.moduleName = moduleName;
        this.repositoryName = repositoryName;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the mount's absolute path, such as /maven/releases.
    get path(): string {
        return `/${this.moduleName}/${this.repositoryName}`;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the full namespace path of a path given relative to this mount.
    resolve(relativePath: string): string {
        return `${this.path}/${relativePath}`;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a namespace path beneath this mount, made relative to it.
    relative(namespacePath: string): string {
        const prefix: string = `${this.path}/`;
        if (!namespacePath.startsWith(prefix)) {
            throw new Error(`path_outside_mount: ${namespacePath}`);
        }
        return namespacePath.slice(prefix.length);
    }
}
