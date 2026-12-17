<!-- this documents the exact HTTP conversation between the mvn client and a Maven repository during dependency resolution of releases, and how PackRat answers each step. -->

# Maven resolution protocol

This page describes what the `mvn` client sends when a build **downloads** artifacts from a Maven repository —
resolving dependencies, parent POMs, and plugins — and what the repository answers. The upload direction is covered
in [Maven deployment protocol](maven-deployment-protocol.md); the endpoint list is in
[Maven endpoints](maven-endpoints.md). Behavior below is verified against maven-resolver 1.6/1.9 and Maven core
3.8/3.9 sources; version differences are called out.

Examples resolve `com.example:demo:4.0-build-123` against PackRat at `https://packrat.example.com`, whose
default repository lives at `/maven/releases`. PackRat hosts releases only; it serves no snapshots, so a
`-SNAPSHOT` dependency must come from another repository.

## Before any request: the local repository decides

Resolution is **local-first**. For every artifact the build needs, the client checks `~/.m2/repository` before any
network traffic:

- A release artifact present locally is used with **zero remote requests** — there is no freshness re-check for a
  found release file.
- Tracking files decide what "present" means. `_remote.repositories` records which repository id each cached file
  came from; a file cached from `central` but requested only from a repository named `packrat` counts as **absent**
  and is re-verified remotely (with a HEAD — see below). Files installed by `mvn install` are always accepted.
- **Update policies** gate every re-check: `always`, `daily` (default for both releases and snapshots),
  `interval:X` (minutes), `never`. `-U`/`--update-snapshots` forces `always` for the whole build; `-nsu` forces
  `never`. Where session and repository policies differ, the more aggressive one wins.
- **404s are cached** in `<file>.lastUpdated` touch files (and `resolver-status.properties` for metadata), keyed by
  repository id. Until the update interval passes, the cached "not found" is replayed without any request; `-U`
  clears through this.

A `<mirror>` in `settings.xml` rewrites all of this before the wire: with `mirrorOf: *` the client talks only to the
mirror URL using the mirror's `<server>` credentials, and the original repository URLs never appear in requests.
Maven ≥ 3.8.1 also blocks plain-HTTP repositories client-side by default, before any request is sent.

## Authentication during resolution

Resolution traffic is GET/HEAD only, and GETs are never preemptively authenticated — on Maven 3.8 (wagon) and
Maven 3.9+ (resolver transport) alike. The first request to a protected repository goes out without credentials:

```
GET /maven/releases/com/example/demo/4.0-build-123/demo-4.0-build-123.pom

HTTP/1.1 401 Unauthorized
WWW-Authenticate: Basic realm="PackRat Artifact Repo"
```

The client retries with `Authorization: Basic ...` and authenticates subsequent requests from its auth cache. This
is the same handshake as deployment, but note the asymmetry: on Maven 3.9+ a *deploy* may never show it (PUTs are
preemptively authenticated), while a *resolution* always does.

## Release resolution flow

### Fixed version — no metadata read

When the dependency version is an exact string (`4.0-build-123`), the client needs no metadata at all. If the file
is not usable locally, it downloads the file and then its checksum sidecars:

```
GET /maven/releases/com/example/demo/4.0-build-123/demo-4.0-build-123.pom
GET /maven/releases/com/example/demo/4.0-build-123/demo-4.0-build-123.pom.sha1
GET /maven/releases/com/example/demo/4.0-build-123/demo-4.0-build-123.pom.md5
GET /maven/releases/com/example/demo/4.0-build-123/demo-4.0-build-123.jar
GET /maven/releases/com/example/demo/4.0-build-123/demo-4.0-build-123.jar.sha1
GET /maven/releases/com/example/demo/4.0-build-123/demo-4.0-build-123.jar.md5
```

- **File first, checksums after**: each checksum GET is issued after its file's GET completes, to validate what was
  downloaded. A 404 on a checksum sidecar is tolerated.
- **Checksum policy** defaults to `warn` — a mismatch logs a warning and the artifact is accepted. `fail`
  (per-repository, or `-C` globally) aborts the build instead; `-c` is the lax global switch.
- **No HEAD** in the normal path. The one HEAD case: the file exists locally but is tracked against a repository id
  not in the current build, so the client re-verifies existence with `HEAD <file>` (no body, no checksums).
- **Smart checksums**: if the GET *response* carries checksum headers (`x-checksum-sha1`, etc.), the client skips
  the sidecar GETs entirely. PackRat does not send these headers, so the sidecar GETs above are what its access log
  will show. PackRat serves release sidecars as stored files — the same ones verified at commit time.

### Version ranges, LATEST, RELEASE — metadata first

A range (`[4.0-build-1,4.0-build-999]`), `LATEST`, or `RELEASE` requires the version list, so the client fetches
artifact-level metadata before choosing a concrete version:

```
GET /maven/releases/com/example/demo/maven-metadata.xml
```

`RELEASE` reads `<versioning><release>`; `LATEST` reads `<latest>` (falling back to `<release>`); a range matches
against `<versioning><versions>`. A single-version "range" like `[4.0.3]` skips metadata entirely. The metadata
fetch is update-policy gated (`daily` by default) and cached in the session, so one metadata GET serves every
range/LATEST/RELEASE lookup for that artifact in the build. Once a concrete version is chosen, resolution proceeds
exactly as the fixed-version flow above.

## Cross-cutting wire behavior

- **POMs before JARs.** Dependency-graph building resolves every POM (dependencies, parents, relocations) before
  any JAR is requested, so server logs show a wave of `.pom` GETs followed by a wave of `.jar` GETs.
- **Relocation.** If a fetched POM contains `<distributionManagement><relocation>`, the client rewrites the
  coordinates and re-fetches the POM at the new location (with cycle detection); everything after uses the
  relocated coordinates.
- **Parallelism.** Maven 3.9+ downloads artifacts in parallel (default 5 threads per repository connector;
  metadata has its own pool of 4), while repositories are still queried in declaration order. Maven 3.8 is
  strictly sequential. Servers should not rely on request ordering within one artifact's file/checksum pairs.
- **Resumable downloads.** A partially downloaded local file resumes with `Range: bytes=N-` +
  `If-Unmodified-Since`, falling back to a full GET on `412`.
- **Status codes.** Any 2xx is success; redirects are followed for GET/HEAD (unlike PUT during deploy); a terminal
  401 surfaces as "Access denied"; 404s feed the failure cache described above.
- **Request headers.** Requests carry `Cache-Control: no-cache, no-store`, `Pragma: no-cache`, and
  `User-Agent: Apache-Maven/<version>`; no `Accept` header is sent on artifact GETs.

## How each request maps to PackRat

| Client request | PackRat answer |
| --- | --- |
| `GET/HEAD /maven/releases/{g/a}/maven-metadata.xml` | Generated from release records; 404 before first release. |
| `GET/HEAD /maven/releases/{g/a}/{version}/{file}` | Stored bytes; `.sha1`/`.md5` are the stored sidecar files verified at commit. |
| Any of the above without credentials | `401` + `WWW-Authenticate: Basic realm="PackRat Artifact Repo"`; the client retries with Basic auth. |

All read routes sit behind `requirePackageActor`: any valid user or API key may download, including personal keys
that cannot publish.
