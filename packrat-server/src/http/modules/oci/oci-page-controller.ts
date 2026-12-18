// browser pages for the OCI registry: searchable repositories, mutable tags, immutable manifests and pull instructions.

import * as express from "express";
import type {EntityManager} from "@mikro-orm/sql";
import * as requestEntityManagers from "@quantgebra/barnowl-http/RequestEntityManagers.js";
import * as requestOrigin from "@quantgebra/barnowl-http/RequestOrigin.js";
import type {AuthController} from "@/http/auth/auth-controller";
import type {DownloadStats, PackageVersionDownloads, RepositoryVersionDownloads} from "@/core/stats/download-stats";
import {OciModule} from "@/modules/oci/oci-module";
import {OciError} from "@/modules/oci/oci-error";
import {OciRepository} from "@/modules/oci/persistence/oci-repository";
import type {OciCatalogTag, OciRepositoryDetails} from "@/modules/oci/persistence/oci-repository";
import type {OciManifestEntity} from "@/modules/oci/persistence/oci-manifest-entity";
import type {PageRenderer, PageTemplate} from "@/http/pages/page-renderer";
import type {RepositoryIndexView} from "@/http/pages/repository-index-page";
import * as routeParams from "@/http/route-params";

// =====================================================================================================================
type OciSortOptionView = {
    label: string;
    url: string;
    isActive: boolean;
};

// =====================================================================================================================
type OciRepositoryRowView = {
    repositoryName: string;
    url: string;
    description: string | null;
    tagSummary: string;
    manifestSummary: string;
    downloadCount: string;
    updated: string;
    latestTag: string | null;
    pullCommand: string;
};

// =====================================================================================================================
type OciIndexView = {
    dockerLoginCommand: string;
    pushSetupSnippet: string;
    query: string;
    hasQuery: boolean;
    repositoryCount: number;
    repositoryWord: string;
    sortOptions: OciSortOptionView[];
    repositories: OciRepositoryRowView[];
};

// =====================================================================================================================
type OciIndexData = {
    repositories: OciRepositoryDetails[];
    counts: RepositoryVersionDownloads[];
};

// =====================================================================================================================
type OciRepositoryData = {
    repository: OciRepositoryDetails | null;
    counts: PackageVersionDownloads[];
};

// =====================================================================================================================
type OciReferenceOptionView = {
    label: string;
    url: string;
    isCurrent: boolean;
};

// =====================================================================================================================
type OciTagRowView = {
    name: string;
    url: string;
    digest: string;
    shortDigest: string;
    downloadCount: string;
    updated: string;
    isCurrent: boolean;
    isLatest: boolean;
};

// =====================================================================================================================
type OciManifestRowView = {
    digest: string;
    shortDigest: string;
    url: string;
    mediaType: string;
    size: string;
    published: string;
    isCurrent: boolean;
};

// =====================================================================================================================
type OciAnnotationRowView = {
    name: string;
    value: string;
};

// =====================================================================================================================
type OciRepositoryView = {
    repositoryName: string;
    reference: string;
    shortReference: string;
    isLatest: boolean;
    description: string | null;
    totalDownloads: string;
    referenceDownloads: string;
    updated: string;
    size: string;
    referenceOptions: OciReferenceOptionView[];
    hasReferences: boolean;
    isTagsDefault: boolean;
    isManifestsDefault: boolean;
    tags: OciTagRowView[];
    manifests: OciManifestRowView[];
    annotations: OciAnnotationRowView[];
    annotationCount: number;
    pullByTag: string | null;
    pullByDigest: string;
    mediaType: string;
    artifactType: string | null;
    tagCount: number;
    manifestCount: number;
};

// =====================================================================================================================
type OciSortableRepository = {
    repository: OciRepositoryDetails;
    updatedAt: Date;
    totalDownloads: number;
};

