// this holds what every browser page shares: the shapes the shell is drawn from (the viewer, the sidebar navigation,
// the current location and the location trail) and the escape rule for text placed in HTML. Rendering itself is
// done by PageRenderer from the templates in views/.

// =====================================================================================================================
// the signed-in person as the shell shows them: the login in the account menu, and whether administrator links appear.
export type HtmlPageViewer = {
    // login name shown in the account menu, when the viewer is a user.
    loginName?: string;
    // whether the administrator-only links appear in the sidebar.
    isAdmin: boolean;
};

// =====================================================================================================================
// one repository entry in the browser sidebar tree: its display name and the page URL that opens it.
export type ModuleRepositoryLink = {
    // repository name shown in the sidebar tree.
    name: string;
    // browser URL of the repository's package page.
    url: string;
};

// =====================================================================================================================
// one module's contribution to the browser sidebar: a labeled group of repository links.
export type ModuleNavigation = {
    // module name matching its registry key; the shell highlights the group this name selects.
    moduleName: string;
    // module display name shown as the sidebar group label.
    label: string;
    // small icon shown beside the module label.
    icon: string;
    // browser URL of the module's repositories page, linked from the sidebar group label.
    url: string;
    // repository pages the module offers, in display order.
    repositories: ModuleRepositoryLink[];
};

// =====================================================================================================================
// the sidebar entry that produced the current page; the shell marks it as the selected location.
export type HtmlPageLocation = {
    // module name matching a navigation group's module key.
    moduleName: string;
    // repository name inside the module, when the page belongs to one repository.
    repositoryName?: string;
};

// =====================================================================================================================
// one segment of the location trail shown above the page content; the last segment is plain text.
export type HtmlPageBreadcrumb = {
    // visible segment text, escaped by the shell.
    label: string;
    // link target for leading segments; the final segment never renders as a link.
    url?: string;
};

// =====================================================================================================================
// the escape rule shared by every template and every hand-built fragment of HTML.
export class HtmlPage {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // protect both visible text and quoted HTML attributes from uploaded HTML.
    static escape(value: string): string {
        const result: string = value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
}
