// =====================================================================================================================
// this represents where a build came from: its GitHub repository and commit. It checks and cleans those values so
// uploads and reports use the same source information.
// this error keeps a clear failure code and any related details together, so callers can report the failure without
// reading an unstructured message.
export class GitHubTraceabilityError extends Error {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // failure code naming which GitHub field is invalid.
    readonly code: "invalid_github_commit" | "invalid_github_repo";

    // -----------------------------------------------------------------------------------------------------------------
    // create the error with its failure code or message and the extra details callers need to report it.
    constructor(code: "invalid_github_commit" | "invalid_github_repo") {
        super(code);
        this.code = code;
    }
}

// =====================================================================================================================
export class GitHubTraceability {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // trim text and treat an empty or non-text value as missing.
    private static normalizeNonEmptyString(value: unknown): string | null {
        const trimmed: string = typeof value === "string" ? value.trim() : "";
        const result: string | null = trimmed || null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // accept and normalize a supported Git commit hash, otherwise return null.
    private static normalizeGithubCommit(value: unknown): string | null {
        const trimmed: string | null = GitHubTraceability.normalizeNonEmptyString(value);
        const result: string | null = trimmed && /^[a-f0-9]{7,40}$/i.test(trimmed)
            ? trimmed.toLowerCase()
            : null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // accept and normalize a supported GitHub repository URL, otherwise return null.
    private static normalizeGithubRepo(value: unknown): string | null {
        let result: string | null = null;
        const trimmed: string | null = GitHubTraceability.normalizeNonEmptyString(value);

        if (trimmed) {
            try {
                const url: URL = new URL(trimmed);
                const isGithubHttpsUrl: boolean = url.protocol === "https:"
                    && url.hostname.toLowerCase() === "github.com";
                if (isGithubHttpsUrl) {
                    url.hash = "";
                    url.search = "";
                    result = url.toString().replace(/\/+$/, "");
                }
            }
            catch {
                result = null;
            }
        }

        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // keep valid optional source fields and ignore unusable optional values.
    static fromOptionalValues(githubCommit: unknown, githubRepo: unknown): GitHubTraceability {
        // optional headers have always ignored invalid values instead of rejecting the upload
        const result: GitHubTraceability = new GitHubTraceability(
            GitHubTraceability.normalizeGithubCommit(githubCommit) || undefined, GitHubTraceability.normalizeGithubRepo(githubRepo) || undefined
        );
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the Git commit hash identifying the source used to build this package.
    readonly githubCommit: string | undefined;
    // the GitHub repository where the package source lives.
    readonly githubRepo: string | undefined;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(githubCommit?: unknown, githubRepo?: unknown) {
        const commitSha: string | null = GitHubTraceability.normalizeGithubCommit(githubCommit);
        if (githubCommit !== undefined && !commitSha) {
            throw new GitHubTraceabilityError("invalid_github_commit");
        }
        this.githubCommit = commitSha || undefined;
        const repo: string | null = GitHubTraceability.normalizeGithubRepo(githubRepo);
        if (githubRepo !== undefined && !repo) {
            throw new GitHubTraceabilityError("invalid_github_repo");
        }
        this.githubRepo = repo || undefined;
    }
}
