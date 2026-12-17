<!-- this guide shows package publishers how to start, upload, and commit Maven packages through the public APIs. -->

# Uploading Maven Releases to PackRat

For new integrations, use [the shared transaction API and deployment URL](development/transactions.md). Native Maven needs no PackRat CLI or transaction ID in XML.

The workflow below uses the current CLI and a transaction-specific deployment URL. Settings contain no transaction ID.

The default repository is served at `/maven/releases`; repository names are configured on the server. Releases are visible after commit; there are no staging/production promotion steps. PackRat does not host snapshots: a `-SNAPSHOT` deploy is refused with `snapshots_not_supported`.

It uses:

- `packrat transaction start` and `packrat transaction commit`
- `packrat maven settings-generate` to create reusable settings that reference `PACKRAT_API_KEY`
- standard `mvn deploy`
- `flatten-maven-plugin` so the published POM contains a concrete version and consumer-friendly dependencies


## Release workflow

The release flow is:

1. GitHub Actions checks out the repository.
2. `actions/setup-java` installs Java and enables Maven caching.
3. The workflow verifies that Java, Maven, and the PackRat CLI are available.
4. The workflow reads `project.version` from `pom.xml`.
5. The workflow fails if `project.version` ends with `-SNAPSHOT`.
6. The workflow strips an optional `-local` suffix and creates an immutable version by appending `-build-<run number>`.
7. The workflow initializes a PackRat Maven transaction.
8. The workflow generates a Maven settings file that reads its key from the environment.
9. The workflow attaches GitHub traceability.
10. Maven runs `clean deploy` with the settings file and the transaction deployment URL.
11. If the build succeeds, the workflow commits the PackRat transaction.
12. PackRat publishes the JAR, the POM, checksums, and release metadata.

Example:

- source version in `pom.xml`: `4.0-local`
- deployed version in PackRat: `4.0-build-123`

PackRat receives artifacts such as:

- `demo-4.0-build-123.jar`
- `demo-4.0-build-123.pom`

## Do transitive dependencies work?

Yes.

Transitive dependencies are handled by Maven through the published POM. PackRat does not calculate transitive dependencies itself.

For transitive dependencies to work:

1. Declare dependencies normally in `<dependencies>`.
2. Use the flatten plugin with `<flattenDependencyMode>all</flattenDependencyMode>` so the published POM contains concrete dependency information.
3. Ensure the referenced dependency artifacts are available to consumers through PackRat or another configured Maven repository.

## Delete a release or package

An administrator can delete the selected release or the whole package from its **Delete from this repository** panel on
the Maven detail page. Both actions require confirmation and the browser session's CSRF token.

Deletion is deliberately conservative:

- No file of the selected release may have a recorded download. For a package, this applies to every release.
- No other live POM in the same Maven repository may declare a dependency on the selected release. Managed dependencies
  without a version, version ranges, and unresolved property references also block deletion. Deleting a package checks
  for dependencies from every other package.
- The operation locks the repository and removes its file and version records in one database transaction. Deleted files
  return 404, generated metadata no longer lists the release, and the coordinate may be published again deliberately.
- Audit records remain. Blob bytes are reclaimed later by the existing cleanup only when no catalog file or open
  transaction references them.

Dependencies in other repositories and external build tools are outside this check.

## Example GitHub Actions workflow

Use environment variables like this:

```yaml
env:
  PACKRAT_BASE_URL: https://packrat.example.com
  PACKRAT_API_KEY: ${{ secrets.PACKRAT_MAVEN_API_KEY }}
```

Notes:

- The generated settings use username `token` and server ID `packrat`.
- `PACKRAT_API_KEY` is read by both the CLI and Maven. The generated settings contain only its environment-variable reference. The GitHub secret should contain an upload key: ask a PackRat administrator to generate one on the server's **Upload keys** page (`/upload-keys`, linked in the sidebar for admins).
- `actions/setup-java` is still useful for installing Java and caching Maven dependencies, but it is not what configures PackRat upload credentials in this flow.
- Profile-generated PackRat API keys can download private Maven artifacts but cannot upload or deploy. Publishing requires an upload key.

Current workflow pattern:

