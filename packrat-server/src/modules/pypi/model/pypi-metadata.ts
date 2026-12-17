// this reads the information already inside a Python package, such as its name, version, and dependencies.
// uploads and saved records use the same parser, so the app can check data again after a server restart.

import * as pep440 from "@renovatebot/pep440";
import {PypiProject} from "@/modules/pypi/model/pypi-project";
import {PypiVersion} from "@/modules/pypi/model/pypi-version";

// =====================================================================================================================
export class PypiMetadata {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // maximum metadata text size; package descriptions should not consume unlimited server memory.
    static readonly MAXIMUM_BYTES: number = 1024 * 1024;

    // -----------------------------------------------------------------------------------------------------------------
    // read the license from the modern expression header first, then the legacy field's first line.
    private static parseLicense(headers: Map<string, string[]>): string {
        const expression: string = (headers.get("license-expression") || [])[0] || "";
        const legacy: string = ((headers.get("license") || [])[0] || "").split("\n")[0].trim();
        const value: string = expression || legacy;
        const result: string = value.length > 200 ? value.slice(0, 200) : value;
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // repeated header values stay together, for example the list of required Python libraries.
    private readonly headers: Map<string, string[]> = new Map();
    // original checked text saved beside the package file.
    readonly text: string;
    // core metadata version declared by the package author.
    readonly formatVersion: string;
    // Python project to which this file belongs.
    readonly project: PypiProject;
    // Python release to which this file belongs.
    readonly version: PypiVersion;
    // short explanation displayed in the package list.
    readonly summary: string;
    // longer README text rendered as escaped markdown, so uploaded HTML cannot run in a user's browser.
    readonly description: string;
    // Python versions accepted by this file, such as >=3.10.
    readonly requiresPython: string;
    // other libraries needed by this file; pip remains responsible for selecting and installing them.
    readonly dependencies: readonly string[];
    // license declared by the package: the SPDX expression, or the first line of the legacy free-text field.
    readonly license: string;
    // check this optional single-value header during upload, before a browser page tries to use it.
    private readonly homePage: string;

    // -----------------------------------------------------------------------------------------------------------------
    // read email-style headers without importing or running any of the uploaded Python code.
    constructor(text: string) {
        if (Buffer.byteLength(text) > PypiMetadata.MAXIMUM_BYTES || text.includes("\0")) {
            throw new Error("invalid_metadata");
        }
        this.text = text;
        const lines: string[] = text.replace(/\r\n/g, "\n").split("\n");
        let previous: string | null = null;
        let bodyStart: number = lines.length;
        for (let index: number = 0; index < lines.length; index++) {
            const line: string = lines[index];
            if (line === "") {
                bodyStart = index + 1;
                break;
            }
            if (/^[ \t]/.test(line)) {
                if (!previous) {
                    throw new Error("invalid_metadata");
                }
                const values: string[] = this.headers.get(previous)!;
                values[values.length - 1] += `\n${line.trimStart()}`;
            } else {
                const match: RegExpMatchArray | null = line.match(/^([A-Za-z0-9-]+):[ \t]*(.*)$/);
                if (!match) {
                    throw new Error("invalid_metadata");
                }
                previous = match[1].toLowerCase();
                const values: string[] = this.headers.get(previous) || [];
                values.push(match[2].trim());
                this.headers.set(previous, values);
            }
        }
        this.formatVersion = this.single("metadata-version");
        if (!/^2\.\d+$/.test(this.formatVersion)) {
            throw new Error("unsupported_metadata_version");
        }
        this.project = new PypiProject(this.single("name"));
        this.version = new PypiVersion(this.single("version"));
        this.summary = this.single("summary");
        this.description = lines.slice(bodyStart).join("\n") || this.single("description");
        this.requiresPython = this.single("requires-python");
        if (this.requiresPython && !pep440.validRange(this.requiresPython)) {
            throw new Error("invalid_requires_python");
        }
        this.dependencies = Object.freeze([...(this.headers.get("requires-dist") || [])]);
        this.license = PypiMetadata.parseLicense(this.headers);
        this.homePage = this.single("home-page");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // reject repeated identity fields instead of silently choosing one conflicting value.
    private single(name: string): string {
        const values: string[] = this.headers.get(name) || [];
        if (values.length > 1) {
            throw new Error("duplicate_metadata_field");
        }
        return values[0] || "";
    }

    // -----------------------------------------------------------------------------------------------------------------
    // expose only ordinary web links from the package metadata.
    projectUrl(): string | null {
        let result: string | null = null;
        const candidates: string[] = [...(this.headers.get("project-url") || []).map((value) => value.slice(value.indexOf(",") + 1).trim()), this.homePage];
        for (const candidate of candidates) {
            try {
                const url: URL = new URL(candidate);
                if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) {
                    result = url.href;
                    break;
                }
            } catch {
                // a missing or malformed optional link does not make the package unusable.
            }
        }
        return result;
    }
}
