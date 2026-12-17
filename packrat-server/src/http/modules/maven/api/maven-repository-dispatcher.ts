// this resolves /maven/<repository> requests to the configured repository's read controller.

import * as express from "express";
import type {MavenModule} from "@/modules/maven/maven-module";
import type {MavenReleaseRepository} from "@/modules/maven/persistence/maven-release-repository";
import {MavenReleaseController} from "@/http/modules/maven/api/maven-release-controller";
import type {AuditService} from "@/core/audit/audit-service";
import type {DownloadStats} from "@/core/stats/download-stats";
import * as routeParams from "@/http/route-params";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class MavenRepositoryDispatcher {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // server entity manager; request transactions use the request fork.
    private readonly entityManager: EntityManager;
    // the Maven module, whose served repositories are resolved while routing.
    private readonly mavenModule: MavenModule;
    // audit log the read controllers record downloads in.
    private readonly auditService: AuditService;
    // download counters the read controllers update.
    private readonly downloadStats: DownloadStats;
    // one read controller per repository name, built on first use so repositories created at runtime are served.
    private readonly controllers: Map<string, express.Router>;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(entityManager: EntityManager, mavenModule: MavenModule, auditService: AuditService, downloadStats: DownloadStats) {
        this.entityManager = entityManager;
        this.mavenModule = mavenModule;
        this.auditService = auditService;
        this.downloadStats = downloadStats;
        this.controllers = new Map();
    }

    // -----------------------------------------------------------------------------------------------------------------
    // find the read controller for a configured repository, building it the first time, or null for an unknown name.
    private controller(name: string): express.Router | null {
        let result: express.Router | null = null;
        const releases: MavenReleaseRepository | null = this.mavenModule.releases(name);
        if (releases !== null) {
            result = this.controllers.get(name) ?? null;
            if (!result) {
                result = new MavenReleaseController(this.entityManager, releases, this.auditService, this.downloadStats).createRouter();
                this.controllers.set(name, result);
            }
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // reject unknown repositories, then hand over to the repository's controller.
    private dispatch(req: express.Request, res: express.Response, next: express.NextFunction): void {
        const controller: express.Router | null = this.controller(routeParams.routeParam(req, "name"));
        if (controller) {
            controller(req, res, next);
        }
        else {
            res.status(404).json({error: "unknown_repository"});
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // connect the parameterized repository route; authentication is attached by the caller.
    createRouter(): express.Router {
        const result: express.Router = express.Router({mergeParams: true});
        result.use("/maven/:name", this.dispatch.bind(this));
        return result;
    }
}
