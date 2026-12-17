// this represents a NuGet version: its normalized form, which names it in the catalog and in URLs, and its order.
// Keeping both here gives search results, version lists and stored paths the same rules.

// =====================================================================================================================
// a version split for sorting: its numeric parts, and the prerelease suffix that sorts it before the release.
type ParsedVersion = {
    // numeric components used when comparing version strings.
    parts: number[];
    // optional text after the version's first hyphen, used to order prerelease versions.
    prerelease: string;
};

// =====================================================================================================================
// this represents a NuGet version for normalization and comparison.
export class NugetVersion {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // one to four numeric parts, an optional prerelease label of dot-separated letters, digits and hyphens, and optional
    // build metadata, which normalization drops.
    private static readonly VERSION_REGEXP: RegExp = /^(\d+(?:\.\d+){0,3})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-.]*)?$/;

    // -----------------------------------------------------------------------------------------------------------------
    // split a version into number parts and an optional release label for comparison.
    private static parse(value: string): ParsedVersion {
        const [main, prerelease]: string[] = value.split("+")[0].split(/-(.*)/s);
        const parts: number[] = main.split(".").map((part) => parseInt(part, 10) || 0);
        const result: ParsedVersion = {
            parts,
            prerelease: prerelease || "",
        };
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the version as written, such as 1.2.0-Beta.1.
    readonly value: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(value: string) {
        this.value = value;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // whether the version is one NuGet accepts.
    get isValid(): boolean {
        return NugetVersion.VERSION_REGEXP.test(this.value);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the normalized, lower-cased version, as NuGet names it in flat-container and registration URLs: leading zeros and
    // build metadata are dropped, a fourth part of zero is dropped, and missing parts up to the third are zero, so
    // 1.0, 1.00.0 and 1.0.0.0+build are all 1.0.0.
    get key(): string {
        if (!this.isValid) {
            throw new Error(`invalid_nuget_version: ${this.value}`);
        }
        const parsed: ParsedVersion = NugetVersion.parse(this.value);
        const parts: number[] = [...parsed.parts];
        while (parts.length < 3) {
            parts.push(0);
        }
        const hasZeroRevision: boolean = parts.length === 4 && parts[3] === 0;
        if (hasZeroRevision) {
            parts.pop();
        }
        const label: string = parsed.prerelease.length > 0 ? `-${parsed.prerelease}` : "";
        const result: string = `${parts.join(".")}${label}`.toLowerCase();
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // compare the numeric version parts first, then the release label; return a negative, zero, or positive number.
    compare(other: NugetVersion): number {
        let result: number = 0;
        const versionA: ParsedVersion = NugetVersion.parse(this.value);
        const versionB: ParsedVersion = NugetVersion.parse(other.value);
        const partCount: number = Math.max(versionA.parts.length, versionB.parts.length);

        for (let index: number = 0; index < partCount && result === 0; index += 1) {
            const partA: number = versionA.parts[index] || 0;
            const partB: number = versionB.parts[index] || 0;
            if (partA > partB) {
                result = 1;
            } else if (partA < partB) {
                result = -1;
            }
        }

        if (result === 0) {
            if (versionA.prerelease) {
                if (versionB.prerelease) {
                    result = versionA.prerelease.toLowerCase().localeCompare(versionB.prerelease.toLowerCase());
                } else {
                    result = -1;
                }
            } else if (versionB.prerelease) {
                result = 1;
            }
        }

        return result;
    }
}
