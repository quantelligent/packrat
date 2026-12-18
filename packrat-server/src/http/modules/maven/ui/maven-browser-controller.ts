// this exposes the same published package list as the HTML pages for callers that need JSON.

import express from "express";
import type {MavenCatalog, MavenRepositoryPackages} from "@/http/modules/maven/ui/maven-catalog";
import type {AuthController} from "@/http/auth/auth-controller";
import * as routeParams from "@/http/route-params";
import type {EntityManager} from "@mikro-orm/sql";
import * as requestEntityManagers from "@quantgebra/barnowl-http/RequestEntityManagers.js";

// =====================================================================================================================
export class MavenBrowserController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // server entity manager; request transactions use the request fork.
    private readonly entityManager: EntityManager;
    // published package listing that supplies the JSON responses.
    private readonly mavenCatalog: MavenCatalog;
    // browser authentication guard mounted in front of the listing route.
    private readonly authController: AuthController;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(entityManager: EntityManager, mavenCatalog: MavenCatalog, authController: AuthController) {
        this.entityManager = entityManager;
        this.mavenCatalog = mavenCatalog;
        this.authController = authController;
    }

    // -----------------------------------------------------------------------------------------------------------------
    private async list(req: express.Request, res: express.Response): Promise<void> {
        try {
            const listing: MavenRepositoryPackages | null = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.mavenCatalog.packages(entityManager, routeParams.routeParam(req, "repository")),
            );
            if (listing) {
                res.json(listing);
            }
            else {
                res.status(404).json({error: "unknown_repository"});
            }
        }
        catch {
            res.status(500).json({error: "list_failed"});
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    createRouter(): express.Router {
        const result: express.Router = express.Router();
        result.get("/api/maven-browser/:repository", this.authController.requireBrowserUser.bind(this.authController), this.list.bind(this));
        return result;
    }
}
