// the architecture of the server package, written as rules that fail the check when an import breaks them. Run it with
// `pnpm run depcruise`; `pnpm run check` runs it too. Paths are relative to the server package.
//
// the source tree is layered, and each layer imports only the layers below it:
//   core/      transactions, storage, identity, audit and statistics; knows no package format
//   modules/   the package formats (maven, nuget, pypi, artifacts), built on the core
//   server/    assembles the core and the enabled modules into one PackRatServer
//   http/      the HTTP face: API, browser pages, sign-in, and each module's adapter under http/modules/
//   main.ts    the program, which builds the server and its HTTP face and listens

// the web framework and its middleware; only the http layer may depend on how requests are served.
const WEB_FRAMEWORK = "node_modules/(\\.pnpm/)?(express|express-session|multer|@types/express|@types/express-session|@types/multer)";

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
    forbidden: [
        {
            name: "no-circular",
            severity: "error",
            comment: "An import cycle means two files cannot be understood, tested or moved on their own.",
            from: {},
            to: {circular: true},
        },
        {
            name: "core-is-the-base",
            severity: "error",
            comment: "The core serves every package format, so it imports nothing outside core/.",
            from: {path: "^src/core/"},
            to: {path: "^src/", pathNot: "^src/core/"},
        },
        {
            name: "modules-build-on-the-core",
            severity: "error",
            comment: "A module uses the core and its own files; it never reaches the assembly, the HTTP face or the program.",
            from: {path: "^src/modules/"},
            to: {path: "^src/(server/|http/|main\\.ts$)"},
        },
        {
            name: "modules-are-independent",
            severity: "error",
            comment: "Each module owns its protocol and shares code only through the core.",
            from: {path: "^src/modules/([^/]+)/"},
            to: {path: "^src/modules/", pathNot: "^src/modules/$1/"},
        },
        {
            name: "the-assembly-sits-below-http",
            severity: "error",
            comment: "server/ builds the app from the core and the modules; it never depends on how the app is served.",
            from: {path: "^src/server/"},
            to: {path: "^src/(http/|main\\.ts$)"},
        },
        {
            name: "only-http-imports-the-web-framework",
            severity: "error",
            comment: "Express and its middleware stay inside http/, so the core, modules and assembly do not depend on how " +
                "requests are served.",
            from: {path: "^src/", pathNot: "^src/http/"},
            to: {path: WEB_FRAMEWORK},
        },
        {
            name: "only-main-reads-the-environment",
            severity: "error",
            comment: "server-environment.ts reads the environment variables for the program; only main.ts uses it, and " +
                "everything below takes resolved values.",
            from: {path: "^src/", pathNot: "^src/main\\.ts$"},
            to: {path: "^src/server-environment\\.ts$"},
        },
        {
            name: "main-is-the-root",
            severity: "error",
            comment: "main.ts is the program; it assembles everything else and nothing imports it.",
            from: {path: "^src/"},
            to: {path: "^src/main\\.ts$"},
        },
        {
            name: "application-code-does-not-import-tests",
            severity: "error",
            comment: "Test fixtures and helpers stay under tests/ and never become part of the server.",
            from: {path: "^src/"},
            to: {path: "^tests/"},
        },
    ],
    options: {
        doNotFollow: {path: "node_modules"},
        tsPreCompilationDeps: true,
        tsConfig: {fileName: "tsconfig.json"},
        enhancedResolveOptions: {
            exportsFields: ["exports"],
            conditionNames: ["import", "require", "node", "default", "types"],
        },
    },
};
