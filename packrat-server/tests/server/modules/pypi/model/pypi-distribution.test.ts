// these tests check the boundary between untrusted package bytes and trusted Python objects.
// invalid names, conflicting identities, damaged archives, and duplicate metadata must be rejected before publication.

import AdmZip from "adm-zip";
import {describe, expect, it} from "vitest";
import {PypiDistribution} from "@/modules/pypi/model/pypi-distribution";
import {PypiProject} from "@/modules/pypi/model/pypi-project";
import {PypiVersion} from "@/modules/pypi/model/pypi-version";
import {PypiTestPackage} from "@/tests/support/pypi/pypi-test-package";

describe("Python package values", () => {
    it("normalizes package names and equivalent versions without losing development or local labels", () => {
        expect(new PypiProject("My_Package.Name").normalizedName).toBe("my-package-name");
        expect(new PypiVersion("1.0").key).toBe(new PypiVersion("1.0.0").key);
        expect(new PypiVersion("1.0.dev12").isPrerelease).toBe(true);
        expect(new PypiVersion("1.0rc1").compare(new PypiVersion("1.0"))).toBeLessThan(0);
        expect(new PypiVersion("1!2.0+LOCAL.01").value).toBe("1!2.0+local.1");
        expect(() => new PypiProject("../outside")).toThrow();
        expect(() => new PypiVersion("1.0-SNAPSHOT")).toThrow();
    });

    it("checks a wheel, and rebuilds a published one from its catalog details and kept metadata", async () => {
        const sample: PypiTestPackage = new PypiTestPackage();
        const distribution: PypiDistribution = await PypiDistribution.fromUpload(sample.fileName, sample.wheel());
        const published: PypiDistribution = PypiDistribution.fromPublished(
            distribution.fileName,
            distribution.size,
            distribution.sha256,
            distribution.metadata.text,
            "2026-11-26T12:00:00.000Z",
            "user:test",
        );
        expect(published.metadata.project.normalizedName).toBe("packrat-sample");
        expect(published.metadata.requiresPython).toBe(">=3.9");
        expect(published.uploadedBy).toBe("user:test");
        expect(() => PypiDistribution.fromPublished("other-1.0.0-py3-none-any.whl", 1, distribution.sha256, distribution.metadata.text, "", ""))
            .toThrow("package_identity_mismatch");
    });

    it("rejects a file whose metadata claims another project or repeats its identity", async () => {
        const sample: PypiTestPackage = new PypiTestPackage();
        await expect(PypiDistribution.fromUpload(sample.fileName, sample.wheel(sample.metadata().replace("Name: packrat-sample", "Name: another"))))
            .rejects.toThrow("package_identity_mismatch");
        await expect(PypiDistribution.fromUpload(sample.fileName, sample.wheel(sample.metadata().replace("Version: 1.0.0", "Version: 1.0.0\nVersion: 2.0.0"))))
            .rejects.toThrow("duplicate_metadata_field");
        await expect(PypiDistribution.fromUpload(sample.fileName, sample.wheel(sample.metadata().replace("\n\n", "\nHome-page: https://example.com/one\nHome-page: https://example.com/two\n\n"))))
            .rejects.toThrow("duplicate_metadata_field");
    });

    it("rejects damaged archives, paths, and multiple wheel metadata directories", async () => {
        const sample: PypiTestPackage = new PypiTestPackage();
        await expect(PypiDistribution.fromUpload(sample.fileName, Buffer.from("not a zip"))).rejects.toThrow();
        await expect(PypiDistribution.fromUpload("../" + sample.fileName, sample.wheel())).rejects.toThrow("invalid_distribution_filename");
        await expect(PypiDistribution.fromUpload(sample.fileName.replace("1.0.0", "2.0.0"), sample.wheel()))
            .rejects.toThrow("wheel_metadata_directory_mismatch");
        const archive: AdmZip = new AdmZip(sample.wheel());
        archive.addFile("second-1.0.dist-info/METADATA", Buffer.from(sample.metadata()));
        await expect(PypiDistribution.fromUpload(sample.fileName, archive.toBuffer())).rejects.toThrow("missing_or_duplicate_metadata");
    });
});
