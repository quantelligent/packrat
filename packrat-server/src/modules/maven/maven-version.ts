// =====================================================================================================================
// this represents a Maven version used in lists and metadata. It keeps version ordering and build-label display
// rules together so different callers show the same order.
// a release version split into its base and its build id, when it has one.
export type ReleaseBuildVersion = {
    // version shared by related builds, before the specific build suffix.
    baseVersion: string | null;
    // timestamp and build number identifying one snapshot build.
    buildId: string | null;
};

/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */
// =====================================================================================================================
// these private items follow Apache Maven 3.9 ComparableVersion's number, qualifier, and nested-list rules.
// adapted from Apache Maven (Apache License 2.0); the license is in licenses/apache-2.0.txt.
// https://github.com/apache/maven/blob/maven-3.9.9/maven-artifact/src/main/java/org/apache/maven/artifact/versioning/ComparableVersion.java
abstract class VersionItem {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    abstract compare(other: VersionItem | null): number;

    abstract isEmpty(): boolean;
}

// =====================================================================================================================
// numbers stay as decimal strings, so long build numbers never lose precision.
class VersionNumber extends VersionItem {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    private readonly digits: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(value: string) {
        super();
        this.digits = value.replace(/^0+/, "") || "0";
    }

    // -----------------------------------------------------------------------------------------------------------------
    isEmpty(): boolean {
        return this.digits === "0";
    }

    // -----------------------------------------------------------------------------------------------------------------
    compare(other: VersionItem | null): number {
        let result: number = 1;
        if (other === null) {
            result = this.isEmpty() ? 0 : 1;
        }
        else if (other instanceof VersionNumber) {
            result = Math.sign(this.digits.length - other.digits.length)
                || (this.digits === other.digits ? 0 : this.digits < other.digits ? -1 : 1);
        }
        return result;
    }
}

// =====================================================================================================================
// Maven gives known words a fixed order; unknown words follow them in alphabetical order.
class VersionQualifier extends VersionItem {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    private static readonly known: string[] = ["alpha", "beta", "milestone", "rc", "snapshot", "", "sp"];
    private static readonly aliases: Map<string, string> = new Map([["ga", ""], ["final", ""], ["release", ""], ["cr", "rc"]]);
    private static readonly short: Map<string, string> = new Map([["a", "alpha"], ["b", "beta"], ["m", "milestone"]]);

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    private readonly key: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(value: string, isFollowedByDigit: boolean = false) {
        super();
        const expanded: string = isFollowedByDigit ? VersionQualifier.short.get(value) ?? value : value;
        const normalized: string = VersionQualifier.aliases.get(expanded) ?? expanded;
        const index: number = VersionQualifier.known.indexOf(normalized);
        this.key = index < 0 ? `7-${normalized}` : String(index);
    }

    // -----------------------------------------------------------------------------------------------------------------
    isEmpty(): boolean {
        return this.key === "5";
    }

    // -----------------------------------------------------------------------------------------------------------------
    compare(other: VersionItem | null): number {
        let result: number = -1;
        if (other === null || other instanceof VersionQualifier) {
            const key: string = other === null ? "5" : other.key;
            result = this.key === key ? 0 : this.key < key ? -1 : 1;
        }
        return result;
    }
}

// =====================================================================================================================
// separators and changes between letters and digits create groups with different importance in Maven.
class VersionGroup extends VersionItem {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    readonly items: VersionItem[] = [];

    // -----------------------------------------------------------------------------------------------------------------
    isEmpty(): boolean {
        return this.items.length === 0;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // drop trailing zeroes and release aliases, while keeping meaningful nested groups.
    normalize(): void {
        let isScanning: boolean = true;
        for (let index: number = this.items.length - 1; index >= 0 && isScanning; index--) {
            const item: VersionItem = this.items[index];
            if (item.isEmpty()) {
                this.items.splice(index, 1);
            }
            else if (!(item instanceof VersionGroup)) {
                isScanning = false;
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // missing groups compare against zero or the normal release qualifier, rather than an empty string.
    compare(other: VersionItem | null): number {
        let result: number = 0;
        if (other instanceof VersionNumber) {
            result = -1;
        }
        else if (other instanceof VersionQualifier) {
            result = 1;
        }
        else {
            const right: VersionItem[] = other instanceof VersionGroup ? other.items : [];
            for (let index: number = 0; index < Math.max(this.items.length, right.length) && result === 0; index++) {
                const leftItem: VersionItem | null = this.items[index] ?? null;
                const rightItem: VersionItem | null = right[index] ?? null;
                result = leftItem ? leftItem.compare(rightItem) : -(rightItem?.compare(null) ?? 0);
            }
        }
        return result;
    }
}

// =====================================================================================================================
export class MavenVersion {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the version as written, such as 1.2.0-SNAPSHOT.
    readonly value: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(value: string) {
        this.value = value;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // preserve Maven's nested grouping instead of splitting off and losing later build numbers.
    private parse(): VersionGroup {
        const value: string = this.value.toLowerCase();
        const result: VersionGroup = new VersionGroup();
        const groups: VersionGroup[] = [result];
        let group: VersionGroup = result;
        let isDigit: boolean = false;
        let start: number = 0;
        const addValue: (text: string) => void = (text: string): void => {
            group.items.push(isDigit ? new VersionNumber(text) : new VersionQualifier(text));
        };
        const nest: () => void = (): void => {
            const child: VersionGroup = new VersionGroup();
            group.items.push(child);
            groups.push(child);
            group = child;
        };
        for (let index: number = 0; index < value.length; index++) {
            const character: string = value[index];
            if (character === "." || character === "-") {
                if (index === start) {
                    group.items.push(new VersionNumber("0"));
                }
                else {
                    addValue(value.slice(start, index));
                }
                start = index + 1;
                if (character === "-") {
                    nest();
                }
            }
            else if (/\d/.test(character)) {
                if (!isDigit && index > start) {
                    if (!group.isEmpty()) {
                        nest();
                    }
                    group.items.push(new VersionQualifier(value.slice(start, index), true));
                    start = index;
                    nest();
                }
                isDigit = true;
            }
            else {
                if (isDigit && index > start) {
                    addValue(value.slice(start, index));
                    start = index;
                    nest();
                }
                isDigit = false;
            }
        }
        if (value.length > start) {
            if (!isDigit && !group.isEmpty()) {
                nest();
            }
            addValue(value.slice(start));
        }
        const innermostFirst: VersionGroup[] = groups.reverse();
        for (const item of innermostFirst) {
            item.normalize();
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // compare without a Java runtime or a dependency on JavaScript's limited integer precision.
    compare(other: MavenVersion): number {
        return this.parse().compare(other.parse());
    }

    // -----------------------------------------------------------------------------------------------------------------
    // split a release label ending in a build marker into its base version and build label for the browser.
    display(): ReleaseBuildVersion {
        let result: ReleaseBuildVersion = {
            baseVersion: null,
            buildId: null,
        };
        const marker: string = "-build";
        const markerIndex: number = this.value.lastIndexOf(marker);

        if (markerIndex > 0) {
            const baseVersion: string = this.value.slice(0, markerIndex);
            const buildId: string = this.value.slice(markerIndex + 1);
            if (baseVersion && buildId.length > "build".length && /^build[0-9A-Za-z._-]+$/.test(buildId)) {
                result = {
                    baseVersion,
                    buildId,
                };
            }
        }
        return result;
    }
}
