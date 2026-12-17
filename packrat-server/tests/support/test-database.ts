// this gives tests a database of their own: an in-memory SQLite database by default, or the Postgres database named by
// TEST_DATABASE_URL, so the suite can run against either. It creates the tables and clears every record between tests.
import * as path from "node:path";
import * as os from "node:os";
import {Database} from "@/database";

// the Postgres database to test against, when one is named; never the development or production database.
export const TEST_DATABASE_URL: string | null = process.env.TEST_DATABASE_URL?.trim() || null;

// =====================================================================================================================
// the rows a test query returns.
export type TestQueryResult<Row> = {
    rows: Row[];
};

// =====================================================================================================================
// a database for tests.
export class TestDatabase extends Database {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // whether this test database has created its tables.
    private isSchemaReady: boolean;

    // -----------------------------------------------------------------------------------------------------------------
    // an in-memory SQLite database, or the configured Postgres test database; nothing connects until first use.
    constructor() {
        super(Database.orm(TEST_DATABASE_URL, TEST_DATABASE_URL === null ? Database.inMemory : path.join(os.tmpdir(), "unused.db")));
        this.isSchemaReady = false;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // create the tables the first time, starting a Postgres test database from an empty schema, then remove every
    // record.
    async reset(): Promise<void> {
        if (!this.isSchemaReady) {
            if (!this.isSqlite) {
                await this.entityManager().getConnection().execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
            }
            await this.updateSchema();
            this.isSchemaReady = true;
        }
        await this.clear();
    }

    // -----------------------------------------------------------------------------------------------------------------
    // run SQL written for both databases; $1, $2... placeholders are accepted and must appear in order.
    async query<Row>(sql: string, values: unknown[] = []): Promise<TestQueryResult<Row>> {
        const positional: string = sql.replace(/\$\d+/g, "?");
        const rows: Row[] = await this.entityManager().getConnection().execute<Row[]>(positional, values);
        const result: TestQueryResult<Row> = {rows};
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // forget that the tables exist and close the connection; an in-memory database is gone after this.
    override async close(): Promise<void> {
        this.isSchemaReady = false;
        await super.close();
    }
}
