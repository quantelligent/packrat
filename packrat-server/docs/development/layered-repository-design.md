<!-- this proposes rebuilding PackRat as a transactional file store with package formats layered on top, and plans the move. -->

# Layered repository design

Status: proposal, being built. Steps 1–8 of the [plan](#plan) are done; [transactions.md](transactions.md) describes what runs today.

## Goal

PackRat should have one core: a transactional file store with a single namespace. Clients open a transaction, write files to paths in that namespace, and commit; on commit, all of its files become visible together or none do. Every write is checked against the permissions on its path. Packages and versions are universal concepts built on that store. Maven, NuGet, PyPI, npm and generic artifacts are modules: each owns a part of the namespace, and adds its own protocol, naming rules and validation there, but owns no storage of its own.

```text
 ┌──────────┬──────────┬──────────┬──────────┬──────────┐
 │  Maven   │  NuGet   │  PyPI    │  npm     │ generic  │   modules: protocol, naming, validation, index views
 ├──────────┴──────────┴──────────┴──────────┴──────────┤
 │ namespace: /<module>/<repository>/...                │   one tree; upload keys publish to parts of it
 ├──────────────────────────────────────────────────────┤
 │ catalog: package / version / file, tags              │   universal package concepts (SQLite or Postgres)
 ├──────────────────────────────────────────────────────┤
 │ transactions: open → write → commit / cancel         │   one container for any set of related writes
 ├──────────────────────────────────────────────────────┤
 │ blob store: file bytes addressed by SHA-256          │   immutable content
 └──────────────────────────────────────────────────────┘
```

Lower layers never import upper ones. The core does not know which modules exist; modules register the parts of the namespace they own.

## Where the code is today

The transaction lifecycle in `src/core/transactions/` already has no format logic in it. `Transaction`, `TransactionStore` and `TransactionService` run open → stage → validate → commit for every format that uses them, and each format plugs in through the `TransactionPublisher` interface (`ArtifactTransactionPublisher`, `MavenTransactionPublisher`, `PypiTransactionPublisher`). The layering this document proposes starts from that.

When this was written, six things fell short of it; the [plan](#plan) fixes them in turn:

1. **Transactions cover staging, not storage.** A commit hands staged files to the format, which writes them into its own store: `ArtifactRepository`, `MavenReleaseRepository`, `PypiRepository` or `NugetRepository`. Each store has its own directory layout and its own "this version already exists / this receipt belongs to that transaction" logic. A commit that writes several files is therefore not atomic: [transactions.md](transactions.md#state-and-recovery) notes a Python batch or a generic package and its NuGet archive can become visible in parts.
2. **A transaction belongs to one format and one package version.** It is opened with a format and a format-specific start document (`{"format":"maven","repository":"releases"}`), which the service passes on untyped to the format's `initialize`. Its identity is fixed by the start document or the first upload, so a multi-module Maven build or a Python monorepo needs one transaction per package.
3. **Every format checks permissions its own way.** Each publisher has its own `requirePermission`: Maven and generic consult the authorization policy, PyPI demands an upload key, and PyPI project ownership is a separate `owner.json` per project.
4. **NuGet bypasses the lifecycle.** `dotnet nuget push` writes straight into `NugetRepository`; the NuGet module has no transaction publisher. NuGet only borrows transaction ids for publication receipts when generic artifacts generate a NuGet archive.
5. **The core knows the formats.** `TransactionFormat` is the closed list `"generic" | "maven" | "pypi"`. The identity is already universal: `{name, version}`, where a name with several parts joins them with `/`, as Maven's `com.example/demo`.
6. **Formats reach into each other.** Committing a generic artifact also writes a NuGet archive through `NugetRepository`.

## The core

### Namespace

Everything PackRat stores lives in one tree of paths:

```text
/<module>/<repository>/<path the module defines>

/maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar
/pypi/main/demo/1.0.0/demo-1.0.0-py3-none-any.whl
/nuget/main/demo/1.0.0/demo.1.0.0.nupkg
/artifacts/main/demo/1.0.0/payload.zip
```

A **repository** is a mount: a node at `/<module>/<repository>` that one module owns, with that module's configuration. A second Maven repository is another mount, such as `/maven/thirdparty`, and needs no code. The tree has a fixed depth down to the repository, so URLs, permissions and the catalog stay predictable; this can be loosened later if a real need appears.

Below its mounts a module decides the layout. It maps its native names to paths (PyPI normalizes project names, NuGet lower-cases ids, Maven splits a groupId into directories) so the core only ever sees canonical paths. A module writes only under its own mounts.

### Permissions

Publishing is permitted by **upload keys**. An administrator creates a key on the Upload keys page and chooses the repositories it may publish to: namespace paths such as `/maven/releases` and `/pypi/main`, or `/` for every repository. A client uses the key to open a transaction and write files; a key may write a file when one of its repositories is the file's path or contains it.

- **The core checks every write**, before the module sees the file, and checks again at commit, since an administrator may have revoked the key or changed its repositories while the transaction was open.
- **A transaction belongs to the key that opened it.** Another key, even one allowed to publish to the same repositories, cannot write to it, commit it or cancel it.
- **Repositories are the unit, paths are the mechanism.** A key's repositories are paths, so a key can also be limited to part of a repository, such as `/maven/releases/com/example` for one Maven group or `/nuget/main/demo` for one NuGet package. Python files are written flat under `/pypi/main`, so a Python key covers the whole repository.
- **No package ownership.** Who may publish a package is decided only by the key's repositories; PyPI's "the first publisher owns the project" is gone.
- **No repository is readable anonymously.** Every path under a repository needs a signed-in user or a key; any of them may read every repository. Personal keys from the profile page are download-only.

### Database

PackRat is distributed as a Docker container, so it runs on **SQLite by default**: the database is a file under the data root, next to the blobs, and one volume holds everything. **Postgres is an option**, chosen by configuration (`DATABASE_URL=postgres://…`), for installations that want several server processes; those also need shared blob storage.

The database follows YardDog's MikroORM pattern, with one addition: YardDog runs only on SQLite.

- **One data model for both, through MikroORM.** Each table is a plain entity class, such as `CatalogFileEntity`, described by an `EntitySchema` constant in the same file (no decorators); services turn entities into the shapes their callers use. Records and repositories import MikroORM's driver-neutral packages (`@mikro-orm/core`, `@mikro-orm/sql`), never a driver's, so nothing outside the database class depends on which database it runs on. Raw SQL is kept for the few set-based queries that need it, such as the blob sweep, written in SQL both databases accept.
- **One database class at the root.** `src/database.ts`, beside `main.ts`, opens SQLite or Postgres from configuration and registers the schemas of the core and of every module, as the lowest common ancestor of all of them. It is imported only by the code that assembles the server; every feature receives an `EntityManager` and never imports it.
- **A record reads and writes its own rows** (rules 40 and 41 of `AGENTS.md`). Finding and listing rows are static methods of the entity class, such as `CatalogFileEntity.findLive(entityManager, path)`; a record is made only by its static `create`, which persists it, and is changed by assigning its fields or through a method named after the change, such as `key.revoke(at)`; the transaction stores what was made and changed when it commits. No record method forks, flushes, starts a transaction or writes with `insert`, `upsert`, `nativeUpdate` or `nativeDelete`. There are no repository classes holding queries; the shared auth and RBAC records (`UserRecord`, `RoleRecord`, `UserRoleRecord`) follow the same rules. `PostgresRow` and the hand-written SQL are gone.
- **The entry point opens the transaction** (rule 43). An HTTP handler, a command (an import, the auth tool), the server's startup and its cleanup timer each open one `entityManager.transactional(...)` and pass its entity manager to the services they call, which take it as their first parameter and never fork it, flush it or open a transaction of their own. A handler reads and writes in the transaction and answers after it has committed. The audit log and the download counters are written after the request, each in a transaction of its own. In-process locks are gone: a commit locks its transaction's row and its repositories' sequence counters in the database.
- **Every record's key is a generated id** (rule 47). A record that people name, such as a Maven repository, and a record that joins or counts others, such as an upload key's repository, a repository's commit, its sequence counter or a file's download count, has a UUID `id` as its primary key and a unique index on the values that identify it, and other records refer to it by that id: catalog packages, files, commits and sequence counters, download counts and an upload key's places hold a `repository_id`, never a repository's path or name. Content hashes stay keys.
- **No query per item of a list** (rule 54). A page or a commit reads what it needs for a whole list in a fixed number of queries, through batch methods beside the single ones (`CatalogReader.versionsByPackage`, `filesByVersion`, `filesAt`, and the records' `listBy…s`), and matches the rows up in memory.
- **The schema comes from the entity schemas.** Until PackRat is released, the server updates the tables to match the entity schemas when it starts (`orm.schema.update()`), as YardDog does, and `schema.sql` and the numbered upgrade scripts are deleted. Generated migrations replace this when there are installations to upgrade.
- **Foreign keys stay.** A reference to another record, such as a catalog file's version or a staged file's transaction, is declared as a many-to-one relation mapped to the referenced id (`mapToPk`), so the record holds a plain id, as YardDog's do, while the database still enforces the foreign key. Only the owning side is mapped; no record carries a collection of the records that refer to it. SQLite enforces foreign keys only when they are switched on for the connection; MikroORM's SQLite connection does so, and a test checks it.
- **No database triggers, for anything.** The application sets `updated_at`, and audit records are protected by the application never updating or deleting them, not by the database.
- **No database-specific types or functions.** UUIDs are generated by the application; lists become tables, such as the places an upload key may publish to in `upload_key_repositories`; dates use the ORM's date type.
- **Locks that work on both.** Each repository's next catalog sequence number is a counter row updated inside the commit's database transaction, instead of a Postgres advisory lock. SQLite takes one writer at a time, which serializes commits; Postgres row locks do the same per row.
- **Unused tables are not carried over**, such as the historical Maven reporting tables.

Tests run on an in-memory SQLite database by default, one per test file, with no database server to start, and against Postgres on demand and in CI. The SQL shown in this document is written in Postgres terms; the entity schemas define the same tables for both.

### Blob store

File contents are stored once, under their SHA-256 hash, at `<dataRoot>/blobs/ab/abcdef…`, and never change. Writing a blob that already exists is a no-op. An upload streams into a temporary file while it is hashed; the file is flushed to disk (`fsync`), renamed into place, and its directory flushed too, so a blob is either complete and durable or absent, and an acknowledged upload survives a crash.

This gives:

- **Cheap copies.** Two versions, repositories or promotion levels that hold the same file share one blob. Promoting or re-publishing never copies bytes.
- **Safe retries.** Re-uploading the same file after a dropped connection writes nothing new.
- **Integrity for free.** Every file served can be checked against its name.
- **Commit writes no files.** Bytes are in place before commit starts, so publication is only a database change.

Blobs nothing refers to are removed by a periodic sweep, never inline, so a concurrent transaction that is about to refer to a blob cannot lose it. A blob is kept while a catalog file row or a staged file of an open transaction refers to it, and for a grace period after it was written that is longer than a transaction may stay open, so an upload in progress is never swept.

The storage directory is no longer a browsable copy of the repositories, and nothing serves it directly: every download needs a key (see [Permissions](#permissions)), and index documents are generated from the catalog. A download is authorized and counted by the server, which then streams the blob; behind nginx it can hand the file over with `X-Accel-Redirect` so nginx sends the bytes. The UI and a CLI listing replace looking at the directory. If a browsable copy is ever needed, an export command can write the published files in their native layouts as hard links to the blobs; it is a one-way copy that the server never reads back.

### Transactions

A transaction is a container for a set of related writes, and nothing else. It has no format, no target and no package identity. A client opens one with no request body, writes files to paths, and commits or cancels it. Only the principal that opened it can write to it, inspect it, commit it or cancel it.

Each write goes to a path in the namespace. The core finds the mount the path falls under, checks that the transaction's principal may write there, and hands the file to that mount's module to inspect. If both accept it, the core stores the blob and records `path → blob` in the transaction; nothing is visible outside the transaction until commit.

A transaction may also remove a published path: the removal is staged like a write and takes effect at commit, recorded and attributed like any publication. Which modules allow removal, and of what, is module behavior. No module needs it yet. Withdrawing a Python release (PEP 592's "yank") is not a removal: its files stay installable for exact pins, so it is a mark the module keeps on the version, not a change to the files.

One transaction may write under several mounts and several package versions: all modules of a Maven build, a Python monorepo's projects, or a .NET library's NuGet package beside a generic bundle of its documentation.

#### Staging

A transaction lives for many HTTP requests, possibly hours, and no database transaction spans requests. Staged state is ordinary committed rows plus write-once blobs:

```sql
CREATE TABLE transactions (
    id            UUID PRIMARY KEY,
    owner_id      TEXT NOT NULL,          -- key:<uploadKeyId> or user:<userId>
    actor_label   TEXT NOT NULL,
    status        TEXT NOT NULL,          -- open, committed, cancelled, expired
    github_commit TEXT,
    github_repo   TEXT,
    error         TEXT,                   -- the last refusal, while the transaction stays open
    created_at    TIMESTAMPTZ NOT NULL,
    expires_at    TIMESTAMPTZ NOT NULL,
    committed_at  TIMESTAMPTZ
);

-- the transaction's manifest: one row per staged write or removal, upserted by each request
CREATE TABLE transaction_files (
    transaction_id  UUID NOT NULL REFERENCES transactions (id),
    path            TEXT NOT NULL,        -- full namespace path, such as /maven/releases/com/example/...
    operation       TEXT NOT NULL,        -- write or remove
    sha256          TEXT,                 -- the blob, for a write
    size            BIGINT,
    package_name    TEXT NOT NULL,
    package_version TEXT NOT NULL,
    received_at     TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (transaction_id, path)
);
```

An upload request streams the bytes into the blob store, then upserts its `transaction_files` row in a short statement of its own. Writing a path again replaces its row; a stale file, such as an old checksum, is deleted. Nothing outside the transaction can see a staged file: downloads read the catalog, and a blob no catalog row refers to cannot be reached. Staged state survives a server restart like any other row.

The manifest is kept after commit as the permanent record of what the transaction published, so "what did this CI run publish" is a query on it, and catalog rows point back to it.

#### Commit

Slow work happens before the database transaction, and the database transaction itself is short:

1. Group the staged files by mount, and within a mount by the package version each module said the file belongs to.
2. Check again that the committing key may write every path.
3. Ask each module to validate each of its groups as a whole, such as Maven requiring a POM, reading the staged bytes from blobs. Modules add no files of their own: a transaction publishes exactly the files its client wrote.
4. Open one database transaction. Lock the transaction's row, so two commits of it cannot overlap, and lock every package version it touches, in a fixed order so two commits cannot deadlock; on SQLite the single writer does this by itself. Check under those locks that each version still accepts these files, insert the catalog rows, record removals, and set the transaction to `committed`.

Either all of it becomes visible at that moment, or none of it does. "Committed" and "visible to downloads" happen together, because the status and the catalog rows change in one database transaction. If another transaction published the same version between validation and the insert, the commit is refused with 409, nothing changes, and the transaction stays open for the client to fix or cancel. A client whose connection dropped after commit retries, finds `committed`, and gets the saved result. Cancelling is always safe, because an uncommitted transaction has published nothing. The locks are database locks, so with Postgres several server processes can write.

The states are `open → committed / cancelled / expired`. The `committing` and `failed` states existed only because publication into per-format stores happened in many steps and could stop partway; they, the cleanup that retried interrupted commits, and the per-format publication receipts and provenance files were removed once the last module had moved to the catalog (see the [plan](#plan)).

A module plugs in through these hooks:

| Hook | Called when | Purpose |
| --- | --- | --- |
| `inspect(path, file)` | each write under the module's mounts | parse and check one file; say which package version it belongs to and which staged files it makes stale, such as old checksums |
| `validate(group)` | commit, before the catalog write | check one package version's files as a whole |
| `publish(group)` | commit, inside the catalog transaction | return the catalog rows and tag moves to record |

`publish` returns data instead of writing files, so the core decides when everything becomes visible. Until every module has moved, `publish` is the optional step that copies a group into a module's own store; a module that reads from the catalog, as generic artifacts do, has none, and a transaction whose modules all lack it goes from `open` straight to `committed`. Each module also says whether its versions are sealed, and the catalog refuses, under the commit's database transaction, a sealed version that another transaction published. There is no `initialize`: with no start document there is nothing to read when a transaction opens.

### Catalog

The catalog lives in the database and holds the universal package concepts:

| Concept | Key | Notes |
| --- | --- | --- |
| package | repository, name | a name with several parts joins them with `/`: Maven `groupId/artifactId`, npm `@scope/name` |
| version | package, version | the version string as the module normalized it, the name and version as the client wrote them (such as a NuGet id's casing), and a sort key the module computes |
| file | path | points at a blob; records size, media type, and the transactions that added and removed it |
| tag | package, tag | a movable pointer to a version: npm dist-tags, Maven `latest` / `release`, a promotion level |
| commit | id; unique repository, seq | one row per committed transaction per repository it wrote to |

Every repository a module serves is a row of the `repositories` table (`RepositoryEntity`): a generated id, the module's name and the repository's name, unique together. The server makes the rows of its mounts when it opens, and an administrator's new Maven repository is made with its row. Every record that belongs to a repository refers to it by its id in a `repository_id` column, so a repository's name is kept in one place.

A package version is identified by `{repository, name, version}`. Anything format-specific, such as a wheel's platform, belongs to the module, not to the identity.

An ordinary withdrawal keeps the file row and records the transaction and sequence number that removed it. The later
safety-checked Maven deletion feature deliberately removes the selected rows instead:

```sql
CREATE TABLE catalog_files (
    id               BIGSERIAL PRIMARY KEY,
    repository_id    UUID NOT NULL REFERENCES repositories (id),
    version_id       BIGINT NOT NULL REFERENCES catalog_versions (id),
    path             TEXT NOT NULL,       -- full namespace path
    sha256           TEXT NOT NULL,
    size             BIGINT NOT NULL,
    media_type       TEXT,
    added_txn        UUID NOT NULL,
    added_seq        BIGINT NOT NULL,
    removed_txn      UUID,
    removed_seq      BIGINT
);
-- at most one live file per path: files are never replaced
CREATE UNIQUE INDEX catalog_files_live_path ON catalog_files (path) WHERE removed_seq IS NULL;
```

That gives:

- **"Files are never replaced" is enforced by the database.** The partial unique index admits one live row per path; committing the same path with the same bytes is recognized before the insert and is a no-op.
- **Withdrawal keeps history.** Withdrawing or unlisting sets `removed_txn` and `removed_seq` instead of deleting, so what a repository held at any sequence number can be reconstructed.
- **Who published what is a query.** Every file names the transaction that added it, whose manifest and owner say which key, from which build. This replaces today's per-format `publication.json` receipts and provenance files.
- **A change feed per repository.** Each committed transaction takes the next sequence number in every repository it wrote to, so "what changed since seq N" serves mirroring, cache invalidation and NuGet's catalog API.

The size and hash are copied from the manifest into the file row so downloads read one table.

### Rules the core enforces, and rules modules choose

Formats differ on what may change after publication, so the core offers a small set of rules and each module picks:

| Rule | Core behavior | Used by |
| --- | --- | --- |
| files are never replaced | committing a path that exists with different bytes fails; with identical bytes it is a no-op | every module |
| files may be removed | a transaction may withdraw a published path; its row records the removal and stays | none yet; deleting a published file, if it is ever wanted |
| versions accept more files | a later transaction may add new paths to an existing version | PyPI (one wheel per platform from separate CI jobs), Maven release attachments |
| versions are sealed | a later transaction for an existing version fails | NuGet, npm, generic |
| tags move | a tag points at one version and moves atomically on commit or by request | npm dist-tags; Maven snapshots and promotion levels, if they return |

Version ordering and normalization are module behavior, not core behavior. The core stores the normalized string; the module supplies how to normalize it (PEP 440, NuGet lower-casing) and how to compare two versions (Maven, PEP 440, SemVer, NuGet), and the catalog stores a sortable key the module computes on commit.

## Modules on top

A module owns:

- **Its mounts.** The repositories under `/<module>/`, and their configuration.
- **Its protocol.** The HTTP routes its native client speaks, translated into transaction writes on the way in and catalog reads on the way out. A native client uploads through a transaction URL that ends in the mount, such as `/transactions/<id>/maven/releases/` for `mvn deploy` or `/transactions/<id>/pypi/main/` for Twine; the client's own paths are appended below it.
- **Naming.** How its native names and versions map to paths, and how it normalizes them.
- **Validation.** What a complete, well-formed package version is.
- **Its own records.** Facts only the module needs, in tables of its own that refer to catalog rows by foreign key or are keyed by a file's SHA-256: PyPI keeps the metadata read from each archive and its withdrawals, NuGet the Nuspec of each archive, and Maven the names of its repositories. Records derived from a file's bytes are written when the commit is validated, before the file is visible, so they are never missing for a published file.
- **Index views.** The documents its clients read to discover packages, generated from the catalog on request (and cached) instead of stored: `maven-metadata.xml`, the PyPI simple index, NuGet registration pages, npm packuments. Today each format writes and updates these files itself, which is where most of its bookkeeping comes from.

How each module maps on:

| Module | Package | Version | Notes |
| --- | --- | --- | --- |
| generic | name | version | sealed; `buildinfo.json` is a file written into the version like any other, and validation checks the version's files against it |
| PyPI | normalized project name | normalized PEP 440 version | accepts more files; the simple index is a view; a withdrawal is a mark on the version |
| NuGet | lower-cased id | normalized version | sealed; a push opens, writes and commits a transaction in one request, with the same rules as any other |
| Maven | `groupId/artifactId` | release version | sealed; `maven-metadata.xml` and checksums are views. Snapshots and promotion are not supported today; if they return, each snapshot build is its own version with an `X-SNAPSHOT` tag pointing at the newest, and promotion levels are tags |
| npm | name in optional scope | SemVer | sealed; dist-tags are tags; the packument is a view |

Modules never write into one another's mounts, and none makes files from another's: a generic package is only a generic package, and a NuGet package is only what was pushed. A build that wants both writes each to its own mount in one transaction, so both become visible at the same commit.

## What gets better

- **Atomic commits.** A multi-file publication becomes visible at once, or not at all; the partial-visibility caveat in [transactions.md](transactions.md#state-and-recovery) goes away.
- **One permission model.** Who may publish where is the set of repositories on each upload key, checked by the core for every module, instead of a different check in each publisher.
- **Transactions fit real builds.** One transaction can publish every package a build produces, across package versions and modules.
- **No format in the core.** Transactions carry no format and no start document; the mount a path falls under decides which module handles it.
- **One set of publication rules.** "Version exists", "same bytes are a no-op" and receipts live in the core once, instead of in four stores.
- **New modules are small.** Adding npm means a protocol adapter, naming rules, validation and its index views; no storage or permission code.
- **Cross-module features come for free.** Search, audit, download statistics, retention and "what did this CI run publish" work across every module because they read one catalog.
- **Multiple server processes, with Postgres.** The database decides commits and blobs are write-once, so an installation on Postgres with shared blob storage can run several server processes. The default SQLite installation is one process.

## Costs and open questions

- **Storage consolidation.** Packages are kept in the blob store and catalog rather than per-format directory layouts.
- **Files are no longer browsable on disk.** Blobs named by hash are opaque. An earlier transactional file store kept files by path so that a static file server could serve them; here every download needs a key and index documents are generated, so that is not possible anyway. The UI, a CLI listing and an optional export command replace it (see [Blob store](#blob-store)).
- **SQLite's limits.** One writer at a time, and the database file must sit on a local disk, not a network share. Both suit one container; an installation that outgrows them moves to Postgres. SQLite runs on Node's built-in `node:sqlite` (Node 22.13 or later), so the image needs no native module.
- **Blob store backend.** Start with the local filesystem. The blob store interface should be narrow enough (put, get, exists, delete) to add S3-compatible storage later without touching modules.
- **Large uploads.** Hashing while streaming is cheap, but an upload that is cancelled leaves a blob for the sweep to remove; the sweep needs a grace period longer than the longest transaction.
- **In-flight transactions at the switch.** Transactions still open in `upload-transactions/` when step 5 shipped were discarded, not converted.
- **A commit hash chain.** A commit can be hashed together with its parent, so history is tamper-evident. Not needed now; the commit table can gain the column later.
- **Index view caching.** Generated views must be invalidated on commit and on tag moves. A version counter per package works on both databases; Postgres `NOTIFY` is an option there.
- **Read permissions.** Downloads need a signed-in user or a key, and any of them may read every repository. Whether reads should also be limited to paths, for example per key or per sign-in group, is open; anonymous reads are not wanted.

## Plan

Each step leaves the server working and shippable on its own.

1. **Mount the existing repositories in one namespace.** Give every repository a path, `/<module>/<repository>`, and route uploads and downloads by it. Existing storage stays where it is. *Done:* `Mount` in `src/core/namespace/`; Maven at `/maven/<name>`, and `/pypi/main`, `/nuget/main`, `/artifacts/main`.
2. **Make transactions containers of writes.** Remove `format`, the start document and `initialize`; route each write to the module owning its mount, and group writes by package version at commit, so one transaction can span package versions and mounts. Publication still writes into the per-format stores. *Done:* each staged file records its package version, `Transaction.groups()` groups them for commit, and source information (`githubCommit`, `githubRepo`) is a property of the whole transaction.
3. **Move permissions onto paths.** Give each upload key the repositories it may publish to, check them on every write and at commit, and replace each publisher's `requirePermission` and PyPI's `owner.json`. *Done:* keys carry `repositories`, `Actor.canWrite` checks a path, and a transaction belongs to the key that opened it. Every repository path needs a signed-in user or a key to read.
4. **Move NuGet push onto the lifecycle.** A push opens, writes and commits one transaction in a single request. *Done:* `NugetTransactionPublisher` checks and publishes archives through publication receipts, and the push controller runs a transaction per push.
5. **Build the core store.** Add the blob store; move transaction records and their manifests from `transaction.json` into the `transactions` and `transaction_files` tables, with staged bytes written to blobs instead of a staging directory; add the catalog tables and the commit path that writes catalog rows, behind the transaction API. Modules not yet moved read their staged files from blobs and still publish into their own stores, so `committing`, cleanup retries and receipts stay for now. *Done:* `BlobStore` in `src/core/storage/blobs/`, `Catalog` in `src/core/catalog/`, and a database-backed `TransactionStore` with the `transactions`, `transaction_files` and `catalog_*` tables. The parts that only a moved module needs are left for the module steps: removal as a transaction operation (PyPI), tags, the original-casing name and sort key on versions, media types on files, and database locks on package versions in place of the in-process ones.
6. **Adopt MikroORM, with SQLite by default and Postgres as an option.** Add MikroORM with both drivers, choose the database from configuration, move the database class to `src/database.ts`, write a record class and entity schema for every table, update the schema at startup instead of `schema.sql` and the upgrade scripts, and port every repository class to the entity manager behind its existing interface: users, API keys, upload keys, browser sessions, audit logs, download statistics, transactions and the catalog. Replace triggers, Postgres arrays, `gen_random_uuid()` and advisory locks as described under [Database](#database); drop the historical Maven tables. Tests run on SQLite by default and on Postgres on demand. Add a Dockerfile whose `/data` volume holds the database file and the blobs. *Done:* `src/database.ts` opens SQLite (`node:sqlite`, with a write-ahead log for a file) or Postgres; entity classes and schemas sit beside each feature's repositories; repositories fork the entity manager per operation through `entity-managers.ts`, keeping an enclosing database transaction; `schema.sql` and the upgrade scripts are gone; `docker/Dockerfile` builds an image with a `/data` volume. Test files that reload modules with `vi.resetModules()` cannot share the test database, because the ORM knows entities by their class. *Since then* the records find and store themselves and the services fork the entity manager, as described under [Database](#database); `entity-managers.ts` and the repository classes are gone.
7. **Move generic artifacts onto the core store**, and stop making a NuGet package from every generic package. *Done:* `ArtifactRepository` reads packages, versions and files through the core's `CatalogReader` and the blob store, and builds the version ZIP from blobs; `ArtifactTransactionPublisher` has no publish step and refuses a published version (`version_exists`), which the catalog checks again for every module that seals its versions; a commit with no copying step goes straight from `open` to `committed`, and stays open when refused. The package metadata endpoint (`PUT …/packages/<package>/metadata`), which nothing used, and the artifacts module's `dataRoot` setting are gone.
8. **Move PyPI**, generating the simple index from the catalog. *Done:* Python files are read from the catalog and blobs, and the module copies nothing at commit, so a transaction's Python files become visible together; a file name published with other bytes is refused (`file_already_exists`) and the transaction stays open. The archive metadata the index and pages need is kept in `pypi_file_metadata` under each file's SHA-256, written at validation; withdrawals are `pypi_withdrawals` rows with a foreign key to the catalog version, not file removals. `CatalogReader` reports each file's publisher and commit time and each version's id. The module's `packagesRoot` setting is gone.
9. **Move NuGet**, generating its registration and flat-container documents from the catalog. *Done:* archives are read from the catalog and blobs, and the module copies nothing at commit; a published version is sealed, so a second push of it is refused (`version_exists`) by the module and again by the catalog. A package is named by its lower-cased id and a version by its normalized, lower-cased form (`1.0` and `1.0.0.0` are both `1.0.0`), which is also how flat-container and registration URLs name it; the original id and version are read from the Nuspec. The Nuspec of each archive is kept in `nuget_nuspecs` under the archive's SHA-256, written at validation, so search, registration and the browser never open archives. The module's `packagesRoot` setting and its publication receipts are gone.
10. **Move Maven.** Without snapshots and promotion it is a sealed-version module like NuGet; `maven-metadata.xml` and checksums become views. *Done:* releases are read from the catalog and blobs, and the module copies nothing at commit, so no module has a publish step left and no transaction enters `committing`; a published release is sealed (`version_exists`). A package is named `<groupId>/<artifactId>` and a version is the release version. What a release declares (packaging, name, licenses, dependencies) is read from its published POM, and who published it and the source it was built from from the publishing transaction, which `CatalogReader` now reports for each version; `provenance.json` is gone. `maven-metadata.xml` and its checksums are generated on request; the `.sha1` and `.md5` files Maven uploads for every other file stay ordinary published files, checked against their file when they arrive. The repositories are the maven rows of the core `repositories` table, read by `PackRatServer.open()` before the server serves and seeded with `releases`, and the repositories page adds rows. The module's `packagesRoot` setting and the repository discovery on disk are gone.
11. **Remove the per-format stores** once every module reads and writes through the core, together with the `committing` and `failed` states, the cleanup that retries interrupted commits, and publication receipts and provenance files. Then add npm as the first module built on the core from the start. *Done:* a transaction is `open`, `committed`, `cancelled` or `expired`, and has no `error`; a commit validates its groups and writes the catalog, and a refused one stays open. `TransactionPublisher` has no publish step, `TransactionStore` no publishing folder, and cleanup only expires open transactions and sweeps blobs. `DirectoryStore` is gone; the two name checks modules still use are `src/core/namespace/path-segments.ts`. The CLI no longer knows the removed states. npm is the module `src/modules/npm/` at `/npm/main`: `npm publish` and `npm install` work against it with an upload key as the registry's `_authToken` (sent as a bearer token), and a publish to a transaction's npm URL is only staged, so a workspace's packages commit together. The manifest of a version is the `package.json` inside its tarball, kept in `npm_manifests` under the tarball's SHA-256 with the SHA-1 and SHA-512 npm checks; the package document is generated from the catalog on each request, with the highest release as `latest`. A version is sealed. Repository paths parse their own request bodies, so npm's publish documents are not held to the 2 MB of other JSON requests. The browser pages at `/npm-ui` list the packages and show each version, read from the same catalog and manifests. Dist-tags other than `latest`, deprecation and unpublishing are left for later.
