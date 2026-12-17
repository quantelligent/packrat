// this describes the content of a module's repositories page (views/repositories.html): a bordered list of
// repositories with their browse links, plus an optional creation form for the modules that offer one.

// =====================================================================================================================
// one repository row on a module's repositories page.
export type RepositoryIndexEntry = {
    // repository name shown in the list.
    name: string;
    // repository kind badge text, or null when the module has no kinds.
    kind: string | null;
    // browser URL of the repository's package page.
    url: string;
};

// =====================================================================================================================
// what views/repositories.html is filled from.
export type RepositoryIndexView = {
    // module icon shown on every row.
    icon: string;
    // module display name used in the heading.
    label: string;
    // the repositories, in display order.
    entries: RepositoryIndexEntry[];
    // server-built creation form markup, or null when the module or the viewer has none.
    createForm: string | null;
};