```yaml
name: Publish Maven Release (Transaction)

on:
  push:
    branches:
      - master
  workflow_dispatch:

permissions:
  contents: read

env:
  PACKRAT_BASE_URL: https://packrat.example.com
  PACKRAT_API_KEY: ${{ secrets.PACKRAT_MAVEN_API_KEY }}

jobs:
  publish-build:
    runs-on:
      - self-hosted
      - linux
      - x64

    steps:
      - name: Check out repository
        uses: actions/checkout@v4

      - name: Verify toolchain
        shell: bash
        run: |
          set -euo pipefail
          java -version
          mvn -version
          packrat --version

      - name: Set up Java
        uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: '8'
          cache: maven

      - name: Compute immutable release version
        shell: bash
        run: |
          set -euo pipefail

          current_version="$(mvn -q -DforceStdout -Dexpression=project.version help:evaluate)"
          if [[ "$current_version" == *-SNAPSHOT ]]; then
            echo "::error::Expected a release project.version, but found snapshot version $current_version"
            exit 1
          fi

          current_version="${current_version%-local}"

          echo "CURRENT_VERSION=$current_version" >> "$GITHUB_ENV"
          echo "EFFECTIVE_VERSION=${current_version}-build-${GITHUB_RUN_NUMBER}" >> "$GITHUB_ENV"

      - name: Initialize PackRat release transaction
        shell: bash
        run: |
          set -euo pipefail
          transaction_id="$(packrat transaction start --server "$PACKRAT_BASE_URL")"
          echo "PACKRAT_TRANSACTION_ID=$transaction_id" >> "$GITHUB_ENV"
          upload_url="$(packrat transaction status "$transaction_id" --field uploadUrl --server "$PACKRAT_BASE_URL")"
          # deploy into the releases repository under the transaction
          echo "PACKRAT_UPLOAD_URL=$upload_url/maven/releases/" >> "$GITHUB_ENV"

      - name: Generate reusable Maven settings
        shell: bash
        run: |
          set -euo pipefail
          packrat maven settings-generate \
            --out "$RUNNER_TEMP/packrat-settings.xml" \
            --overwrite

      - name: Attach GitHub traceability to PackRat transaction
        shell: bash
        run: |
          set -euo pipefail
          packrat transaction update-metadata "$PACKRAT_TRANSACTION_ID" \
            --github-commit "$GITHUB_SHA" \
            --github-repo "https://github.com/${GITHUB_REPOSITORY}" \
            --server "$PACKRAT_BASE_URL"

      - name: Build and deploy with Maven
        shell: bash
        run: |
          set -euo pipefail
          mvn -U -B -ntp -s "$RUNNER_TEMP/packrat-settings.xml" clean deploy \
            "-DaltDeploymentRepository=packrat::${PACKRAT_UPLOAD_URL}" \
            -Dversion="${EFFECTIVE_VERSION}" \
            -Dpackrat.repoUrl="https://github.com/${GITHUB_REPOSITORY}" \
            -Dpackrat.commit="$GITHUB_SHA" \
            -DretryFailedDeploymentCount=3

      - name: Commit PackRat release transaction
        if: success()
        shell: bash
        run: |
          set -euo pipefail
          packrat transaction commit "$PACKRAT_TRANSACTION_ID" --server "$PACKRAT_BASE_URL"

      - name: Publish summary
        if: always()
        shell: bash
        run: |
          set -euo pipefail
          {
            echo "## Maven Release Publish"
            echo
            echo "- Project: \`com.example:demo\`"
            if [[ -n "${CURRENT_VERSION:-}" ]]; then
              echo "- Current version: \`${CURRENT_VERSION}\`"
            fi
            if [[ -n "${EFFECTIVE_VERSION:-}" ]]; then
              echo "- Effective version: \`${EFFECTIVE_VERSION}\`"
            fi
            echo "- Branch/ref: \`${{ github.ref_name }}\`"
            echo "- Commit SHA: \`${{ github.sha }}\`"
            echo "- Workflow run: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}"
            if [[ -n "${PACKRAT_TRANSACTION_ID:-}" ]]; then
              echo "- Transaction ID: \`${PACKRAT_TRANSACTION_ID}\`"
            fi
            if [[ -n "${EFFECTIVE_VERSION:-}" ]]; then
              echo "- Published POM: ${PACKRAT_BASE_URL}/maven/releases/com/example/demo/${EFFECTIVE_VERSION}/demo-${EFFECTIVE_VERSION}.pom"
              echo "- Published JAR: ${PACKRAT_BASE_URL}/maven/releases/com/example/demo/${EFFECTIVE_VERSION}/demo-${EFFECTIVE_VERSION}.jar"
            fi
          } >> "$GITHUB_STEP_SUMMARY"
```

## GitHub traceability

Attach source information using `transaction start --github-repo ... --github-commit ...` or `transaction update-metadata`. It is stored on the transaction; settings generation does not accept source metadata.

To include the same information in the published POM, pass the matching Maven properties when building. The workflow supplies `-Dpackrat.repoUrl` and `-Dpackrat.commit` explicitly. PackRat does not fill those POM placeholders for Maven.

## Required `pom.xml` pattern

Project needs to use `${version}` for the project version.

If you want GitHub traceability in the published POM, also include an `<scm>` section that uses the source properties supplied by the workflow.
If you do not use `<scm>` placeholders, you can omit the `<scm>` block and the `<pomElements>` block in the flatten plugin configuration.

Use Maven Deploy Plugin 3.x for the `packrat::URL` deployment syntax. The generated settings supply deployment credentials; add your normal credentials separately if the build resolves private dependencies.

