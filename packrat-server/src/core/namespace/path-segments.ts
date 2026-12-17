// these check the names that modules take from requests and uploads before they become one segment of a namespace path,
// such as a package name, a version or a file name, so that none of them can reach into another directory.
import * as path from "node:path";

// =====================================================================================================================
// check that a name stays in one directory and does not contain traversal-like path parts.
export function isSafeSegment(segment: string): boolean {
    const result: boolean = Boolean(segment)
        && typeof segment === "string"
        && !segment.includes("/")
        && !segment.includes("\\")
        && !segment.includes("..");
    return result;
}

// =====================================================================================================================
// accept a simple safe file name unchanged, or return null if it includes a path.
export function sanitizeFileName(fileName: string): string | null {
    const base: string = path.basename(fileName);
    const result: string | null = isSafeSegment(base) && base === fileName ? base : null;
    return result;
}
