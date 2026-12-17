// locates the shipped PackRat agent skills directory and installs skills into a user's or project's skill directories.

import * as fs from "node:fs";
import type {Dirent} from "node:fs";
import * as path from "node:path";

// relative subdirectories under a user's home folder where coding agents discover global skills.
const DEFAULT_AGENT_SKILL_SUBPATHS: readonly string[] = [
    ".claude/skills",
    ".gemini/config/skills",
    ".kimi-code/skills",
];

// =====================================================================================================================
// options controlling where PackRat skills are copied and whether standard agent symlinks are created.
export type SkillInstallOptions = {
    targetDirectory: string;
    agentLinkDirectories: readonly string[];
};

// =====================================================================================================================
// summary of an installation run: which skills were installed, where they live, and which agent links were updated.
export type SkillInstallResult = {
    skillNames: string[];
    installedPaths: string[];
    linkedPaths: string[];
};

// =====================================================================================================================
// provides programmatic access to PackRat's packaged agent skills and installs them on disk.
export class SkillsCatalog {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // resolve the packaged skills/ directory inside @quantgebra/packrat-skills.
    public static defaultSkillsDirectory(): string {
        const result: string = path.resolve(__dirname, "..", "skills");
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build the default global agent skill directories under the given home directory.
    public static defaultAgentLinkDirectories(homeDirectory: string): string[] {
        const result: string[] = DEFAULT_AGENT_SKILL_SUBPATHS.map(
            (subpath) => path.join(homeDirectory, subpath),
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // check whether a directory entry is a visible skill folder containing SKILL.md.
    private static isSkillDirectory(parentDirectory: string, entry: Dirent): boolean {
        const isVisible: boolean = !entry.name.startsWith(".");
        const isDirectory: boolean = entry.isDirectory();
        const isCandidate: boolean = isVisible && isDirectory;
        let hasSkillMarkdown: boolean = false;
        if (isCandidate) {
            const markdownPath: string = path.join(parentDirectory, entry.name, "SKILL.md");
            if (fs.existsSync(markdownPath)) {
                hasSkillMarkdown = fs.statSync(markdownPath).isFile();
            }
        }
        const result: boolean = isCandidate && hasSkillMarkdown;
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // filesystem directory containing one subfolder per shipped skill.
    public readonly skillsDirectory: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(skillsDirectory: string = SkillsCatalog.defaultSkillsDirectory()) {
        this.skillsDirectory = path.resolve(skillsDirectory);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // return the sorted folder names of every shipped skill in this catalog.
    public skillNames(): string[] {
        let result: string[] = [];
        if (fs.existsSync(this.skillsDirectory)) {
            const entries: Dirent[] = fs.readdirSync(this.skillsDirectory, {withFileTypes: true});
            const matchingEntries: Dirent[] = entries.filter(
                (entry) => SkillsCatalog.isSkillDirectory(this.skillsDirectory, entry),
            );
            const rawNames: string[] = matchingEntries.map((entry) => entry.name);
            result = rawNames.sort((left, right) => left.localeCompare(right));
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // copy every shipped skill into targetDirectory and optionally symlink each skill into agentLinkDirectories.
    public install(options: SkillInstallOptions): SkillInstallResult {
        const names: string[] = this.skillNames();
        const targetRoot: string = path.resolve(options.targetDirectory);
        fs.mkdirSync(targetRoot, {recursive: true});

        const installedPaths: string[] = [];
        for (const skillName of names) {
            const sourceSkillPath: string = path.join(this.skillsDirectory, skillName);
            const destinationSkillPath: string = path.join(targetRoot, skillName);
            const isSameDirectory: boolean = sourceSkillPath === destinationSkillPath;
            if (!isSameDirectory) {
                fs.rmSync(
                    destinationSkillPath,
                    {
                        recursive: true,
                        force: true,
                    },
                );
                fs.cpSync(
                    sourceSkillPath,
                    destinationSkillPath,
                    {recursive: true},
                );
            }
            installedPaths.push(destinationSkillPath);
        }

        const linkedPaths: string[] = [];
        for (const linkRoot of options.agentLinkDirectories) {
            const resolvedLinkRoot: string = path.resolve(linkRoot);
            const isTargetItself: boolean = resolvedLinkRoot === targetRoot;
            if (!isTargetItself) {
                fs.mkdirSync(resolvedLinkRoot, {recursive: true});
                for (const skillName of names) {
                    const targetSkillPath: string = path.join(targetRoot, skillName);
                    const linkPath: string = path.join(resolvedLinkRoot, skillName);
                    fs.rmSync(
                        linkPath,
                        {
                            recursive: true,
                            force: true,
                        },
                    );
                    fs.symlinkSync(targetSkillPath, linkPath, "dir");
                    linkedPaths.push(linkPath);
                }
            }
        }

        const result: SkillInstallResult = {
            skillNames: names,
            installedPaths,
            linkedPaths,
        };
        return result;
    }
}
