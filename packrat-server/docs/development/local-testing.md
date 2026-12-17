# Run PackRat locally

Local development signs in with accounts of the server, like any installation. `.env.dev` (ignored by Git) carries
the loopback settings:

```dotenv
HOST=127.0.0.1
STATIC_CACHE=false
```

`HOST` keeps the listener on loopback; do not expose this local server through a proxy or tunnel. On its first start
with an empty database the server prints a link where the first administrator, `admin`, chooses a password; open it
and you are signed in. After a build, run from `packrat-server/` to print a new one; `create-invite` makes more accounts, as
`docs/sign-in.md` describes:

```sh
DOTENV_CONFIG_PATH=.env.dev node -r dotenv/config dist/main.js auth reset-link admin
```

Package clients authenticate with keys: downloads accept a personal API key from the profile page, while all
publishing (Maven, generic, NuGet, Python, npm and OCI) requires an upload key. Sign in as an administrator and create
one on the Upload keys page (`/upload-keys`, linked in the sidebar); the revealed secret is shown once. Package
validation, transaction ownership and publication rules still apply.

With no `DATABASE_URL`, the database is SQLite in `packrat.db` under the data root (`packrat-server/` when
`PACKRAT_DATA_ROOT` is unset); the server creates and updates its tables when it starts. Set `DATABASE_URL` to a
`postgres://` URL to use Postgres instead, as described below. Deleting `packrat.db` and its `-wal`/`-shm` files
starts over with an empty database, and a new link for the first administrator.

## Run the application

With Node 22.13 or later and the project dependencies installed, run from the project root:

```sh
pnpm dev
```

Open http://127.0.0.1:3000, or the port set by `PORT` in your environment. All registered package modules (`maven`,
`nuget`, `npm`, `pypi`, `artifacts`, and `oci`) are enabled by default.

## Use Postgres instead of SQLite

Install Postgres.app, open it and click Initialize. Add its command-line tools to this terminal and create a role and
an empty database once:

```sh
export PATH="/Applications/Postgres.app/Contents/Versions/latest/bin:$PATH"
psql postgres -c "CREATE ROLE packrat WITH LOGIN PASSWORD 'packrat';"
createdb -O packrat packrat
```

Then set `DATABASE_URL=postgresql://packrat:packrat@127.0.0.1:5432/packrat` in `.env.dev`. The server creates its
tables in the empty database when it starts; the role needs no superuser access.

To run the tests against Postgres, create a second, disposable database and pass it explicitly; the test runner does
not load `.env`:

```sh
createdb -O packrat packrat_test
TEST_DATABASE_URL=postgresql://packrat:packrat@127.0.0.1:5432/packrat_test pnpm test
```

The tests drop and recreate everything in that database. Never point `TEST_DATABASE_URL` at data you want to keep.
