// this file checks github traceability behavior. These tests help catch changes that would break callers or stored
// data. The cases include: normalizes valid values and ignores invalid optional headers independently; keeps
// strict body errors and their original precedence.

import {describe, expect, it} from "vitest";
import {GitHubTraceability} from "@/core/transactions/github-traceability";

describe("GitHubTraceability", () => {
    it("normalizes valid values and ignores invalid optional headers independently", () => {
        // check this behavior: normalizes valid values and ignores invalid optional headers independently.
        const value: GitHubTraceability = new GitHubTraceability(
            " ABCDEF0 ", "https://github.com/example/project/?branch=main#readme"
        );
        expect(value.githubCommit).toBe("abcdef0");
        expect(value.githubRepo).toBe("https://github.com/example/project");
        const optional: GitHubTraceability = GitHubTraceability.fromOptionalValues(
            "invalid", "https://github.com/example/project"
        );
        expect(optional.githubCommit).toBeUndefined();
        expect(optional.githubRepo).toBe("https://github.com/example/project");
    });

    it("rejects invalid source values with the commit error checked first", () => {
        expect(() => new GitHubTraceability(null)).toThrow("invalid_github_commit");
        expect(() => new GitHubTraceability("bad", "bad")).toThrow("invalid_github_commit");
        expect(() => new GitHubTraceability(undefined, "http://github.com/example/project")).toThrow("invalid_github_repo");
    });
});
