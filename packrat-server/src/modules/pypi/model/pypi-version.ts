// this represents one Python version. Python has its own rules for development, candidate, and stable versions.
// a small library owns those rules so this app does not try to copy Maven's version comparison.

import * as pep440 from "@renovatebot/pep440";

// =====================================================================================================================
export class PypiVersion {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // checked version text shown to users and sent to pip.
    readonly value: string;
    // equivalent versions, such as 1.0 and 1.0.0, share one storage directory.
    readonly key: string;
    // whether this is a development, alpha, beta, or release-candidate version.
    readonly isPrerelease: boolean;

    // -----------------------------------------------------------------------------------------------------------------
    // validate and normalize the version once, when it enters the application.
    constructor(value: string) {
        const parsed: pep440.Pep440Version | null = value.length <= 200 ? pep440.explain(value.trim()) : null;
        if (!parsed) {
            throw new Error("invalid_python_version");
        }
        // the explained form keeps local labels dotted and correctly identifies development releases.
        const normalized: string = parsed.public + (parsed.local ? `+${parsed.local}` : "");
        const isNormalizedValid: boolean = pep440.valid(normalized) !== null;
        const isEpochValid: boolean = Number.isSafeInteger(parsed.epoch);
        const isEveryReleasePartValid: boolean = parsed.release.every((part) => Number.isSafeInteger(part));
        if (!isNormalizedValid || !isEpochValid || !isEveryReleasePartValid) {
            throw new Error("invalid_python_version");
        }
        this.value = normalized;
        const releaseNumbers: number[] = [...parsed.release];
        while (releaseNumbers.length > 1 && releaseNumbers[releaseNumbers.length - 1] === 0) releaseNumbers.pop();
        this.key = normalized.replace(/^(?:\d+!)?\d+(?:\.\d+)*/, `${parsed.epoch ? `${parsed.epoch}!` : ""}${releaseNumbers.join(".")}`);
        this.isPrerelease = parsed.is_prerelease;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // compare complete Python versions, including development and local build labels.
    compare(other: PypiVersion): number {
        return pep440.compare(this.value, other.value);
    }
}
