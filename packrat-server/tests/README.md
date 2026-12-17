<!-- this guide explains how the tests are organized and what setup is needed to run them. -->

# Tests

All tests and test support code live in this directory. Server tests mirror `src/` under `server/`; browser tests mirror `public/js/` under `browser/`. Shared test-only collaborators live in `support/`.

Run commands from the project root:

```sh
npm run check
npm test
npm test -- tests/server/modules/maven
npm test -- tests/browser
```

The equivalent `pnpm` commands can also be used. `npm run check` type-checks TypeScript tests with `tsconfig.tests.json` without emitting files. Production compilation includes only `src/`.

## Shared fixtures

`TestServer.create(database)` provides an Express app, a temporary data root, and the caller-owned test database. It resets the test database, injects explicit server configuration, and registers cleanup for the server and temporary files when the test finishes. Profile, monitoring, and root-package authorization tests use this fixture without changing process environment variables or reloading modules. Each suite closes its database in `afterAll`.

`TestServer.create` opens the server before returning it, so its Maven repositories are served; a test that builds `Main` itself calls `await server.core.open()` first. `publishMavenRelease` in `tests/support/maven/maven-test-release.ts` publishes a release of `com.example:demo` through a real transaction, with its checksums.

`tests/support/npm/npm-test-package.ts` packs npm tarballs as `npm pack` lays them out and builds the document `npm publish` sends. `tests/server/http/modules/npm/native-npm.test.ts` runs the real `npm` client against a listening test server whenever `npm` is on the path, with its own user config, global config and cache, so it never reads the user's npm settings or reaches the public registry.

## Test database

`TestDatabase` (`tests/support/test-database.ts`) gives each test file a database of its own: an in-memory SQLite
database by default, so `pnpm test` needs no database server. `reset()` creates the tables the first time and removes
every record before each test.

To run the same suite against Postgres, name a dedicated, disposable database in `TEST_DATABASE_URL`. The first reset
in each test file drops and recreates its `public` schema, so never point it at data you want to keep:

```sh
TEST_DATABASE_URL=postgres://packrat:packrat@127.0.0.1:5433/packrat_test pnpm test
```

Vitest runs test files sequentially because integration tests share the database and configure environment variables.
Raw SQL in tests goes through `TestDatabase.query`, which accepts `$1`-style placeholders, and must be written in SQL
both databases accept.

Python tests live in `tests/server/modules/pypi/` and `tests/server/http/modules/pypi/`, with all sample packages and client helpers in `tests/support/pypi/`. The optional real Twine/pip test uses `PACKRAT_PYPI_TEST_PYTHON`; see the [Python verification guide](../docs/pypi/README.md#verification).
