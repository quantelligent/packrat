// this is an npm package version: a Semantic Versioning 2.0 version in its canonical form, which is how npm names it,
// without build metadata. Versions are ordered by the precedence the specification defines.

// =====================================================================================================================
// one prerelease identifier: a number compares numerically, any other identifier as text.
type PrereleaseIdentifier = number | string;

// =====================================================================================================================
export class NpmVersion {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the longest version accepted, the same limit the npm client uses.
    private static readonly MAXIMUM_LENGTH: number = 256;
    // the canonical form: three numbers without leading zeros and an optional prerelease, as semver.org defines it.
    private static readonly VERSION_REGEXP: RegExp = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?$/;

    // -----------------------------------------------------------------------------------------------------------------
    // order two prerelease identifiers: numbers before text, numbers by value and text by ASCII order.
    private static compareIdentifiers(a: PrereleaseIdentifier, b: PrereleaseIdentifier): number {
        let result: number;
        if (typeof a === "number") {
            result = typeof b === "number" ? a - b : -1;
        }
        else if (typeof b === "number") {
            result = 1;
        }
        else {
            result = a < b ? -1 : Number(a > b);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the highest of the versions, preferring releases: the version npm installs when no other is asked for, or null
    // when there are none.
    static latest(versions: NpmVersion[]): NpmVersion | null {
        let result: NpmVersion | null = null;
        const releases: NpmVersion[] = versions.filter((version) => !version.isPrerelease);
        const candidates: NpmVersion[] = releases.length > 0 ? releases : versions;
        for (const candidate of candidates) {
            const isHigher: boolean = result === null || candidate.compare(result) > 0;
            if (isHigher) {
                result = candidate;
            }
        }
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the version as written.
    readonly text: string;
    // whether the text is a canonical Semantic Versioning version.
    readonly isValid: boolean;
    // the major, minor and patch numbers, all zero when the version is not valid.
    private readonly numbers: number[];
    // the prerelease identifiers; none for a release.
    private readonly prerelease: PrereleaseIdentifier[];

    // -----------------------------------------------------------------------------------------------------------------
    constructor(text: string) {
        this.text = text;
        const match: RegExpMatchArray | null = text.length <= NpmVersion.MAXIMUM_LENGTH ? text.match(NpmVersion.VERSION_REGEXP) : null;
        const numbers: number[] = match !== null ? [Number(match[1]), Number(match[2]), Number(match[3])] : [0, 0, 0];
        const areNumbersSafe: boolean = numbers.every((part) => Number.isSafeInteger(part));
        this.isValid = match !== null && areNumbersSafe;
        this.numbers = numbers;
        const identifiers: string[] = match?.[4] !== undefined ? match[4].split(".") : [];
        this.prerelease = identifiers.map((identifier) => /^\d+$/.test(identifier) ? Number(identifier) : identifier);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // whether this is a prerelease, such as 2.0.0-rc.1.
    get isPrerelease(): boolean {
        return this.prerelease.length > 0;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // negative when this version comes before the other, positive when after, zero when they are the same.
    compare(other: NpmVersion): number {
        let result: number = 0;
        for (let index: number = 0; index < 3 && result === 0; index++) {
            result = this.numbers[index] - other.numbers[index];
        }
        if (result === 0) {
            // a release comes after every prerelease of the same version.
            const isEitherRelease: boolean = !this.isPrerelease || !other.isPrerelease;
            if (isEitherRelease) {
                result = Number(other.isPrerelease) - Number(this.isPrerelease);
            }
            else {
                const length: number = Math.max(this.prerelease.length, other.prerelease.length);
                for (let index: number = 0; index < length && result === 0; index++) {
                    const mine: PrereleaseIdentifier | undefined = this.prerelease[index];
                    const theirs: PrereleaseIdentifier | undefined = other.prerelease[index];
                    if (mine === undefined) {
                        result = -1;
                    }
                    else if (theirs === undefined) {
                        result = 1;
                    }
                    else {
                        result = NpmVersion.compareIdentifiers(mine, theirs);
                    }
                }
            }
        }
        return result;
    }
}
