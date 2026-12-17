// this is the name of an npm package, such as demo or @example/demo. It follows the rules npm applies to new packages,
// so it is lower-case and URL-safe, and it decides where the package's tarballs sit in the namespace.
import * as pathSegments from "@/core/namespace/path-segments";

// =====================================================================================================================
export class NpmPackageName {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the longest name npm accepts.
    private static readonly MAXIMUM_LENGTH: number = 214;
    // a scope or a name: URL-safe lower-case characters, not starting with a dot or an underscore.
    private static readonly PART_REGEXP: RegExp = /^[a-z0-9~-][a-z0-9._~-]*$/;
    // names npm reserves.
    private static readonly RESERVED_NAMES: string[] = ["node_modules", "favicon.ico"];

    // -----------------------------------------------------------------------------------------------------------------
    // a name as a client wrote it, such as @example/demo or the encoded @example%2fdemo, or null when it is not a name
    // npm accepts.
    static parse(text: string): NpmPackageName | null {
        const decoded: string = text.replace(/%2f/gi, "/");
        const parts: string[] = decoded.split("/");
        const isScoped: boolean = decoded.startsWith("@");
        let scope: string | null = null;
        let name: string = decoded;
        if (isScoped) {
            const hasTwoParts: boolean = parts.length === 2;
            scope = hasTwoParts ? parts[0].slice(1) : "";
            name = hasTwoParts ? parts[1] : "";
        }
        const isLengthAllowed: boolean = decoded.length <= NpmPackageName.MAXIMUM_LENGTH;
        const isScopeValid: boolean = scope === null || NpmPackageName.isValidPart(scope);
        const isNameValid: boolean = NpmPackageName.isValidPart(name) && !NpmPackageName.RESERVED_NAMES.includes(name);
        const isValid: boolean = isLengthAllowed && isScopeValid && isNameValid;
        const result: NpmPackageName | null = isValid ? new NpmPackageName(scope, name) : null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // one part of a name, which must also be safe as one segment of a namespace path.
    private static isValidPart(part: string): boolean {
        const result: boolean = NpmPackageName.PART_REGEXP.test(part) && pathSegments.isSafeSegment(part);
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the scope without its @, such as example, or null for an unscoped package.
    readonly scope: string | null;
    // the name within the scope, such as demo; the whole name for an unscoped package.
    readonly name: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(scope: string | null, name: string) {
        this.scope = scope;
        this.name = name;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the full name, such as @example/demo, which is also the package's name in the catalog.
    get fullName(): string {
        const result: string = this.scope !== null ? `@${this.scope}/${this.name}` : this.name;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the file name of a version's tarball, such as demo-1.0.0.tgz, as the npm registry names it.
    tarballName(version: string): string {
        return `${this.name}-${version}.tgz`;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // where a version's tarball sits under the npm mount, such as @example/demo/-/demo-1.0.0.tgz.
    tarballPath(version: string): string {
        return `${this.fullName}/-/${this.tarballName(version)}`;
    }
}
