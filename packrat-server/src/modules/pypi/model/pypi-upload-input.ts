// this reads the form sent by Twine. The form is outside data, so every field is checked before services can use it.
// Python uses a field named ':action'; a map lets us read that protocol name without spreading it through the app.

import * as z from "zod";
import {Validation} from "@/core/validation/validation";

import {PypiProject} from "@/modules/pypi/model/pypi-project";
import {PypiVersion} from "@/modules/pypi/model/pypi-version";

// =====================================================================================================================
export class PypiUploadInput {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // require one text field; repeated fields become arrays and are rejected for these identity values.
    private static field(form: Map<string, unknown>, name: string): string {
        return Validation.parse(z.string().max(1000), form.get(name), "invalid_upload_form");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // check the standard upload action and convert the claimed identity into domain objects.
    static fromForm(value: unknown): PypiUploadInput {
        const fields: {[field: string]: unknown} = Validation.parse(z.record(z.string(), z.unknown()), value, "invalid_upload_form");
        const form: Map<string, unknown> = new Map(Object.entries(fields));
        if (PypiUploadInput.field(form, ":action") !== "file_upload" || PypiUploadInput.field(form, "protocol_version") !== "1") {
            throw new Error("unsupported_upload_action");
        }
        // signed build attestations need verification support; accepting and ignoring them would be misleading.
        if (form.has("attestations")) {
            throw new Error("attestations_not_supported");
        }
        const fileType: string = PypiUploadInput.field(form, "filetype");
        if (fileType !== "bdist_wheel" && fileType !== "sdist") {
            throw new Error("unsupported_distribution_type");
        }
        const sha256: string = PypiUploadInput.field(form, "sha256_digest").toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(sha256)) {
            throw new Error("invalid_checksum");
        }
        return new PypiUploadInput(new PypiProject(PypiUploadInput.field(form, "name")),
            new PypiVersion(PypiUploadInput.field(form, "version")), fileType, sha256,
            PypiUploadInput.field(form, "metadata_version"), PypiUploadInput.field(form, "pyversion"));
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // project claimed by the sender; it must match the uploaded archive.
    readonly project: PypiProject;
    // version claimed by the sender; it must match the uploaded archive.
    readonly version: PypiVersion;
    // file type claimed by the sender; it must match the uploaded archive.
    readonly fileType: "bdist_wheel" | "sdist";
    // checksum claimed by the sender; it must match the uploaded archive.
    readonly sha256: string;
    // the form must describe the same metadata version as its file.
    readonly metadataVersion: string;
    // the form must describe the same Python tag as its file.
    readonly pythonTag: string;

    // -----------------------------------------------------------------------------------------------------------------
    private constructor(
        project: PypiProject,
        version: PypiVersion,
        fileType: "bdist_wheel" | "sdist",
        sha256: string,
        metadataVersion: string,
        pythonTag: string
    ) {
        this.project = project;
        this.version = version;
        this.fileType = fileType;
        this.sha256 = sha256;
        this.metadataVersion = metadataVersion;
        this.pythonTag = pythonTag;
    }
}
