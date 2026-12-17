// this drives the upload lifecycle as a request would: each call is an entry point that opens one database transaction
// for one operation of the transaction service, so tests can use the service without opening transactions themselves.
// A commit that loses a race with another is reported as the request would report it.
import type {EntityManager} from "@mikro-orm/sql";
import type {Actor} from "@/core/auth/actor";
import {TransactionError} from "@/core/transactions/transaction";
import type {Transaction} from "@/core/transactions/transaction";
import type {IncomingFile} from "@/core/transactions/transaction-publisher";
import type {TransactionService} from "@/core/transactions/transaction-service";
import type {Mount} from "@/core/namespace/mount";

// =====================================================================================================================
export class TransactionClient {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the entity manager each call opens its transaction on.
    private readonly entityManager: EntityManager;
    // the service each call runs one operation of.
    readonly transactionService: TransactionService;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(entityManager: EntityManager, transactionService: TransactionService) {
        this.entityManager = entityManager;
        this.transactionService = transactionService;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // run one operation in a transaction of its own, reporting a lost race as the request would.
    private async run<T>(operation: (entityManager: EntityManager) => Promise<T>): Promise<T> {
        let result: T;
        try {
            result = await this.entityManager.transactional(operation);
        }
        catch (error: unknown) {
            throw TransactionError.ofDatabase(error);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    async begin(actor: Actor): Promise<Transaction> {
        const result: Transaction = await this.run(async (entityManager: EntityManager) => this.transactionService.begin(entityManager, actor));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    async inspect(id: string, actor: Actor): Promise<Transaction> {
        const result: Transaction = await this.run((entityManager: EntityManager) => this.transactionService.inspect(entityManager, id, actor));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    async stage(id: string, actor: Actor, mount: Mount, files: IncomingFile[]): Promise<Transaction> {
        const result: Transaction = await this.run((entityManager: EntityManager) => this.transactionService.stage(entityManager, id, actor, mount, files));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    async updateSource(id: string, actor: Actor, body: unknown): Promise<Transaction> {
        const result: Transaction = await this.run((entityManager: EntityManager) => this.transactionService.updateSource(entityManager, id, actor, body));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    async commit(id: string, actor: Actor): Promise<Transaction> {
        const result: Transaction = await this.run((entityManager: EntityManager) => this.transactionService.commit(entityManager, id, actor));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    async cancel(id: string, actor: Actor): Promise<Transaction> {
        const result: Transaction = await this.run((entityManager: EntityManager) => this.transactionService.cancel(entityManager, id, actor));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // expire the abandoned open uploads, as the server's cleanup does.
    async expireAbandoned(): Promise<void> {
        await this.run((entityManager: EntityManager) => this.transactionService.expireAbandoned(entityManager));
    }
}
