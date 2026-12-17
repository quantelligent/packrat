<!-- this documents the exact HTTP conversation between the mvn client and a Maven repository during a release deployment, how PackRat answers each step, and where a snapshot deploy is refused. -->

# Maven deployment protocol

This page describes what the `mvn` client actually sends when `mvn deploy` uploads build artifacts to a Maven
repository, and what the repository answers. It covers the standard Maven client behavior (maven-deploy-plugin over
the HTTP transport) and notes where PackRat's responses differ from a plain file server. The publisher-facing
workflow is in [the upload guide](../packrat-maven-upload-guide.md); the endpoint list is in
[Maven endpoints](maven-endpoints.md).

Examples below deploy `com.example:demo` with release version `4.0-build-123`.
Group dots become directories in URLs: `com.example` → `com/example`. (The on-disk storage layout differs — it keeps
the full group id as one directory; see [project structure](project-structure.md).)

## What the client needs before any request

1. **A deployment URL.** From `<distributionManagement><repository><url>` in the POM, or from the command line with
   `-DaltDeploymentRepository=id::url`. The URL identifies which repository receives the upload. In PackRat this is
   the transaction's `uploadUrl` followed by the repository's path, for example
   `https://packrat.example.com/transactions/TXN-123/maven/releases`.
2. **Credentials.** The `<id>` of the deployment repository is looked up in `settings.xml` `<servers>`; the matching
   `<username>`/`<password>` are sent as HTTP Basic authentication. PackRat settings use username `token` and the API
   key as password.
3. **The artifact set.** The deploy plugin uploads the main artifact (JAR by default; the POM's `<packaging>`
   decides the extension — PackRat supports `jar`, `pom`, `zip`, `war`, `ear`, `maven-plugin`, and `bundle`), the
   project POM, and any attached artifacts (sources, javadoc, additional classifiers). Every file is uploaded
   with its checksum sidecars.

## Authentication handshake

The first `PUT` is usually sent without credentials. The repository answers:

```
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Basic realm="PackRat Artifact Repo"
```

The client retries the same request with `Authorization: Basic ...` and sends credentials on every subsequent
request of the deploy. This challenge-response applies to Maven 3.8 and older: their HTTP transport (wagon-http)
never sends credentials preemptively by default. **Maven 3.9+ changed this**: its resolver transport sends Basic
credentials on the first `PUT` already (`aether.connector.http.preemptivePutAuth` defaults to true), so a 3.9
deploy may not perform the unauthenticated round trip at all; GETs remain challenge-based.

Both generations send `Expect: 100-continue` on PUTs, so with challenge-based auth the 401 handshake completes
before the (possibly large) artifact body is transmitted.

PackRat answers `401` for missing or invalid credentials and `403 upload_forbidden` when the
key is valid but not allowed to publish Maven packages (personal download keys and browser sessions are rejected).

## Release deployment flow

A release version does not end in `-SNAPSHOT`. The version string is used verbatim in every path; nothing is
computed or resolved.

### Step 1 — upload each artifact and its checksums

The deploy plugin submits artifacts in a defined order: the POM first, then the main artifact, then attached
artifacts. On the wire, the POM is always uploaded first; on Maven 3.9.1+ the remaining artifact PUTs run in
parallel (`aether.connector.basic.parallelPut` defaults to true), so the server must not rely on the JAR arriving
before the checksums of another file. Each file's PUT is immediately followed by its checksum sidecars, SHA-1 then
MD5 — these are the default algorithms in every Maven 3.x release (SHA-256/SHA-512 exist but are opt-in):

```
PUT /transactions/TXN-123/maven/releases/com/example/demo/4.0-build-123/demo-4.0-build-123.pom
PUT /transactions/TXN-123/maven/releases/com/example/demo/4.0-build-123/demo-4.0-build-123.pom.sha1
PUT /transactions/TXN-123/maven/releases/com/example/demo/4.0-build-123/demo-4.0-build-123.pom.md5
PUT /transactions/TXN-123/maven/releases/com/example/demo/4.0-build-123/demo-4.0-build-123.jar
PUT /transactions/TXN-123/maven/releases/com/example/demo/4.0-build-123/demo-4.0-build-123.jar.sha1
PUT /transactions/TXN-123/maven/releases/com/example/demo/4.0-build-123/demo-4.0-build-123.jar.md5
```

Attached artifacts add `-<classifier>` before the extension (`demo-4.0-build-123-sources.jar`) and are uploaded the
same way. Signature files (`.asc`) are uploaded without checksum sidecars. The client never checks whether a file
already exists before uploading — it PUTs blindly, and release immutability is enforced server-side.

Each `PUT` carries the raw file bytes as the request body. A plain repository answers any 2xx (the client accepts
the whole range; redirects are not followed for PUT) and stores the file immediately. PackRat instead **stages** the
bytes into the open transaction and answers:

