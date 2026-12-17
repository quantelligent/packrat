// =====================================================================================================================
// this represents a Python package name. Python treats dots, dashes, underscores, and letter case as equivalent.
// keeping that rule here prevents two spellings from creating two different projects or bypassing ownership checks.
export class PypiProject {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // name as supplied by the package author, used when showing the package to a person.
    readonly name: string;
    // one shared spelling used in URLs and storage directories.
    readonly normalizedName: string;

    // -----------------------------------------------------------------------------------------------------------------
    // check the name before it can become part of a file path.
    constructor(name: string) {
        if (name.length > 200 || !/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(name)) {
            throw new Error("invalid_project_name");
        }
        this.name = name;
        this.normalizedName = name.toLowerCase().replace(/[-_.]+/g, "-");
    }
}
