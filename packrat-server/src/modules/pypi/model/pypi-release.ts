// this groups the files belonging to one Python version. A release may have a source archive and several wheels.
// the browser groups them here, while pip still sees each file's own Python requirements and metadata.

import type {PypiDistribution} from "@/modules/pypi/model/pypi-distribution";
import type {PypiVersion} from "@/modules/pypi/model/pypi-version";
import type {PypiWithdrawalEntity} from "@/modules/pypi/persistence/pypi-withdrawal-entity";

// =====================================================================================================================
export class PypiRelease {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // version shared by all files in this release.
    readonly version: PypiVersion;
    // downloaded files grouped for display; the copy prevents callers from changing the group later.
    readonly files: readonly PypiDistribution[];
    // optional reason why installers should avoid selecting this release automatically.
    readonly withdrawal: PypiWithdrawalEntity | null;

    // -----------------------------------------------------------------------------------------------------------------
    // reject accidental grouping of different projects or Python versions.
    constructor(files: readonly PypiDistribution[], withdrawal: PypiWithdrawalEntity | null) {
        if (files.length === 0) {
            throw new Error("empty_release");
        }
        const first: PypiDistribution = files[0];
        if (files.some((file) => file.metadata.project.normalizedName !== first.metadata.project.normalizedName
            || file.metadata.version.compare(first.metadata.version) !== 0)) {
            throw new Error("mixed_release_files");
        }
        this.version = first.metadata.version;
        this.files = Object.freeze([...files].sort((left, right) => left.fileName.localeCompare(right.fileName)));
        this.withdrawal = withdrawal;
    }
}
