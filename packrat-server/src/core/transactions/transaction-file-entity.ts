// this is one staged file of a transaction and how it is stored: the file's namespace path, the blob holding its
// bytes, and the package version its module said it belongs to. Together they are the transaction's manifest, kept
// after commit as the record of what the transaction published.
import {BigIntType, EntitySchema} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";
import type {TransactionFile} from "@/core/transactions/transaction";

// =====================================================================================================================
export class TransactionFileEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // stage a file in the caller's transaction: the file already staged at its path takes the new bytes, or a new one is
    // made, and the stale files at the given paths are removed, so the change is stored as a whole or not at all.
    static async stage(entityManager: EntityManager, transactionId: string, file: TransactionFile, stalePaths: string[]): Promise<TransactionFileEntity> {
        const found: TransactionFileEntity[] = await entityManager.find(
            TransactionFileEntity,
            {
                transactionId,
                path: {$in: [file.path, ...stalePaths]},
            },
        );
        let result: TransactionFileEntity | undefined = found.find((staged) => staged.path === file.path);
        const staleFiles: TransactionFileEntity[] = found.filter((staged) => staged.path !== file.path);
        for (const stale of staleFiles) {
            entityManager.remove(stale);
        }
        if (result !== undefined) {
            result.takeContent(file);
        }
        else {
            result = new TransactionFileEntity(transactionId, file);
            entityManager.persist(result);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the staged files of a transaction, in the order they were written.
    static async listByTransaction(entityManager: EntityManager, transactionId: string): Promise<TransactionFileEntity[]> {
        const result: TransactionFileEntity[] = await entityManager.find(
            TransactionFileEntity,
            {transactionId},
            {orderBy: {id: "asc"}},
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the files of several transactions, in the order they were staged.
    static async listByTransactions(entityManager: EntityManager, transactionIds: string[]): Promise<TransactionFileEntity[]> {
        const result: TransactionFileEntity[] = await entityManager.find(
            TransactionFileEntity,
            {transactionId: {$in: transactionIds}},
            {orderBy: {id: "asc"}},
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the staged files, of any transaction, whose bytes have any of the hashes.
    static async listBySha256s(entityManager: EntityManager, sha256s: string[]): Promise<TransactionFileEntity[]> {
        const result: TransactionFileEntity[] = await entityManager.find(TransactionFileEntity, {sha256: {$in: sha256s}});
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the row's number, assigned in the order files are written; writing a path again gives it a new number.
    readonly id!: number;
    // the transaction the file was written to.
    readonly transactionId: string;
    // the file's full namespace path, such as /maven/releases/com/example/demo/1.0.0/demo-1.0.0.jar.
    readonly path: string;
    // the blob holding the file's bytes.
    sha256: string;
    // the file's size in bytes.
    size: number;
    // the package the file belongs to.
    packageName: string;
    // the version of that package.
    packageVersion: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(transactionId: string, file: TransactionFile) {
        this.transactionId = transactionId;
        this.path = file.path;
        this.sha256 = file.sha256;
        this.size = file.size;
        this.packageName = file.package.name;
        this.packageVersion = file.package.version;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // take the bytes and package version of a file written again at the same path.
    takeContent(file: TransactionFile): void {
        this.sha256 = file.sha256;
        this.size = file.size;
        this.packageName = file.package.name;
        this.packageVersion = file.package.version;
    }
}

// =====================================================================================================================
// how a staged file is stored.
export const TransactionFileEntitySchema: EntitySchema<TransactionFileEntity> = new EntitySchema<TransactionFileEntity>({
    class: TransactionFileEntity,
    tableName: "transaction_files",
    properties: {
        id: {
            type: "integer",
            primary: true,
            autoincrement: true,
        },
        transactionId: {
            kind: "m:1",
            type: "TransactionEntity",
            mapToPk: true,
            fieldName: "transaction_id",
            deleteRule: "cascade",
        },
        path: {
            type: "text",
        },
        sha256: {
            type: "string",
            index: "transaction_files_sha256_idx",
        },
        size: {
            type: new BigIntType("number"),
        },
        packageName: {
            type: "text",
        },
        packageVersion: {
            type: "string",
        },
    },
    uniques: [
        {
            name: "transaction_files_transaction_path_uq",
            properties: ["transactionId", "path"],
        },
    ],
});
