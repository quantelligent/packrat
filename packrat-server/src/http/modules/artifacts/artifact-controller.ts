// this serves published generic packages, build information and downloads. Uploads live in the shared transaction
// controller.

import {ExpressRequestFacts} from "@/http/audit/express-request-facts";
import * as pathSegments from "@/core/namespace/path-segments";
import {Request, Response} from "express";
import express from "express";
import type {ArtifactCatalog} from "@/modules/artifacts/artifact-catalog";
import type {ArtifactRepository} from "@/modules/artifacts/artifact-repository";
import type {AuditService} from "@/core/audit/audit-service";
import type {DownloadStats} from "@/core/stats/download-stats";
import {ArtifactsModule} from "@/modules/artifacts/artifacts-module";
import * as routeParams from "@/http/route-params";
import type {EntityManager} from "@mikro-orm/sql";
import * as requestEntityManagers from "@quantgebra/barnowl-http/RequestEntityManagers.js";

// =====================================================================================================================
// this connects published artifact HTTP requests to the catalog and repository.
export class ArtifactController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // server entity manager; request transactions use the request fork.
    private readonly entityManager: EntityManager;
    // service used to record the action and its result.
    private readonly auditService: AuditService;
    // the published packages the endpoints read.
    private readonly artifactRepository: ArtifactRepository;
    // service that prepares package lists and version reports.
    private readonly artifactCatalog: ArtifactCatalog;
    // shared counter recording each served artifact file.
    private readonly downloadStats: DownloadStats;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(
        entityManager: EntityManager,
        auditService: AuditService,
        artifactRepository: ArtifactRepository,
        artifactCatalog: ArtifactCatalog,
        downloadStats: DownloadStats
    ) {
        this.entityManager = entityManager;
        this.auditService = auditService;
        this.artifactRepository = artifactRepository;
        this.artifactCatalog = artifactCatalog;
        this.downloadStats = downloadStats;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // send the artifact catalog's package list to the caller.
    private async handleListPackages(_req: Request, res: Response): Promise<void> {
        try {
            res.json(await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.artifactCatalog.listPackages(entityManager),
            ));
        }
        catch {
            res.status(500).json({error: "list_failed"});
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read the package name from the URL and send its version report.
    private async handleListPackageVersions(req: Request, res: Response): Promise<void> {
        const packageName: string = routeParams.routeParam(req, "package");
        if (pathSegments.isSafeSegment(packageName)) {
            try {
                res.json(await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                    (entityManager: EntityManager) => this.artifactCatalog.listVersions(entityManager, packageName),
                ));
            }
            catch {
                res.status(500).json({error: "list_failed"});
            }
        }
        else {
            res.status(400).json({error: "invalid_package"});
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read the requested package version and send its artifact filenames.
    private async handleListVersionArtifacts(req: Request, res: Response): Promise<void> {
        const packageName: string = routeParams.routeParam(req, "package");
        const version: string = routeParams.routeParam(req, "version");
        const hasValidCoordinates: boolean = pathSegments.isSafeSegment(packageName)
            && pathSegments.isSafeSegment(version);
        if (hasValidCoordinates) {
            try {
                const artifactFileNames: string[] = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                    (entityManager: EntityManager) => this.artifactRepository.listArtifacts(entityManager, packageName, version),
                );
                res.json({
                    packageName,
                    version,
                    artifactFileNames,
                });
            }
            catch {
                res.status(500).json({error: "list_failed"});
            }
        }
        else {
            res.status(400).json({error: "invalid_params"});
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // format the package and version as the resource ID used in audit records.
    private packageVersionId(packageName: string, version: string): string {
        const result: string = `${packageName}:${version}`;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // send a ZIP of a version's artifacts and record the download result.
    private async handleDownloadVersionArtifacts(req: Request, res: Response): Promise<void> {
        const packageName: string = routeParams.routeParam(req, "package");
        const version: string = routeParams.routeParam(req, "version");
        const isValid: boolean = pathSegments.isSafeSegment(packageName) && pathSegments.isSafeSegment(version);
        if (isValid) {
            const resourceId: string = this.packageVersionId(packageName, version);
            try {
                const buffer: Buffer | null = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                    (entityManager: EntityManager) => this.artifactRepository.downloadArchive(entityManager, packageName, version),
                );
                if (buffer !== null) {
                    res.setHeader("Content-Type", "application/zip");
                    res.setHeader(
                        "Content-Disposition",
                        `attachment; filename="artifacts-${packageName}-${version}.zip"`,
                    );
                    this.auditService.record(
                        new ExpressRequestFacts(req, res),
                        {
                            action: "PACKAGE_ARTIFACT_ZIP_DOWNLOADED",
                            resourceType: "package_version",
                            resourceId,
                            statusCode: 200,
                        },
                    );
                    res.status(200).send(buffer);
                }
                else {
                    this.auditService.record(
                        new ExpressRequestFacts(req, res),
                        {
                            action: "PACKAGE_ARTIFACT_ZIP_DOWNLOADED",
                            resourceType: "package_version",
                            resourceId,
                            statusCode: 404,
                            errorCode: "not_found",
                            details: {failureReason: "not_found"},
                        },
                    );
                    res.status(404).json({error: "not_found"});
                }
            }
            catch {
                this.auditService.record(
                    new ExpressRequestFacts(req, res),
                    {
                        action: "PACKAGE_ARTIFACT_ZIP_DOWNLOADED",
                        resourceType: "package_version",
                        resourceId,
                        statusCode: 500,
                        errorCode: "download_failed",
                        details: {failureReason: "download_failed"},
                    },
                );
                res.status(500).json({error: "download_failed"});
            }
        }
        else {
            res.status(400).json({error: "invalid_params"});
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // format the package, version, and filename as an audit resource ID.
    private artifactFileId(packageName: string, version: string, artifactFileName: string): string {
        const result: string = `${packageName}:${version}:${artifactFileName}`;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read and send one published artifact file and record the download outcome.
    private async handleDownloadArtifact(req: Request, res: Response): Promise<void> {
        const packageName: string = routeParams.routeParam(req, "package");
        const version: string = routeParams.routeParam(req, "version");
        const artifactFileName: string = routeParams.routeParam(req, "artifact");
        const hasValidCoordinates: boolean = pathSegments.isSafeSegment(packageName)
            && pathSegments.isSafeSegment(version);
        const safeName: string | null = pathSegments.sanitizeFileName(artifactFileName);
        if (!hasValidCoordinates) {
            res.status(400).json({error: "invalid_params"});
        }
        else if (safeName === null) {
            res.status(400).json({error: "invalid_artifact"});
        }
        else {
            const resourceId: string = this.artifactFileId(packageName, version, safeName);
            try {
                const data: Buffer | null = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                    (entityManager: EntityManager) => this.artifactRepository.readArtifact(entityManager, packageName, version, safeName),
                );
                if (data !== null) {
                    this.auditService.record(
                        new ExpressRequestFacts(req, res),
                        {
                            action: "PACKAGE_ARTIFACT_DOWNLOADED",
                            resourceType: "artifact_file",
                            resourceId,
                            statusCode: 200,
                        },
                    );
                    this.downloadStats.increment({
                        mount: ArtifactsModule.mount,
                        packageName,
                        version,
                        fileName: safeName,
                    });
                    res.send(data);
                }
                else {
                    this.auditService.record(
                        new ExpressRequestFacts(req, res),
                        {
                            action: "PACKAGE_ARTIFACT_DOWNLOADED",
                            resourceType: "artifact_file",
                            resourceId,
                            statusCode: 404,
                            errorCode: "not_found",
                            details: {failureReason: "not_found"},
                        },
                    );
                    res.status(404).json({error: "not_found"});
                }
            }
            catch {
                this.auditService.record(
                    new ExpressRequestFacts(req, res),
                    {
                        action: "PACKAGE_ARTIFACT_DOWNLOADED",
                        resourceType: "artifact_file",
                        resourceId,
                        statusCode: 500,
                        errorCode: "download_failed",
                        details: {failureReason: "download_failed"},
                    },
                );
                res.status(500).json({error: "download_failed"});
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // check the requested package/version and send its published build-information JSON.
    private async handleReadBuildInfo(req: Request, res: Response): Promise<void> {
        const packageName: string = routeParams.routeParam(req, "package");
        const version: string = routeParams.routeParam(req, "version");
        const isValid: boolean = pathSegments.isSafeSegment(packageName) && pathSegments.isSafeSegment(version);
        if (isValid) {
            try {
                const json: string | null = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                    (entityManager: EntityManager) => this.artifactRepository.readBuildInfoJson(entityManager, packageName, version),
                );
                if (json !== null) {
                    res.type("application/json").send(json);
                }
                else {
                    res.status(404).json({error: "not_found"});
                }
            }
            catch {
                res.status(500).json({error: "read_failed"});
            }
        }
        else {
            res.status(400).json({error: "invalid_params"});
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // connect this controller's URL paths to its request handlers and return the Express router.
    createRouter(): express.Router {
        const result: express.Router = express.Router();
        const packagesPath: string = `${ArtifactsModule.mount.path}/packages`;
        const version: string = `${packagesPath}/:package/versions/:version`;
        result.get(packagesPath, this.handleListPackages.bind(this));
        result.get(`${packagesPath}/:package/versions`, this.handleListPackageVersions.bind(this));
        result.get(`${version}/artifacts`, this.handleListVersionArtifacts.bind(this));
        result.get(`${version}/artifacts.zip`, this.handleDownloadVersionArtifacts.bind(this));
        result.get(`${version}/artifacts/:artifact`, this.handleDownloadArtifact.bind(this));
        result.get(`${version}/buildinfo`, this.handleReadBuildInfo.bind(this));
        return result;
    }
}
