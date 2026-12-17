// this creates the XML that Maven clients read to discover available versions. The document comes from the colocated
// Mustache template (metadata-release.xml), so the wire format can be edited without touching code; this class
// only prepares escaped values for the releases it was given.

import * as fs from "node:fs";
import * as path from "node:path";
import Mustache from "mustache";

import type {MavenRelease} from "@/modules/maven/maven-release";
import {MavenVersion} from "@/modules/maven/maven-version";

// =====================================================================================================================
// values interpolated into the release metadata template; strings are XML-escaped before rendering.
type ReleaseMetadataView = {
    groupId: string;
    artifactId: string;
    latest: string;
    versions: string[];
    lastUpdated: string;
};

// =====================================================================================================================
export class MavenMetadata {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    private static readonly templates: Map<string, string> = MavenMetadata.loadTemplates();

    // -----------------------------------------------------------------------------------------------------------------
    // load the metadata template once; a missing file fails at startup instead of during a request.
    private static loadTemplates(): Map<string, string> {
        const result: Map<string, string> = new Map();
        const names: string[] = ["metadata-release.xml"];
        for (const name of names) {
            result.set(name, fs.readFileSync(path.join(__dirname, name), "utf8"));
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // replace characters that would otherwise change the meaning of generated XML.
    private static xmlEscape(value: string): string {
        const result: string = value
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&apos;");
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // format a date as the compact UTC timestamp required by Maven metadata.
    private static formatMetadataTimestamp(isoDate: string): string {
        const date: Date = new Date(isoDate);
        const year: number = date.getUTCFullYear();
        const month: string = String(date.getUTCMonth() + 1).padStart(2, "0");
        const day: string = String(date.getUTCDate()).padStart(2, "0");
        const hour: string = String(date.getUTCHours()).padStart(2, "0");
        const minute: string = String(date.getUTCMinutes()).padStart(2, "0");
        const second: string = String(date.getUTCSeconds()).padStart(2, "0");
        const result: string = `${year}${month}${day}${hour}${minute}${second}`;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // fetch a loaded template; the guard can only fire when loadTemplates is edited without its files.
    private static template(name: string): string {
        const result: string | undefined = MavenMetadata.templates.get(name);
        if (result === undefined) {
            throw new Error("missing Maven metadata template: " + name);
        }
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the published releases of one artifact, from which the XML is generated.
    private readonly releases: MavenRelease[];

    // -----------------------------------------------------------------------------------------------------------------
    // keep the releases from which the XML will be generated.
    constructor(releases: MavenRelease[]) {
        this.releases = releases;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build version-list XML from the releases published for one artifact.
    private releaseXml(releases: MavenRelease[]): string {
        const firstRelease: MavenRelease = releases[0];
        const versions: string[] = releases
            .map((entry) => entry.version)
            .sort((left, right) => new MavenVersion(left).compare(new MavenVersion(right)));
        const latest: string = versions[versions.length - 1] || "";
        const createdAts: string[] = releases
            .map((release) => release.createdAt)
            .sort();
        const newestCreatedAt: string = createdAts[createdAts.length - 1];
        const lastUpdated: string = MavenMetadata.formatMetadataTimestamp(newestCreatedAt);
        const view: ReleaseMetadataView = {
            groupId: MavenMetadata.xmlEscape(firstRelease.groupId),
            artifactId: MavenMetadata.xmlEscape(firstRelease.artifactId),
            latest: MavenMetadata.xmlEscape(latest),
            versions: versions.map((version) => MavenMetadata.xmlEscape(version)),
            lastUpdated,
        };
        const result: string = Mustache.render(MavenMetadata.template("metadata-release.xml"), view);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build the version-list XML, or return null when the artifact has no published releases.
    toXml(): string | null {
        const result: string | null = this.releases.length > 0 ? this.releaseXml(this.releases) : null;
        return result;
    }
}
