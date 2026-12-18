// this serves NuGet package content to package clients. It answers flat-container version lists and package or
// Nuspec downloads while recording each transfer in the audit log; archive bytes come from the blob store.

import {ExpressRequestFacts} from "@/http/audit/express-request-facts";
import type {NugetPackage} from "@/modules/nuget/nuget-package";
import {Request, Response} from "express";
import express from "express";
import type {AuditService} from "@/core/audit/audit-service";
import type {NugetCatalog, NugetRegistration} from "@/modules/nuget/nuget-catalog";
import type {NugetVersionsJsonType} from "@/modules/nuget/protocol/nuget-documents";
import type {NugetRepository} from "@/modules/nuget/persistence/nuget-repository";
import type {DownloadStats} from "@/core/stats/download-stats";
import {NugetModule} from "@/modules/nuget/nuget-module";
import * as routeParams from "@/http/route-params";
import type {EntityManager} from "@mikro-orm/sql";
import * as requestEntityManagers from "@quantgebra/barnowl-http/RequestEntityManagers.js";

// =====================================================================================================================
// what Express reads from a Range header: the ranges, -1 when none can be satisfied, -2 when the header is malformed,
// or nothing when there is no header.
type ParsedRange = ReturnType<Request["range"]>;

// =====================================================================================================================
// this serves NuGet package content to package clients.
export class NugetContentController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // send archive bytes as an attachment, or the one byte range the client asked for; a request for several ranges
    // gets the whole archive, which HTTP allows.
    private static sendArchive(req: Request, res: Response, fileName: string, bytes: Buffer): void {
        res.attachment(fileName).type("application/octet-stream").set("Accept-Ranges", "bytes");
        const ranges: ParsedRange = req.range(bytes.length);
        if (ranges === -1) {
            res.status(416).set("Content-Range", `bytes */${bytes.length}`).end();
        }
        else if (Array.isArray(ranges)) {
            const isOneByteRange: boolean = ranges.type === "bytes" && ranges.length === 1;
            if (isOneByteRange) {
                const range: {start: number; end: number} = ranges[0];
                res.status(206)
                    .set("Content-Range", `bytes ${range.start}-${range.end}/${bytes.length}`)
                    .send(bytes.subarray(range.start, range.end + 1));
            }
            else {
                res.send(bytes);
            }
        }
        else {
            res.send(bytes);
        }
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // server entity manager; request transactions use the request fork.
    private readonly entityManager: EntityManager;
    // service used to record the action and its result.
    private readonly auditService: AuditService;
    // the published packages the downloads read.
    private readonly nugetRepository: NugetRepository;
    // service that prepares package lists and version reports.
    private readonly nugetCatalog: NugetCatalog;
    // shared counter recording each served package archive.
    private readonly downloadStats: DownloadStats;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(
        entityManager: EntityManager,
        auditService: AuditService,
        nugetRepository: NugetRepository,
        nugetCatalog: NugetCatalog,
        downloadStats: DownloadStats
    ) {
        this.entityManager = entityManager;
        this.auditService = auditService;
        this.nugetRepository = nugetRepository;
        this.nugetCatalog = nugetCatalog;
        this.downloadStats = downloadStats;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // send the ordered list of normalized, lower-cased versions for the flat-container package path.
    private async packageVersions(req: Request, res: Response): Promise<void> {
        const packageId: string = routeParams.routeParam(req, "id").toLowerCase();
        const registration: NugetRegistration | null = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
            (entityManager: EntityManager) => this.nugetCatalog.registration(entityManager, packageId),
        );
        if (registration) {
            const response: NugetVersionsJsonType = {
                versions: registration.versions.map((pkg) => pkg.versionKey),
            };
            res.json(response);
        } else {
            res.status(404).json({error: "Package not found"});
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // record one package or Nuspec transfer with its outcome in the audit log.
    private recordDownload(req: Request, res: Response, action: string, resourceId: string, statusCode: number, failureReason?: string): void {
        this.auditService.record(new ExpressRequestFacts(req, res), {
            action,
            resourceType: "nuget_package_version",
            resourceId,
            statusCode,
            errorCode: failureReason || null,
            details: failureReason ? {failureReason} : {},
        });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // send the package archive, counting the download, when the file name is the archive's own.
    private async downloadPackage(req: Request, res: Response): Promise<void> {
        const packageId: string = routeParams.routeParam(req, "id").toLowerCase();
        const version: string = routeParams.routeParam(req, "version");
        const fileName: string = routeParams.routeParam(req, "filename").toLowerCase();
        const pkg: NugetPackage | null = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
            (entityManager: EntityManager) => this.nugetRepository.find(entityManager, packageId, version),
        );
        const isArchiveNamed: boolean = pkg !== null && pkg.fileName === fileName;
        if (isArchiveNamed) {
            const nugetPackage: NugetPackage = pkg!;
            const bytes: Buffer = await this.nugetRepository.download(nugetPackage);
            this.recordDownload(req, res, "NUGET_PACKAGE_DOWNLOADED", `${nugetPackage.manifest.id}:${nugetPackage.manifest.version}`, 200);
            this.downloadStats.increment({
                mount: NugetModule.mount,
                packageName: nugetPackage.manifest.id,
                version: nugetPackage.manifest.version,
                fileName: nugetPackage.fileName,
            });
            NugetContentController.sendArchive(req, res, nugetPackage.fileName, bytes);
        } else {
            this.recordDownload(req, res, "NUGET_PACKAGE_DOWNLOADED", `${routeParams.routeParam(req, "id")}:${version}`, 404, "not_found");
            res.status(404).send("Package not found");
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // send the original Nuspec document of the requested package version.
    private async downloadNuspec(req: Request, res: Response): Promise<void> {
        const packageId: string = routeParams.routeParam(req, "id").toLowerCase();
        const version: string = routeParams.routeParam(req, "version");
        const pkg: NugetPackage | null = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
            (entityManager: EntityManager) => this.nugetRepository.find(entityManager, packageId, version),
        );
        if (pkg) {
            this.recordDownload(req, res, "NUGET_NUSPEC_DOWNLOADED", `${pkg.manifest.id}:${pkg.manifest.version}`, 200);
            res.type("application/xml").send(pkg.nuspec);
        } else {
            this.recordDownload(req, res, "NUGET_NUSPEC_DOWNLOADED", `${routeParams.routeParam(req, "id")}:${version}`, 404, "not_found");
            res.status(404).send("Package not found");
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // connect NuGet's version-list, Nuspec-download and archive-download paths; the Nuspec route comes first, since
    // the archive route matches any file name.
    createRouter(): express.Router {
        const result: express.Router = express.Router();

        result.get("/:id/index.json", this.packageVersions.bind(this));

        result.get("/:id/:version/*name.nuspec", this.downloadNuspec.bind(this));

        result.get("/:id/:version/:filename", this.downloadPackage.bind(this));

        return result;
    }
}
