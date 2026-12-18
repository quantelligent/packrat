// native Maven deploys into a transaction-specific repository URL. The URL identifies the upload without
// changing the POM, adding a Maven plugin, or relying on a most-recent-transaction guess.
import express, { Request, Response, Router, RequestHandler } from "express";
import type {TransactionService} from "@/core/transactions/transaction-service";
import type {AuditService} from "@/core/audit/audit-service";
import {GitHubTraceability} from "@/core/transactions/github-traceability";
import {TransactionError, TransactionSource} from "@/core/transactions/transaction";
import {TransactionController} from "@/http/transactions/transaction-controller";
import type {MavenModule} from "@/modules/maven/maven-module";
import type {MavenReleaseRepository} from "@/modules/maven/persistence/maven-release-repository";
import {MavenReleaseTarget, ReleaseTarget} from "@/modules/maven/protocol/maven-release-target";
import {MavenResponseWriter} from "@/http/modules/maven/api/maven-response-writer";
import type {AuthController} from "@/http/auth/auth-controller";
import * as routeParams from "@/http/route-params";
import type {EntityManager} from "@mikro-orm/sql";
import * as requestEntityManagers from "@quantgebra/barnowl-http/RequestEntityManagers.js";
import type {Actor} from "@/core/auth/actor";

// =====================================================================================================================
export class MavenDeploymentController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // server entity manager; request transactions use the request fork.
    private readonly entityManager: EntityManager;
    // upload transaction lifecycle service used to inspect and stage uploads.
    private readonly transactionService: TransactionService;
    // the Maven module, resolving the repository named in a deployment URL.
    private readonly mavenModule: MavenModule;
    // authentication controller requiring a package actor for deployment requests.
    private readonly authController: AuthController;
    // shared audit service recording request failures.
    private readonly auditService: AuditService;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(
        entityManager: EntityManager,
        transactionService: TransactionService,
        mavenModule: MavenModule,
        authController: AuthController,
        auditService: AuditService
    ) {
        this.entityManager = entityManager;
        this.transactionService = transactionService;
        this.mavenModule = mavenModule;
        this.authController = authController;
        this.auditService = auditService;
    }

    // -----------------------------------------------------------------------------------------------------------------
    private endpoint(handler: (req: Request, res: Response) => Promise<void>): RequestHandler {
        return (req, res): void => {
            void handler.call(this, req, res)
                .catch((error: unknown) => TransactionController.failure(req, res, error, this.auditService));
        };
    }

    // -----------------------------------------------------------------------------------------------------------------
    // optional source headers remain supported without putting transaction IDs into a POM.
    private source(req: Request): TransactionSource | undefined {
        let result: TransactionSource | undefined;
        const source: GitHubTraceability = GitHubTraceability.fromOptionalValues(req.get("X-PackRat-Github-Commit"), req.get("X-PackRat-Github-Repo"));
        if (source.githubCommit || source.githubRepo) {
            result = {
                ...(source.githubCommit ? {githubCommit: source.githubCommit} : {}),
                ...(source.githubRepo ? {githubRepo: source.githubRepo} : {}),
            };
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // resolve the repository named in the request's URL.
    private repository(req: Request): MavenReleaseRepository {
        const result: MavenReleaseRepository | null = this.mavenModule.releases(routeParams.routeParam(req, "repository"));
        if (result === null) {
            throw new TransactionError(404, "unknown_repository");
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // metadata PUTs are acknowledged but the server continues to generate its own download metadata.
    private async upload(req: Request, res: Response): Promise<void> {
        const id: string = routeParams.routeParam(req, "id");
        const mavenReleaseRepository: MavenReleaseRepository = this.repository(req);
        const relativePath: string = routeParams.wildcardPath(req, "path");
        const target: ReleaseTarget | null = MavenReleaseTarget.parse(relativePath);
        if (!target) {
            throw new TransactionError(400, MavenReleaseTarget.rejectionCode(relativePath));
        }
        if (target.kind === "file") {
            if (!Buffer.isBuffer(req.body)) {
                throw new TransactionError(400, "invalid_upload_body");
            }
            await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
                (entityManager: EntityManager) => this.transactionService.stage(
                    entityManager,
                    id,
                    req.auth!,
                    mavenReleaseRepository.mount,
                    [
                        {
                            path: relativePath,
                            buffer: req.body,
                            source: this.source(req),
                        },
                    ],
                ),
            );
        }
        res.status(201).json({
            id,
            status: "staged",
        });
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the published metadata a deploy reads, after checking that the actor owns the transaction, in the request's
    // transaction; null for any other path, which deploys do not read.
    private async metadataOf(
        entityManager: EntityManager,
        id: string,
        actor: Actor,
        mavenReleaseRepository: MavenReleaseRepository,
        target: ReleaseTarget,
    ): Promise<string | null> {
        let result: string | null = null;
        await this.transactionService.inspect(entityManager, id, actor);
        if (target.kind === "metadata") {
            result = await mavenReleaseRepository.metadataXml(entityManager, target);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Maven reads existing metadata during deploy. This never commits staging.
    private async read(req: Request, res: Response): Promise<void> {
        const mavenReleaseRepository: MavenReleaseRepository = this.repository(req);
        const target: ReleaseTarget | null = MavenReleaseTarget.parse(routeParams.wildcardPath(req, "path"));
        if (!target) {
            throw new TransactionError(400, MavenReleaseTarget.rejectionCode(routeParams.wildcardPath(req, "path")));
        }
        const id: string = routeParams.routeParam(req, "id");
        const actor: Actor = req.auth!;
        const xml: string | null = await requestEntityManagers.entityManagerOf<EntityManager>(res).transactional(
            (entityManager: EntityManager) => this.metadataOf(entityManager, id, actor, mavenReleaseRepository, target),
        );
        const checksum: "sha1" | "md5" | null = target.kind === "metadata" ? target.checksum : null;
        if (xml) {
            new MavenResponseWriter(res).xml(xml, checksum);
        }
        else {
            res.status(404).end();
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // a deployment URL names the transaction and the repository mount, /transactions/<id>/maven/<repository>/.
    createRouter(): Router {
        const result: Router = express.Router();
        const raw: RequestHandler = express.raw({
            type: () => true,
            limit: "128mb",
        });
        const actor: RequestHandler = this.authController.requirePackageActor.bind(this.authController);
        const deployment: string = "/transactions/:id/maven/:repository/{*path}";
        result.get(deployment, actor, this.endpoint(this.read));
        result.head(deployment, actor, this.endpoint(this.read));
        result.put(deployment, actor, raw, this.endpoint(this.upload));
        return result;
    }
}
