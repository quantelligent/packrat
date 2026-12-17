<!-- this explains the application objects and how their responsibilities connect. -->

# Application object model

`Main` (`src/main.ts`) represents one running app. It builds two objects and closes them in order: `PackRatServer` (`src/server/packrat-server.ts`), the repository itself, and `HttpServer` (`src/http/http-server.ts`), its HTTP face. `PackRatServer` owns the services, the enabled modules, and the shared transaction lifecycle, and never imports Express. `HttpServer` owns the Express application, browser sessions, the access gate, the core pages, and each module's routes, and answers requests by calling `PackRatServer`. `ServerConfig` reads settings once, so changing environment variables later does not redirect a running server's storage.

Package features are pluggable modules enabled by default via `module-registry.ts`, which maps each name to the module's factory (tests may also pass a programmatic `modules` subset to `ServerConfig`). Each module validates its options with its own Zod schema, builds its storage in its constructor, and exposes its transaction publishers (`PackRatModule` in `src/core/packrat-module.ts`). Its routes and sidebar entry live in an HTTP adapter in the feature's own `http/` folder (`HttpModule` in `src/http/http-module.ts`), which `http-module-registry.ts` maps by the same name. Adding a module means writing its module file and its HTTP adapter and adding one line to each registry.

```text
Server
├── PackRatServer
│   ├── AuthenticationService → shared AuthService, ApiKeyService, UploadKeyService and RBAC RoleService
│   ├── LocalAuthentication, OidcAuthentication, OidcProviders → the shared auth package
│   ├── AuditService → AuditLogEntity; AuditLog → the monitoring pages' audit pages
│   ├── ProfileService → user profile and API-key summary
│   ├── TransactionService → TransactionStore (database, BlobStore, Catalog) and module-supplied publishers
│   └── modules: MavenModule, NugetModule, NpmModule, PypiModule, ArtifactsModule, OciModule (each optional)
└── HttpServer → PackRatServer
    ├── RequestEntityManagers → one entity-manager fork per request, shared by gates and handlers
    ├── AuthController, LoginSessionGate, SessionCookie → local/OIDC sign-in, browser authorization and package credentials
    ├── OidcLoginFlow, OidcProvidersController → provider redirects, provider settings, roles and user-role assignment
    ├── PageRenderer → ui/views/shell.html and each page's content template
    ├── TransactionController, ProfileController, MonitoringController, UploadKeysController
    └── one HttpModule per enabled module: MavenHttpModule, NugetHttpModule, NpmHttpModule, PypiHttpModule,
        ArtifactsHttpModule, OciHttpModule
```

