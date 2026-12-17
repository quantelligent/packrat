// this maps a Maven POM packaging to the extension of its main artifact file, mirroring Maven's artifact
// handlers. Releases use it to decide which files one package version must carry.

// =====================================================================================================================
// the packaging names PackRat accepts and the files each one requires.
export class MavenPackaging {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the POM packaging names PackRat supports and the main artifact extension each one implies. A pom package
    // has no separate main artifact; the POM itself is the artifact.
    private static readonly mainExtensionByPackaging: Record<string, string> = {
        jar: "jar",
        pom: "pom",
        zip: "zip",
        war: "war",
        ear: "ear",
        "maven-plugin": "jar",
        bundle: "jar",
    };

    // -----------------------------------------------------------------------------------------------------------------
    // return the main artifact extension this packaging implies, or null when the packaging is not supported.
    static extension(packaging: string): string | null {
        const extension: string | undefined = MavenPackaging.mainExtensionByPackaging[packaging];
        const result: string | null = extension ?? null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // report whether PackRat can publish a package whose POM declares this packaging.
    static isSupported(packaging: string): boolean {
        const result: boolean = MavenPackaging.extension(packaging) !== null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // list every supported packaging name, for error messages that explain a rejection.
    static supportedPackagings(): string[] {
        const result: string[] = Object.keys(MavenPackaging.mainExtensionByPackaging);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // explain a rejected packaging together with the full supported set.
    static unsupportedProblem(packaging: string): string {
        const result: string = `The POM packaging is ${packaging}; supported packagings are ${MavenPackaging.supportedPackagings().join(", ")}.`;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // name the main artifact file one package version must carry; a pom package has no file besides the POM.
    static mainFileName(artifactId: string, version: string, packaging: string): string | null {
        let result: string | null = null;
        const extension: string | null = MavenPackaging.extension(packaging);
        if (extension !== null && extension !== "pom") {
            result = `${artifactId}-${version}.${extension}`;
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // list the file extensions one package version must upload: always the POM, plus the main artifact's.
    static requiredExtensions(packaging: string): string[] | null {
        let result: string[] | null = null;
        const extension: string | null = MavenPackaging.extension(packaging);
        if (extension === "pom") {
            result = ["pom"];
        }
        else if (extension !== null) {
            result = [extension, "pom"];
        }
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
}