```
HTTP/1.1 201 Created
{"id": "TXN-123", "status": "staged"}
```

Nothing is downloadable yet. PackRat requires SHA-1 and MD5 sidecars for every uploaded release file and verifies
them at commit time; a missing or mismatching sidecar fails the commit, not the individual `PUT`. (Note the
asymmetry: in the stock client a failed checksum PUT only logs a warning and the deploy still succeeds, so a
server that wants verified checksums must check them itself — as PackRat does at commit.)

### Step 2 — read and update artifact-level metadata

After the files, the client maintains the version list for the artifact:

```
GET /transactions/TXN-123/maven/releases/com/example/demo/maven-metadata.xml
```

`404 Not Found` means this is the first release of the artifact and the client starts a fresh document. PackRat
answers this read with the **published** metadata (never the staged content), which is all the client needs for a
merge. Any *other* error on this GET — including `401` — aborts the entire deploy, even though the artifacts are
already uploaded at that point.

The client merges the new version into `<versioning><versions>` and uploads the result:

```
PUT /transactions/TXN-123/maven/releases/com/example/demo/maven-metadata.xml
PUT /transactions/TXN-123/maven/releases/com/example/demo/maven-metadata.xml.sha1
PUT /transactions/TXN-123/maven/releases/com/example/demo/maven-metadata.xml.md5
```

Metadata uploads are strictly last: the client waits for all artifact PUTs to finish before sending them.

PackRat acknowledges metadata PUTs but discards the content: published `maven-metadata.xml` is generated by the
server from its own release records at commit time, so a hand-edited or stale client document cannot corrupt the
version list.

Two legacy client behaviors are worth knowing when operating a repository:

- Maven 3.8 and older issue WebDAV `MKCOL` requests for parent directories before the PUTs (Maven 3.9+ sends none
  unless `aether.connector.http.supportWebDav=true`). PackRat does not implement WebDAV and does not need to.
- On failure, the deploy plugin re-runs the entire deploy (`retryFailedDeploymentCount`), re-PUTting files that
  were already uploaded — so servers should expect duplicate PUTs of identical content within one logical deploy.

### Step 3 — the deploy ends; PackRat commits separately

A plain repository is fully updated when the last `PUT` returns. With PackRat, `mvn deploy` finishing only means all
files are staged. Publication happens when the workflow calls:

```
POST /transactions/TXN-123/commit
```

At commit PackRat validates the package (the POM is always required; every packaging except `pom` also requires
its main artifact file — `{artifactId}-{version}.{extension}`, where the extension comes from the POM's
`<packaging>` — checksums verified, coordinates consistent), writes the release records, and generates
`maven-metadata.xml`. A `pom`-packaged package is the POM alone. The release becomes visible at
`/maven/releases/com/example/demo/4.0-build-123/...` atomically — a failed or cancelled transaction never exposes
partial files.

## README and publication metadata

A version directory also accepts the exact filename `README.md` (with its `.sha1`/`.md5` sidecars, like every
uploaded file). It is not a required file and receives no POM validation; at commit it is published like
any staged file and is served as `text/markdown`. The package page renders it on the About tab, escaped before
markdown parsing, ahead of the POM description.

PackRat also reads the optional POM metadata — `<name>`, `<description>`, `<url>`, `<licenses>`, `<scm><url>`,
and `<dependencies>` — from the release's published POM whenever it shows the release. Every field is optional and
malformed entries are skipped, so lean POMs keep working. The package page shows them in the rail About
card and on the Dependencies tab.

## Snapshot deploys are refused

PackRat does not host snapshots. A version ending in `-SNAPSHOT` makes the client resolve a timestamped build
first: it GETs the version-level metadata (`com/example/demo/1.1.0-SNAPSHOT/maven-metadata.xml`), which PackRat
answers with `404`, so the client starts at build 1. Its first upload then goes to a `-SNAPSHOT` version directory:

```
PUT /transactions/TXN-123/maven/releases/com/example/demo/1.1.0-SNAPSHOT/demo-1.1.0-20260916.184512-1.pom
```

PackRat answers `400 snapshots_not_supported` and stages nothing, so the deploy fails at its first file. Publish a
release version instead.

## Status codes during deployment

| Code | Meaning |
| --- | --- |
| `201` | File staged through the transaction URL. |
| `400 invalid_maven_path` | The path does not parse as a Maven artifact, metadata, or checksum target. |
| `400 snapshots_not_supported` | The path names a `-SNAPSHOT` version; snapshots are not supported. |
| `401` | Credentials missing or invalid; retry with Basic auth. |
| `403 upload_forbidden` | The credential may download but may not publish Maven packages. |
| `404 unknown_repository` | The URL names a repository that is not configured. |
| `404 transaction_not_found` | The URL names a transaction that does not exist. |

Deploys go through `/transactions/<id>/maven/<repository>/`, the transaction's `uploadUrl` followed by the
repository's path, which names both the transaction and the repository the files publish to.
