<!-- this describes Maven deployment through the shared transaction system and the named-repository download routes. -->

# Maven endpoints

Maven uploads use [the shared transaction system](transactions.md). Open a transaction with `POST /transactions`, then use its `uploadUrl` followed by the target repository's path, such as `<uploadUrl>/maven/releases/`, as Maven's deployment repository, and explicitly commit. An unknown repository is refused with 404 `unknown_repository`. Every repository holds releases; snapshots are not supported, and a `-SNAPSHOT` path is refused with 400 `snapshots_not_supported`. Publishing requires an upload client key, which an administrator creates at `/upload-keys`. Personal keys and browser sessions can download.

| Request | Behavior |
| --- | --- |
| `PUT /transactions/:id/maven/:repository/{Maven path}` | Stage a file, POM or checksum. The path carries the transaction ID. |
| `GET` / `HEAD /transactions/:id/maven/:repository/{metadata path}` | Read published metadata, which Maven may request during a deploy. |
| `POST /transactions/:id/commit` | Validate the files and publish the release. |
| `POST /transactions/:id/cancel` | Discard an open upload. |
| `PATCH /transactions/:id/metadata` | Update optional GitHub source fields while open. |
| `GET` / `HEAD /maven/releases/{group path}/{artifact}/{version}/{file}` | Read a published release. |
| `GET` / `HEAD /maven/releases/{group path}/{artifact}/maven-metadata.xml` | Read release metadata. |

Each package needs its main JAR and matching POM. Releases require SHA-1 and MD5 sidecars for each uploaded file. Replacing an artifact invalidates its old staged sidecars. Metadata PUTs are acknowledged; PackRat generates published metadata itself.

`MavenDeploymentController` parses native HTTP requests. `MavenTransactionPublisher` owns Maven validation. The shared `TransactionService` freezes files, commits, cancels, expires, and recovers uploads. A commit records the release's files in the catalog, and downloads read the catalog and the blob store; a published release is sealed, so deploying it again is refused with 409 `version_exists`. `maven-metadata.xml` and its checksums are generated from the published releases on each request; the `.sha1` and `.md5` files of other files are the ones Maven uploaded, checked when they arrived.

Published files are served under `/maven/{repository}/...`, where `{repository}` is a repository name. The repositories are rows of the `maven_repositories` table, read when the server starts; names are lowercase URL-safe (`a-z0-9-`). A database with no repository is given `releases`.

Deployment happens only through the transaction URLs above; the former hardcoded URL prefixes and default-repository aliases are gone. The old `/api/maven/transactions` control routes also use the shared service.

Browser pages remain `/maven-ui`, `/maven-ui/repositories`, `/maven-ui/package/{repository}/{groupId}/{artifactId}/{version}`, and `/maven-ui/how-to-use`, with `?repository=<name>` selecting the configured repository on the index. Administrators can create repositories from the repositories page (`POST /maven-ui/repositories` with `name`); the repository is saved in `maven_repositories` and served at once, without a restart. Another server process over the same database serves it after its next start. The versionless package URL redirects to the newest version. JSON browser listings are `/api/maven-browser/{repository}` for each configured repository, returning `{repository, packages}`. These pages and listings require a browser session.