Every table is an entity class that finds its own rows through static methods taking an entity manager, such as `UploadKeyEntity.findActiveByKeyId(entityManager, keyId)`, is made by its own `create`, and is changed by assigning its fields, such as `key.revoke(at)`; the transaction stores what changed when it commits. The entry points (HTTP handlers, commands, the server's startup and cleanup) open the transactions, and every service takes the entity manager of the caller's transaction as its first parameter; nothing else queries the database.

Each controller receives the objects it uses through its constructor. Services are not hidden in global variables or attached to Express requests. `Server.close()` stops the HTTP listener and session pruning first, then lets `PackRatServer` stop its cleanup timer and wait for pending transactions and audit writes. A database is closed only by whoever created it.

The import rules behind this layering are written in `.dependency-cruiser.cjs` and checked by `pnpm run check`: `core/` imports only `core/`, modules build on the core and stay independent of one another, `server/` never imports `http/`, and only `http/` uses Express.

## Maven

```text
TransactionService → MavenTransactionPublisher → MavenReleaseRepository → CatalogReader
MavenCatalog → MavenReleaseRepository → validated publication records
```

Repositories translate package identities into paths. Callers do not navigate objects for groups, artifacts, or version folders. `MavenCoordinates` identifies a version.

`MavenCoordinates` checks identity and safe path parts. `MavenPom` parses Maven XML into a useful object. `MavenMetadata` builds the XML clients use to find versions.

`Transaction` and `TransactionService` own the shared lifecycle. `MavenTransactionPublisher` checks coordinates, POMs and checksums. Maven deploys to `/transactions/:id/maven/:repository/`; releases remain private until explicit commit. Snapshot versions are refused. Expiry includes the exact deadline: `now >= expiresAt`. See [transactions](transactions.md).

`MavenReleaseRepository` reads one repository's releases from the catalog: a package is `<groupId>/<artifactId>` and a version is the release version. It returns each release as a `MavenRelease` with its files, its publisher and the source it was built from, both from the publishing transaction, and what its POM declares; it generates `maven-metadata.xml` from them. `MavenRepositoryRegistry` keeps the names of the served repositories, saved as maven rows of the core `repositories` table. There is no second package index.

Download URLs remain unchanged. Uploads use the new common lifecycle; old unfinished transactions must be restarted. Names taken from requests are checked as single path segments by `src/core/namespace/path-segments.ts`; no module keeps files on disk of its own.

```typescript
import {MavenCoordinates} from "@/maven/maven-coordinates";

const coordinate: MavenCoordinates = new MavenCoordinates("com.example", "greeting", "1.0.0");
const bytes: Buffer | null = await server.maven!.registry.repository("releases").readFile(coordinate, "greeting-1.0.0.jar");
```

`MavenCatalog` reads published storage for both pages and JSON listings. It does not write a second package database.

Administrators delete one release or a whole package from its detail page. `MavenDeletionService` locks the repository,
requires zero recorded downloads, and refuses a release named by another live POM in the same repository. Package
deletion also refuses dependencies from outside that package. The file, version and download records are removed in one
transaction; audit history remains, and the ordinary blob sweep reclaims bytes only after nothing references them.

## Generic artifacts

`BuildInfo` validates the upload manifest with Zod. It creates `DeclaredArtifact` objects describing expected names, sizes, and SHA-256 hashes. `ArtifactFile` owns the received bytes and calculates their actual hashes.

`ArtifactTransactionPublisher` checks files against the staged `BuildInfo` as they are written and at commit, and refuses a version that is already published; it has no publish step, because the catalog record is the publication. `TransactionStore` keeps every transaction and its manifest in the database and the staged bytes in the `BlobStore`; at commit it records the published files in the `Catalog`. `ArtifactRepository` reads published packages through the core's `CatalogReader`, which lists a repository's packages, versions and live files and reads their blobs. Recoverable interrupted commits keep their staged blobs for retry.

`NugetPackage` owns an archive's `NugetManifest` and Nuspec text. A pushed or built package holds its bytes; a published one holds its catalog record, so search does not read archives, and `NugetRepository` reads its bytes from the blob store for a download. It names its catalog package (`key`), version (`versionKey`) and path (`archivePath`). Callers read `package.manifest.id`, `.version`, and other manifest fields directly. `NugetVersion` owns normalization and ordering, and `NugetCatalog` search. `NugetTransactionPublisher` checks pushed archives, refuses a published version and keeps each archive's Nuspec at commit; it has no publish step. The NuGet controller produces the protocol responses required by package clients.

## Python

Python code lives in `src/modules/pypi/`, its HTTP adapter in `src/http/modules/pypi/`, and its browser assets in `ui/public/pypi/`. `PypiModule` connects its repository, catalog, upload service, and controller. Its models check Python names, versions, distributions, and metadata.

`PypiTransactionPublisher` checks Twine uploads as they arrive and again at commit, where it keeps each archive's metadata through `PypiRepository`; it has no publish step, because the catalog record is the publication. Twine uses `/transactions/:id/pypi/main/`; pip reads the simple index and downloads distributions. `PypiRepository` reads projects, releases and files through the core's `CatalogReader`, rebuilds each `PypiDistribution` from the catalog row and the kept metadata, and records withdrawals. A withdrawn version stays downloadable by an exact version pin, but normal pip selection avoids it. Python rules stay separate from Maven and generic artifacts.

## OCI

`OciModule` exposes the standard `/v2` distribution API through `OciController`, while `/oci/main` is its logical mount
for upload-key scopes and accounting. `OciRepository` owns native resumable uploads, repository-specific blob and
manifest records, and mutable tag records. Equal content shares digest-addressed bytes in the module's `BlobStore`.
`OciManifest` validates image, artifact and index documents and separates blob references from child manifests and
referrer subjects. Publication checks every content descriptor before creating the manifest or moving its tag; subjects
may be absent, and subject metadata supports the referrers API. `OciRepository.catalog` reads all tags and manifests in
two queries for `OciPageController`, which renders the searchable `/oci-ui` repository catalog and tag or digest details
with download counts and pull commands. OCI uploads do not join the generic transaction lifecycle, and this version
deliberately has no content deletion or garbage collection.

## Authentication and authorization

`UserRecord` is the shared identity. Local passwords and OIDC each create a `LoginSessionRecord` through `AuthService`;
personal API keys authenticate directly without creating a session. `OidcProvider` handles discovery, code exchange,
token verification and provider logout, `OidcLoginFlow` coordinates database pending logins around network calls, and
`OidcProviders` rebuilds cached clients when settings change.

`RoleService.roleNamesOfLogin` combines directly assigned roles with the login's provider-group mappings;
`RoleService.roleNamesOfUser` gives a personal API key only directly assigned roles. `AuthenticationService` turns those
roles and the credential into PackRat's `Actor`. Only upload client keys may publish, using their repository paths.
`LoginSessionGate` owns browser access, administrator and CSRF checks; PackRat's package gate also accepts Basic, bearer
and NuGet key credentials.

`ApiKeyService` adapts the shared `ApiKeyAuthentication` and `ApiKeyRecord` to PackRat's single-active-download-key
profile while retaining the key id for audit records. `ApiKeyCredential` remains the generator and hash implementation
for PackRat's scoped upload keys. `SessionCookie` owns the fixed browser-session cookie behavior, and every request
receives an entity-manager fork before authentication.

Zod schemas stay beside the class that owns each document. The boundary validates outside JSON and constructs the domain object. Types inferred from schemas describe saved records and small operation results. Data-only results do not need classes with empty behavior. `Validation` supplies common rules and simple `{path, message}` errors.

## Pages and tests

Every browser page is a Mustache template under `ui/views/`. A controller loads its templates from the shared `PageRenderer` when it is built, so a missing template fails at startup, fills them from a typed view object it prepares, and hands the result to `PageRenderer.page()`, which places it in `ui/views/shell.html`. Templates escape every `{{value}}` with `HtmlPage.escape`; `{{{value}}}` is reserved for markup the server built itself. Profile and monitoring keep their small browser clients. No browser package cache, copied version model, or Maven details dialog remains.

All tests and test helpers live under the root `tests/` folder. See [project structure](project-structure.md).
