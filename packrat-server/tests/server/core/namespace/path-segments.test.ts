// this file checks the names modules accept as one segment of a namespace path: a plain name is accepted, and an empty
// name, a separator or a parent reference is refused, so a name taken from a request cannot reach another directory.
import {describe, expect, it} from "vitest";
import * as pathSegments from "@/core/namespace/path-segments";

describe("path segments", () => {
    it("accepts a plain name and refuses one that is empty, has a separator or refers to a parent", () => {
        expect(pathSegments.isSafeSegment("demo-1.0.0.jar")).toBe(true);
        for (const name of ["", "a/b", "a\\b", "..", "../x", "x.."]) {
            expect(pathSegments.isSafeSegment(name)).toBe(false);
        }
    });

    it("keeps a plain file name and refuses one that carries a path", () => {
        expect(pathSegments.sanitizeFileName("payload.bin")).toBe("payload.bin");
        expect(pathSegments.sanitizeFileName("dir/payload.bin")).toBeNull();
        expect(pathSegments.sanitizeFileName("../payload.bin")).toBeNull();
    });
});
