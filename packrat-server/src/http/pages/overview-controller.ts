// this renders the root overview page (/): global search across every enabled package module, the active repository
// directory with copyable client endpoints, and the cross-ecosystem recently published feed.

import * as express from "express";
import type {EntityManager} from "@mikro-orm/sql";
import * as requestEntityManagers from "@quantgebra/barnowl-http/RequestEntityManagers.js";
import * as requestOrigin from "@quantgebra/barnowl-http/RequestOrigin.js";
import type {HttpModule, ModuleOverview, ModuleOverviewPackage, ModuleOverviewRepository} from "@/http/http-module";
import type {PageRenderer, PageTemplate} from "@/http/pages/page-renderer";

// maximum number of recent publications shown on the overview feed.
const MAXIMUM_RECENT_PACKAGE_COUNT: number = 12;

// =====================================================================================================================
// one repository row rendered in views/overview.html.
type OverviewRepositoryView = {
    label: string;
    browseUrl: string;
    endpointPath: string;
    fullEndpointUrl: string;
    packageCount: string;
};

// =====================================================================================================================
// one package row rendered in the search results or the recent-publishes table of views/overview.html.
type OverviewPackageView = {
    name: string;
    version: string;
    summary: string | null;
    url: string;
    mountLabel: string;
    publishedDate: string;
    publishedBy: string | null;
    shortCommit: string | null;
    hasCommitAndActor: boolean;
};

// =====================================================================================================================
// what views/overview.html is filled from.
type OverviewPageView = {
    query: string;
    hasQuery: boolean;
    isAdmin: boolean;
    totalPackages: string;
    packageWord: string;
    repositoryCount: number;
    repositoryWord: string;
    repositories: OverviewRepositoryView[];
    hasRepositories: boolean;
    recentPackages: OverviewPackageView[];
    hasRecentPackages: boolean;
    matches: OverviewPackageView[];
    matchCount: number;
    matchWord: string;
    hasMatches: boolean;
};

// =====================================================================================================================
// serves the root overview and cross-ecosystem search page inside the shared shell.
export class OverviewController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // format a package summary for either the recent feed or the global search table.
    private static packageView(item: ModuleOverviewPackage): OverviewPackageView {
        const shortCommit: string | null = item.commitSha ? item.commitSha.slice(0, 8) : null;
        const publishedBy: string | null = item.publishedBy && item.publishedBy.length > 0 ? item.publishedBy : null;
        const isKnownDate: boolean = item.publishedAt.getTime() > 0;
        const publishedDate: string = isKnownDate ? item.publishedAt.toISOString().slice(0, 10) : "—";
        const result: OverviewPackageView = {
            name: item.name,
            version: item.version,
            summary: item.summary,
            url: item.url,
            mountLabel: item.mountLabel,
            publishedDate,
            publishedBy,
            shortCommit,
            hasCommitAndActor: shortCommit !== null && publishedBy !== null,
        };
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // whether a package matches every search word across its name, version, mount, or summary.
    private static doesPackageMatch(item: ModuleOverviewPackage, query: string): boolean {
        const words: string[] = query.toLowerCase().split(/\s+/).filter((word) => word.length > 0);
        const haystack: string = [
            item.name,
            item.version,
            item.mountLabel,
            item.summary ?? "",
        ].join(" ").toLowerCase();
        const result: boolean = words.every((word) => haystack.includes(word));
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // enabled module HTTP adapters contributing repositories and packages.
    private readonly modules: readonly HttpModule[];
    // renders views/overview.html inside the shared shell.
    private readonly pageRenderer: PageRenderer;
    // the overview page template.
    private readonly template: PageTemplate<OverviewPageView>;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(modules: readonly HttpModule[], pageRenderer: PageRenderer) {
        this.modules = modules;
        this.pageRenderer = pageRenderer;
        this.template = pageRenderer.template<OverviewPageView>("overview.html");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build the Express router handling the root overview route.
    createRouter(): express.Router {
        const result: express.Router = express.Router();
        result.get("/", this.showOverview.bind(this));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read every enabled module's overview inside one request transaction, then render the page outside it.
    private async showOverview(request: express.Request, response: express.Response): Promise<void> {
        try {
            const rawQuery: string = typeof request.query.q === "string" ? request.query.q.trim().slice(0, 200) : "";
            const overviews: ModuleOverview[] = await requestEntityManagers.entityManagerOf<EntityManager>(response).transactional(
                (entityManager: EntityManager) => this.collectOverviews(entityManager),
            );
            const origin: string = requestOrigin.originOf(request);
            const allRepositories: ModuleOverviewRepository[] = overviews.flatMap((overview) => overview.repositories);
            const allPackages: ModuleOverviewPackage[] = overviews.flatMap((overview) => overview.packages);
            const totalPackageCount: number = allRepositories.reduce((sum, repository) => sum + repository.packageCount, 0);
            const repositories: OverviewRepositoryView[] = allRepositories.map((repository) => ({
                label: repository.label,
                browseUrl: repository.browseUrl,
                endpointPath: repository.endpointPath,
                fullEndpointUrl: `${origin}${repository.endpointPath}`,
                packageCount: repository.packageCount.toLocaleString("en-US"),
            }));
            const sortedByRecent: ModuleOverviewPackage[] = allPackages
                .slice()
                .sort((left, right) => right.publishedAt.getTime() - left.publishedAt.getTime() || left.name.localeCompare(right.name));
            const recentSlice: ModuleOverviewPackage[] = sortedByRecent.slice(0, MAXIMUM_RECENT_PACKAGE_COUNT);
            const recentPackages: OverviewPackageView[] = recentSlice.map((item) => OverviewController.packageView(item));
            const hasQuery: boolean = rawQuery.length > 0;
            let matches: OverviewPackageView[] = [];
            if (hasQuery) {
                const matchingItems: ModuleOverviewPackage[] = sortedByRecent.filter(
                    (item) => OverviewController.doesPackageMatch(item, rawQuery),
                );
                matches = matchingItems.map((item) => OverviewController.packageView(item));
            }
            const content: string = this.template.render({
                query: rawQuery,
                hasQuery,
                isAdmin: request.auth?.isAdmin === true,
                totalPackages: totalPackageCount.toLocaleString("en-US"),
                packageWord: totalPackageCount === 1 ? "package" : "packages",
                repositoryCount: repositories.length,
                repositoryWord: repositories.length === 1 ? "repository" : "repositories",
                repositories,
                hasRepositories: repositories.length > 0,
                recentPackages,
                hasRecentPackages: recentPackages.length > 0,
                matches,
                matchCount: matches.length,
                matchWord: matches.length === 1 ? "package" : "packages",
                hasMatches: matches.length > 0,
            });
            response.type("html").send(
                this.pageRenderer.page({
                    title: "Overview",
                    content,
                    actor: request.auth,
                    current: {moduleName: "overview"},
                }),
            );
        }
        catch {
            response.status(500).send("Unable to load repository overview.");
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // collect overview reports from each enabled module sequentially inside the caller's database transaction.
    private async collectOverviews(entityManager: EntityManager): Promise<ModuleOverview[]> {
        const result: ModuleOverview[] = [];
        for (const module of this.modules) {
            if (module.browserOverview !== undefined) {
                result.push(await module.browserOverview(entityManager));
            }
        }
        return result;
    }
}
