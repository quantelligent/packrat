// this file checks pypi metadata behavior. These tests help catch changes that would break callers or stored
// data. The cases include: reads the SPDX license expression first; falls back to the first line of the legacy
// license field; reports no license when the package declares none.

import {describe, expect, it} from "vitest";
import {PypiMetadata} from "@/modules/pypi/model/pypi-metadata";

describe("PypiMetadata license", () => {
    it("reads the SPDX license expression before the legacy field", () => {
        // check this behavior: reads the SPDX license expression before the legacy field.
        const metadata: PypiMetadata = new PypiMetadata(
            "Metadata-Version: 2.4\nName: demo\nVersion: 1.0.0\nLicense-Expression: Apache-2.0\nLicense: ignored\n"
        );
        expect(metadata.license).toBe("Apache-2.0");
    });

    it("falls back to the first line of the legacy license field", () => {
        // check this behavior: falls back to the first line of the legacy license field.
        const metadata: PypiMetadata = new PypiMetadata(
            "Metadata-Version: 2.1\nName: demo\nVersion: 1.0.0\nLicense: MIT\nLicense-Expression:\n"
        );
        expect(metadata.license).toBe("MIT");
    });

    it("reports no license when the package declares none", () => {
        // check this behavior: reports no license when the package declares none.
        const metadata: PypiMetadata = new PypiMetadata(
            "Metadata-Version: 2.4\nName: demo\nVersion: 1.0.0\n"
        );
        expect(metadata.license).toBe("");
    });
});
