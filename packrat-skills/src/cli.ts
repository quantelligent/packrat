#!/usr/bin/env node
// command-line entry point for @quantgebra/packrat-skills: lists, prints the path of, or installs PackRat agent skills.

import * as os from "node:os";
import * as path from "node:path";
import {SkillsCatalog} from "./skills-catalog";
import type {SkillInstallResult} from "./skills-catalog";

// =====================================================================================================================
// parsed command-line invocation for packrat-skills.
type ParsedCliInvocation = {
    command: "install" | "list" | "path" | "help";
    targetDirectory: string;
    shouldCreateAgentLinks: boolean;
};

// =====================================================================================================================
// run the packrat-skills CLI from process arguments and return the process exit code.
export function runCli(argv: readonly string[], homeDirectory: string): number {
    let result: number = 0;
    try {
        const invocation: ParsedCliInvocation = parseArguments(argv, homeDirectory);
        const catalog: SkillsCatalog = new SkillsCatalog();
        if (invocation.command === "help") {
            process.stdout.write(`${usageText()}\n`);
        }
        else if (invocation.command === "path") {
            process.stdout.write(`${catalog.skillsDirectory}\n`);
        }
        else if (invocation.command === "list") {
            const names: string[] = catalog.skillNames();
            for (const skillName of names) {
                process.stdout.write(`${skillName}\n`);
            }
        }
        else {
            let agentLinkDirectories: string[] = [];
            if (invocation.shouldCreateAgentLinks) {
                agentLinkDirectories = SkillsCatalog.defaultAgentLinkDirectories(homeDirectory);
            }
            const installed: SkillInstallResult = catalog.install({
                targetDirectory: invocation.targetDirectory,
                agentLinkDirectories,
            });
            const joinedNames: string = installed.skillNames.join(", ");
            process.stdout.write(`Installed skills (${joinedNames}) into ${invocation.targetDirectory}\n`);
            if (installed.linkedPaths.length > 0) {
                process.stdout.write(`Updated ${installed.linkedPaths.length} agent skill symlink(s).\n`);
            }
        }
    }
    catch (error: unknown) {
        const message: string = error instanceof Error ? error.message : String(error);
        process.stderr.write(`packrat-skills: ${message}\n`);
        result = 2;
    }
    return result;
}

// =====================================================================================================================
// parse CLI subcommand and flags without external dependencies.
function parseArguments(argv: readonly string[], homeDirectory: string): ParsedCliInvocation {
    let command: "install" | "list" | "path" | "help" = "install";
    let targetDirectory: string = path.join(homeDirectory, ".agents", "skills");
    let shouldCreateAgentLinks: boolean = true;
    let index: number = 0;

    if (argv.length > 0) {
        const first: string = argv[0];
        if (first === "install" || first === "list" || first === "path") {
            command = first;
            index = 1;
        }
        else if (first === "help" || first === "--help" || first === "-h") {
            command = "help";
            index = argv.length;
        }
        else if (!first.startsWith("-")) {
            throw new Error(`Unknown command "${first}". Run "packrat-skills --help" for usage.`);
        }
    }

    while (index < argv.length) {
        const argument: string = argv[index];
        if (argument === "--help" || argument === "-h") {
            command = "help";
            index += 1;
        }
        else if (argument === "--no-agent-links") {
            shouldCreateAgentLinks = false;
            index += 1;
        }
        else if (argument === "--target") {
            const nextValue: string | undefined = argv[index + 1];
            const isMissingTarget: boolean = nextValue === undefined || nextValue.trim() === "";
            if (isMissingTarget || nextValue === undefined) {
                throw new Error("Missing directory path after --target.");
            }
            targetDirectory = path.resolve(nextValue);
            index += 2;
        }
        else {
            throw new Error(`Unknown option "${argument}". Run "packrat-skills --help" for usage.`);
        }
    }

    const result: ParsedCliInvocation = {
        command,
        targetDirectory,
        shouldCreateAgentLinks,
    };
    return result;
}

// =====================================================================================================================
// build the terminal help message for packrat-skills.
function usageText(): string {
    const lines: string[] = [
        "Usage: packrat-skills [install|list|path] [options]",
        "",
        "Commands:",
        "  install              Copy PackRat skills into target directory (default command)",
        "  list                 List shipped skill names",
        "  path                 Print absolute path to packaged skills directory",
        "",
        "Options:",
        "  --target <dir>       Destination skills directory (default: ~/.agents/skills)",
        "  --no-agent-links     Do not create symlinks in ~/.claude, ~/.gemini, or ~/.kimi-code",
        "  -h, --help           Show this help message",
    ];
    const result: string = lines.join("\n");
    return result;
}

if (require.main === module) {
    const resolvedHome: string = process.env.HOME?.trim() || os.homedir();
    process.exitCode = runCli(process.argv.slice(2), resolvedHome);
}