// =====================================================================================================================
export class OciPageController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    private static formatSize(size: number): string {
        let result: string;
        if (size < 1024) {
            result = `${size} bytes`;
        }
        else if (size < 1024 * 1024) {
            result = `${(size / 1024).toFixed(1)} KB`;
        }
        else if (size < 1024 * 1024 * 1024) {
            result = `${(size / (1024 * 1024)).toFixed(1)} MB`;
        }
        else {
            result = `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`;
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    private static repositoryUrl(repositoryName: string): string {
        const result: string = `/oci-ui/repository/${encodeURIComponent(repositoryName)}`;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    private static descriptionOf(manifest: OciManifestEntity | undefined): string | null {
        const annotations: Record<string, string> = manifest?.annotations() ?? {};
        const result: string | null = annotations["org.opencontainers.image.description"] || null;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    private static annotationRows(manifest: OciManifestEntity): OciAnnotationRowView[] {
        const entries: Array<[string, string]> = Object.entries(manifest.annotations());
        const sortedEntries: Array<[string, string]> = entries.sort(([left], [right]) => left.localeCompare(right));
        const result: OciAnnotationRowView[] = sortedEntries.map(([name, value]) => ({
            name,
            value,
        }));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    private static shortDigest(digest: string): string {
        const result: string = `${digest.slice(0, 19)}…`;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    private static countLabel(count: number, singular: string): string {
        const suffix: string = count === 1 ? "" : "s";
        const result: string = `${count} ${singular}${suffix}`;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    private static sortOptions(query: string, activeSort: string): OciSortOptionView[] {
        const definitions: Array<{key: string; label: string}> = [
            {
                key: "updated",
                label: "Updated",
            },
            {
                key: "name",
                label: "Name",
            },
            {
                key: "downloads",
                label: "Pulls",
            },
        ];
        const result: OciSortOptionView[] = definitions.map((definition) => {
            const params: URLSearchParams = new URLSearchParams();
            if (query.length > 0) {
                params.set("q", query);
            }
            if (definition.key !== "updated") {
                params.set("sort", definition.key);
            }
            const queryString: string = params.toString();
            const option: OciSortOptionView = {
                label: definition.label,
                url: queryString.length > 0 ? `/oci-ui?${queryString}` : "/oci-ui",
                isActive: activeSort === definition.key,
            };
            return option;
        });
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // stored OCI tags, manifests and blobs.
    private readonly ociRepository: OciRepository;
    // shared browser-session access check.
    private readonly authController: AuthController;
    // renders content templates inside the shared shell.
    private readonly pageRenderer: PageRenderer;
    // searchable repository listing.
    private readonly indexTemplate: PageTemplate<OciIndexView>;
    // one repository's tags, manifests and pull instructions.
    private readonly repositoryTemplate: PageTemplate<OciRepositoryView>;
    // the module's fixed repository entry.
    private readonly repositoriesTemplate: PageTemplate<RepositoryIndexView>;
    // download totals shown on both pages.
    private readonly downloadStats: DownloadStats;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(
        ociRepository: OciRepository,
        authController: AuthController,
        pageRenderer: PageRenderer,
        downloadStats: DownloadStats,
    ) {
        this.ociRepository = ociRepository;
        this.authController = authController;
        this.pageRenderer = pageRenderer;
        this.indexTemplate = pageRenderer.template<OciIndexView>("oci/index.html");
        this.repositoryTemplate = pageRenderer.template<OciRepositoryView>("oci/repository.html");
        this.repositoriesTemplate = pageRenderer.template<RepositoryIndexView>("repositories.html");
        this.downloadStats = downloadStats;
    }

    // -----------------------------------------------------------------------------------------------------------------
    createRouter(): express.Router {
        const result: express.Router = express.Router();
        const browser: express.RequestHandler = this.authController.requireBrowserUser.bind(this.authController);
        result.use("/oci-ui", browser);
        result.use("/oci-ui", (_req, res, next) => {
            res.set("Cache-Control", "private, no-store");
            next();
        });
        result.get("/oci-ui", this.index.bind(this));
        result.get("/oci-ui/repositories", this.repositoriesPage.bind(this));
        result.get("/oci-ui/repository/:repositoryName", this.repository.bind(this));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    private async index(req: express.Request, res: express.Response): Promise<void> {
        try {
            const query: string = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
            const requestedSort: string = typeof req.query.sort === "string" ? req.query.sort : "updated";
            const activeSort: string = requestedSort === "name" || requestedSort === "downloads" ? requestedSort : "updated";
            const data: OciIndexData = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.readIndex(entityManager),
            );
            const downloadsByRepository: Map<string, number> = new Map();
            for (const count of data.counts) {
                const previousCount: number = downloadsByRepository.get(count.packageName) ?? 0;
                downloadsByRepository.set(count.packageName, previousCount + count.downloadCount);
            }
            const normalizedQuery: string = query.toLowerCase();
            const matchingRepositories: OciRepositoryDetails[] = data.repositories.filter(
                (repository) => repository.repositoryName.toLowerCase().includes(normalizedQuery),
            );
            const sortable: OciSortableRepository[] = matchingRepositories.map((repository) => {
                const tagsByRecency: OciCatalogTag[] = repository.tags.slice().sort(
                    (left, right) => right.updatedAt.getTime() - left.updatedAt.getTime() || left.name.localeCompare(right.name),
                );
                const latestTag: OciCatalogTag | undefined = tagsByRecency[0];
                const latestManifest: OciManifestEntity | undefined = repository.manifests[repository.manifests.length - 1];
                const updatedAt: Date = latestTag?.updatedAt ?? latestManifest?.createdAt ?? new Date(0);
                return {
                    repository,
                    updatedAt,
                    totalDownloads: downloadsByRepository.get(repository.repositoryName) ?? 0,
                };
            });
            if (activeSort === "name") {
                sortable.sort((left, right) => left.repository.repositoryName.localeCompare(right.repository.repositoryName));
            }
            else if (activeSort === "downloads") {
                sortable.sort((left, right) => right.totalDownloads - left.totalDownloads
                    || left.repository.repositoryName.localeCompare(right.repository.repositoryName));
            }
            else {
                sortable.sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime()
                    || left.repository.repositoryName.localeCompare(right.repository.repositoryName));
            }
            const registryHost: string = new URL(requestOrigin.originOf(req)).host;
            const repositories: OciRepositoryRowView[] = sortable.map(
                (entry) => this.repositoryRow(entry.repository, entry.totalDownloads, registryHost),
            );
            const dockerLoginCommand: string = `docker login ${registryHost}`;
            const pushSetupSnippet: string = `${dockerLoginCommand}\ndocker tag my-app:1.0.0 ${registryHost}/team/my-app:1.0.0\ndocker push ${registryHost}/team/my-app:1.0.0`;
            const content: string = this.indexTemplate.render({
                dockerLoginCommand,
                pushSetupSnippet,
                query,
                hasQuery: query.length > 0,
                repositoryCount: repositories.length,
                repositoryWord: repositories.length === 1 ? "repository" : "repositories",
                sortOptions: OciPageController.sortOptions(query, activeSort),
                repositories,
            });
            res.type("html").send(
                this.pageRenderer.page({
                    title: "OCI repositories",
                    content,
                    actor: req.auth,
                    current: {
                        moduleName: OciModule.mount.moduleName,
                        repositoryName: OciModule.mount.repositoryName,
                    },
                    breadcrumbs: [{label: "OCI"}],
                }),
            );
        }
        catch (error: unknown) {
            console.error("Unable to read the OCI browser catalog", error);
            res.status(500).send("Unable to read OCI repositories.");
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    private async readIndex(entityManager: EntityManager): Promise<OciIndexData> {
        const result: OciIndexData = {
            repositories: await this.ociRepository.catalog(entityManager),
            counts: await this.repositoryCounts(entityManager),
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    private async repositoryCounts(entityManager: EntityManager): Promise<RepositoryVersionDownloads[]> {
        let result: RepositoryVersionDownloads[];
        try {
            result = await this.downloadStats.countsForRepository(entityManager, OciModule.mount);
        }
        catch {
            result = [];
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    private repositoryRow(repository: OciRepositoryDetails, downloadCount: number, registryHost: string): OciRepositoryRowView {
        const tagsByRecency: OciCatalogTag[] = repository.tags.slice().sort(
            (left, right) => right.updatedAt.getTime() - left.updatedAt.getTime() || left.name.localeCompare(right.name),
        );
        const latestTag: OciCatalogTag | undefined = tagsByRecency[0];
        const latestManifest: OciManifestEntity | undefined = repository.manifests[repository.manifests.length - 1];
        const updatedAt: Date = latestTag?.updatedAt ?? latestManifest?.createdAt ?? new Date(0);
        const pullTarget: string = latestTag !== undefined
            ? `${registryHost}/${repository.repositoryName}:${latestTag.name}`
            : `${registryHost}/${repository.repositoryName}@${latestManifest?.digest ?? ""}`;
        const result: OciRepositoryRowView = {
            repositoryName: repository.repositoryName,
            url: OciPageController.repositoryUrl(repository.repositoryName),
            description: OciPageController.descriptionOf(latestTag?.manifest ?? latestManifest),
            tagSummary: OciPageController.countLabel(repository.tags.length, "tag"),
            manifestSummary: OciPageController.countLabel(repository.manifests.length, "manifest"),
            downloadCount: downloadCount.toLocaleString("en-US"),
            updated: updatedAt.toISOString().slice(0, 10),
            latestTag: latestTag?.name ?? null,
            pullCommand: `docker pull ${pullTarget}`,
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    private repositoriesPage(req: express.Request, res: express.Response): void {
        const content: string = this.repositoriesTemplate.render({
            icon: "oci",
            label: "OCI",
            entries: [
                {
                    name: "main",
                    kind: "oci",
                    url: "/oci-ui",
                },
            ],
            createForm: null,
        });
        res.type("html").send(
            this.pageRenderer.page({
                title: "OCI repositories",
                content,
                actor: req.auth,
                current: {moduleName: OciModule.mount.moduleName},
                breadcrumbs: [{label: "OCI"}],
            }),
        );
    }

    // -----------------------------------------------------------------------------------------------------------------
    private async repository(req: express.Request, res: express.Response): Promise<void> {
        try {
            const repositoryName: string = OciRepository.requireRepositoryName(routeParams.routeParam(req, "repositoryName"));
            const data: OciRepositoryData = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.readRepository(entityManager, repositoryName),
            );
            if (data.repository === null) {
                res.status(404).send("OCI repository not found.");
            }
            else {
                const repository: OciRepositoryDetails = data.repository;
                const tagsByRecency: OciCatalogTag[] = repository.tags.slice().sort(
                    (left, right) => right.updatedAt.getTime() - left.updatedAt.getTime() || left.name.localeCompare(right.name),
                );
                const latestTag: OciCatalogTag | undefined = tagsByRecency[0];
                const latestManifest: OciManifestEntity | undefined = repository.manifests[repository.manifests.length - 1];
                const requestedReference: string = typeof req.query.reference === "string" ? req.query.reference : "";
                const reference: string = requestedReference || latestTag?.name || latestManifest?.digest || "";
                const selectedTag: OciCatalogTag | null = repository.tags.find((tag) => tag.name === reference) ?? null;
                const selectedManifest: OciManifestEntity | null = selectedTag?.manifest
                    ?? repository.manifests.find((manifest) => manifest.digest === reference)
                    ?? null;
                if (selectedManifest === null) {
                    res.status(404).send("OCI tag or manifest not found.");
                }
                else {
                    const registryHost: string = new URL(requestOrigin.originOf(req)).host;
                    const imageReference: string = `${registryHost}/${repositoryName}`;
                    const countsByReference: Map<string, number> = new Map(
                        data.counts.map((count) => [count.version, count.downloadCount]),
                    );
                    const totalDownloads: number = data.counts.reduce((sum, count) => sum + count.downloadCount, 0);
                    const selectedDate: Date = selectedTag?.updatedAt ?? selectedManifest.createdAt;
                    const manifestsByRecency: OciManifestEntity[] = repository.manifests.slice().reverse();
                    let pullByTag: string | null = null;
                    if (selectedTag !== null) {
                        pullByTag = `docker pull ${imageReference}:${selectedTag.name}`;
                    }
                    const annotations: OciAnnotationRowView[] = OciPageController.annotationRows(selectedManifest);
                    const tagOptions: OciReferenceOptionView[] = tagsByRecency.map((tag) => ({
                        label: `tag: ${tag.name}${tag === latestTag ? " (latest)" : ""}`,
                        url: `${OciPageController.repositoryUrl(repositoryName)}?reference=${encodeURIComponent(tag.name)}`,
                        isCurrent: tag === selectedTag,
                    }));
                    const manifestOptions: OciReferenceOptionView[] = manifestsByRecency.map((manifest) => ({
                        label: `manifest: ${OciPageController.shortDigest(manifest.digest)}`,
                        url: `${OciPageController.repositoryUrl(repositoryName)}?reference=${encodeURIComponent(manifest.digest)}`,
                        isCurrent: selectedTag === null && manifest === selectedManifest,
                    }));
                    const referenceOptions: OciReferenceOptionView[] = [...tagOptions, ...manifestOptions];
                    const hasTags: boolean = repository.tags.length > 0;
                    const fullReference: string = selectedTag?.name ?? selectedManifest.digest;
                    const shortReference: string = selectedTag !== null
                        ? selectedTag.name
                        : OciPageController.shortDigest(selectedManifest.digest);
                    const content: string = this.repositoryTemplate.render({
                        repositoryName,
                        reference: fullReference,
                        shortReference,
                        isLatest: selectedTag !== null && selectedTag === latestTag,
                        description: OciPageController.descriptionOf(selectedManifest),
                        totalDownloads: totalDownloads.toLocaleString("en-US"),
                        referenceDownloads: (countsByReference.get(reference) ?? 0).toLocaleString("en-US"),
                        updated: selectedDate.toISOString().slice(0, 10),
                        size: OciPageController.formatSize(selectedManifest.size),
                        referenceOptions,
                        hasReferences: referenceOptions.length > 0,
                        isTagsDefault: hasTags,
                        isManifestsDefault: !hasTags,
                        tags: tagsByRecency.map((tag) => ({
                            name: tag.name,
                            url: `${OciPageController.repositoryUrl(repositoryName)}?reference=${encodeURIComponent(tag.name)}`,
                            digest: tag.manifest.digest,
                            shortDigest: OciPageController.shortDigest(tag.manifest.digest),
                            downloadCount: (countsByReference.get(tag.name) ?? 0).toLocaleString("en-US"),
                            updated: tag.updatedAt.toISOString().slice(0, 10),
                            isCurrent: tag === selectedTag,
                            isLatest: tag === latestTag,
                        })),
                        manifests: manifestsByRecency.map((manifest) => ({
                            digest: manifest.digest,
                            shortDigest: OciPageController.shortDigest(manifest.digest),
                            url: `${OciPageController.repositoryUrl(repositoryName)}?reference=${encodeURIComponent(manifest.digest)}`,
                            mediaType: manifest.mediaType,
                            size: OciPageController.formatSize(manifest.size),
                            published: manifest.createdAt.toISOString().slice(0, 10),
                            isCurrent: manifest === selectedManifest,
                        })),
                        annotations,
                        annotationCount: annotations.length,
                        pullByTag,
                        pullByDigest: `docker pull ${imageReference}@${selectedManifest.digest}`,
                        mediaType: selectedManifest.mediaType,
                        artifactType: selectedManifest.artifactType,
                        tagCount: repository.tags.length,
                        manifestCount: repository.manifests.length,
                    });
                    res.type("html").send(
                        this.pageRenderer.page({
                            title: repositoryName,
                            content,
                            actor: req.auth,
                            current: {
                                moduleName: OciModule.mount.moduleName,
                                repositoryName: OciModule.mount.repositoryName,
                            },
                            breadcrumbs: [
                                {
                                    label: "OCI",
                                    url: "/oci-ui",
                                },
                                {label: repositoryName},
                            ],
                        }),
                    );
                }
            }
        }
        catch (error: unknown) {
            if (error instanceof OciError) {
                res.status(error.status).send(error.message);
            }
            else {
                console.error("Unable to read the OCI browser repository", error);
                res.status(500).send("Unable to read this OCI repository.");
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    private async readRepository(entityManager: EntityManager, repositoryName: string): Promise<OciRepositoryData> {
        const repositories: OciRepositoryDetails[] = await this.ociRepository.catalog(entityManager, repositoryName);
        let counts: PackageVersionDownloads[];
        try {
            counts = await this.downloadStats.countsForPackage(entityManager, OciModule.mount, repositoryName);
        }
        catch {
            counts = [];
        }
        const result: OciRepositoryData = {
            repository: repositories[0] ?? null,
            counts,
        };
        return result;
    }
}