Minimum pattern:

```xml
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 http://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>

  <groupId>com.example</groupId>
  <artifactId>demo</artifactId>
  <version>${version}</version> <!-- important -->
  <packaging>jar</packaging>

  <scm>
    <url>${packrat.repoUrl}</url>
    <connection>scm:git:${packrat.repoUrl}.git</connection>
    <tag>${packrat.commit}</tag>
  </scm>

  <properties>
    <version>4.0-local</version>
    <dependency.version>4.0-build-5</dependency.version> <!-- can be a specific version or a range -->
  </properties>

  <dependencies>
    <dependency>
      <groupId>org.apache.logging.log4j</groupId>
      <artifactId>log4j-core</artifactId>
      <version>2.25.3</version>
      <scope>compile</scope>
    </dependency>
  </dependencies>

  <repositories>
    <repository>
      <id>packrat-releases</id>
      <url>https://packrat.example.com/maven/releases</url>
      <releases>
        <enabled>true</enabled>
      </releases>
      <snapshots>
        <enabled>false</enabled>
      </snapshots>
    </repository>
  </repositories>

  <build>
    <plugins>
      <plugin>
        <groupId>org.apache.maven.plugins</groupId>
        <artifactId>maven-deploy-plugin</artifactId>
        <version>3.1.3</version>
      </plugin>
      <plugin>
        <groupId>org.codehaus.mojo</groupId>
        <artifactId>flatten-maven-plugin</artifactId>
        <version>1.7.3</version>
        <configuration>
          <flattenMode>defaults</flattenMode>
          <flattenDependencyMode>all</flattenDependencyMode>
          <pomElements>
            <scm>interpolate</scm>
          </pomElements>
        </configuration>
        <executions>
          <execution>
            <id>flatten</id>
            <phase>process-resources</phase>
            <goals>
              <goal>flatten</goal>
            </goals>
          </execution>
          <execution>
            <id>flatten-clean</id>
            <phase>clean</phase>
            <goals>
              <goal>clean</goal>
            </goals>
          </execution>
        </executions>
      </plugin>
    </plugins>
  </build>
</project>
```

## Why the flatten plugin matters

With this setup:

- the project can keep `<version>${version}</version>` in source control
- CI can deploy a concrete immutable version with `-Dversion=...`
- the published POM is flattened into a simpler final form for consumers

For this PackRat release flow, the important outcomes are:

- the published POM uses a real version such as `4.0-build-123`
- dependency declarations are preserved in a consumer-friendly way
- if you use `<scm>` placeholders, the published POM contains concrete GitHub metadata
- downstream Maven consumers can resolve transitive dependencies from the published POM

## How to verify a successful release

After the workflow runs:

1. Open the published POM URL in PackRat.
2. Confirm the deployed version is concrete, for example `4.0-build-123`.
3. Confirm the POM does not contain `${version}`.
4. Confirm expected compile-scope dependencies appear in the POM.
5. If you use GitHub traceability, confirm the published POM contains the expected repository URL and commit SHA.
6. Confirm the JAR and POM exist in the same release directory.

You can also verify from a consumer project with Maven:

```bash
mvn dependency:tree
```

If transitive dependencies are working, Maven will show the dependency chain coming from the published POM.

## Common mistakes

- Leaving `project.version` on `-SNAPSHOT` while using this release-only workflow
- Forgetting to start a transaction and use its deployment URL; settings can be generated beforehand
- Forgetting to pass `-s "$RUNNER_TEMP/packrat-settings.xml"` to Maven
- Forgetting to commit the PackRat transaction after a successful deploy
- Forgetting `-DaltDeploymentRepository=packrat::$PACKRAT_UPLOAD_URL`; `distributionManagement` is not required when this override is supplied
- Omitting the flatten plugin while relying on `${version}`
- Using `<scm>` placeholders without flattening and interpolating them
- Expecting transitive dependencies to work without the published dependency artifacts being available to consumers


## Range

Maven supports a few other version forms, but for dependencies the useful ones are mostly exact versions and ranges.
Common forms:
Exact version: `4.0.3`
Exact match as a range: `[4.0.3]`
Minimum version: `[4.0.3,)`
Greater than only: `(4.0.3,)`
Up to and including: `(,4.1.0]`
Less than: `(,4.1.0)`
Inclusive range: `[4.0,4.1]`
Inclusive/exclusive range: `[4.0,4.1)`
Exclude one version: `(,4.0.2),(4.0.2,)`

`[4.0-build-1,4.0-build-999]`

If the dependency has a version in your `<dependencyManagement>`, Maven uses that version.
If your project inherits from a parent POM, and the parent defines that dependency version in its `<dependencyManagement>`, Maven uses that.
If the dependency version comes from an imported BOM, Maven uses the BOM-managed version.
If none of those apply, Maven fails the build. It does not automatically pick the latest version.
