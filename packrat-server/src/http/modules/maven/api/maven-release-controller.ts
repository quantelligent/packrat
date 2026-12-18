// this serves published Maven releases. Uploads use the separate transaction deployment controller.

import {MavenResponseWriter} from "@/http/modules/maven/api/maven-response-writer";
import {ExpressRequestFacts} from "@/http/audit/express-request-facts";
import {MavenReleaseTarget, ReleaseFileTarget, ReleaseTarget} from "@/modules/maven/protocol/maven-release-target";
import {MavenCoordinates} from "@/modules/maven/maven-coordinates";
import * as express from "express";
import type {AuditService} from "@/core/audit/audit-service";
import type {MavenReleaseRepository} from "@/modules/maven/persistence/maven-release-repository";
import type {PublishedFile} from "@/core/catalog/catalog-reader";
import type {DownloadStats} from "@/core/stats/download-stats";
import * as routeParams from "@/http/route-params";
import type {EntityManager} from "@mikro-orm/sql";
import * as requestEntityManagers from "@quantgebra/barnowl-http/RequestEntityManagers.js";

// =====================================================================================================================
export class MavenReleaseController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // server entity manager; request transactions use the request fork.
    private readonly entityManager: EntityManager;
    // the repository whose published release files and metadata this controller serves.
    private readonly mavenReleaseRepository: MavenReleaseRepository;
    // shared audit service recording release-file request outcomes.
    private readonly auditService: AuditService;
    // shared counter recording each served release file.
    private readonly downloadStats: DownloadStats;

    // -----------------------------------------------------------------------------------------------------------------
    // downloads use this controller's own release repository and the shared audit and counter services.
    constructor(entityManager: EntityManager, mavenReleaseRepository: MavenReleaseRepository, auditService: AuditService, downloadStats: DownloadStats) {
        this.entityManager = entityManager;
        this.mavenReleaseRepository = mavenReleaseRepository;
        this.auditService = auditService;
        this.downloadStats = downloadStats;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // record whether a release-file request found the requested file.
    private recordFileRead(
        req: express.Request, res: express.Response, target: ReleaseFileTarget, status: 200 | 404
    ): void {
        this.auditService.record(new ExpressRequestFacts(req, res), {
            action: "MAVEN_ARTIFACT_DOWNLOADED", resourceType: "maven_release",
            resourceId: `${target.groupId}:${target.artifactId}:${target.version}`,
            statusCode: status,
            ...(status === 404 ? {errorCode: "not_found"} : {}),
            details: {
                groupId: target.groupId, artifactId: target.artifactId,
                version: target.version, fileName: target.fileName,
            },
        });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read a published release file and record its request in the audit log.
    private async readFile(
        req: express.Request, res: express.Response, target: ReleaseFileTarget
    ): Promise<express.Response> {
        let result: express.Response;
        const coordinates: MavenCoordinates = new MavenCoordinates(target.groupId, target.artifactId, target.version);
        const file: PublishedFile | null = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
            (entityManager: EntityManager) => this.mavenReleaseRepository.file(entityManager, coordinates, target.fileName),
        );
        if (file === null) {
            if (req.method !== "HEAD") {
                this.recordFileRead(req, res, target, 404);
            }
            result = res.status(404).json({error: "not_found"});
        }
        else if (req.method === "HEAD") {
            result = res.type(MavenResponseWriter.contentType(target.fileName)).status(200).end();
        }
        else {
            const buffer: Buffer = await this.mavenReleaseRepository.read(file);
            const isChecksum: boolean = target.fileName.endsWith(".sha1") || target.fileName.endsWith(".md5");
            if (!isChecksum) {
                this.recordFileRead(req, res, target, 200);
                this.downloadStats.increment({
                    mount: this.mavenReleaseRepository.mount,
                    packageName: `${target.groupId}:${target.artifactId}`,
                    version: target.version,
                    fileName: target.fileName,
                });
            }
            result = res.type(MavenResponseWriter.contentType(target.fileName)).send(buffer);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // resolve a release GET or HEAD request and send metadata, file bytes, or the matching error.
    private async read(req: express.Request, res: express.Response): Promise<express.Response> {
        let result: express.Response;
        const target: ReleaseTarget | null = MavenReleaseTarget.parse(
            routeParams.wildcardPath(req, "path")
        );
        if (target) {
            try {
                if (target.kind === "metadata") {
                    const xml: string | null = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                        (entityManager: EntityManager) => this.mavenReleaseRepository.metadataXml(entityManager, target),
                    );
                    result = xml
                        ? new MavenResponseWriter(res).xml(xml, target.checksum)
                        : res.status(404).json({error: "not_found"});
                }
                else {
                    result = await this.readFile(req, res, target);
                }
            }
            catch {
                if (req.method !== "HEAD") {
                    this.auditService.record(new ExpressRequestFacts(req, res), {
                        action: "MAVEN_ARTIFACT_DOWNLOADED", resourceType: "maven_release",
                        resourceId: target.kind === "file"
                            ? `${target.groupId}:${target.artifactId}:${target.version}` : null,
                        statusCode: 500, errorCode: "read_failed", details: {failureReason: "read_failed"},
                    });
                }
                result = res.status(500).json({error: "read_failed"});
            }
        }
        else {
            result = new MavenResponseWriter(res).invalid();
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // connect this controller's URL paths to its request handlers and return the Express router.
    createRouter(): express.Router {
        const result: express.Router = express.Router({mergeParams: true});
        result.head("/{*path}", this.read.bind(this));
        result.get("/{*path}", this.read.bind(this));
        return result;
    }
}
