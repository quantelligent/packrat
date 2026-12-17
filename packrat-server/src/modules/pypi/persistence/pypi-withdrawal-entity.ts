// this is a withdrawn Python release: installers skip it unless a requirement pins it exactly (PEP 592's "yanked"),
// and its files stay published. It belongs to the catalog version it withdraws.
import {EntitySchema} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
// the fields a withdrawal is created with.
export type PypiWithdrawalEntityInput = {
    versionId: string;
    reason: string;
    withdrawnAt: Date;
    withdrawnBy: string;
};

// =====================================================================================================================
export class PypiWithdrawalEntity {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // make the withdrawal of a version in the caller's transaction, which stores it when it commits.
    static create(entityManager: EntityManager, input: PypiWithdrawalEntityInput): PypiWithdrawalEntity {
        const result: PypiWithdrawalEntity = new PypiWithdrawalEntity(input);
        entityManager.persist(result);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the withdrawal of the catalog version, null when it is not withdrawn.
    static async findByVersion(entityManager: EntityManager, versionId: string): Promise<PypiWithdrawalEntity | null> {
        const result: PypiWithdrawalEntity | null = await entityManager.findOne(PypiWithdrawalEntity, {versionId});
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the withdrawals of the versions that were withdrawn, among several.
    static async listByVersions(entityManager: EntityManager, versionIds: string[]): Promise<PypiWithdrawalEntity[]> {
        const result: PypiWithdrawalEntity[] = await entityManager.find(PypiWithdrawalEntity, {versionId: {$in: versionIds}});
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the catalog version withdrawn.
    readonly versionId: string;
    // why installers should avoid the release, shown to them by pip.
    reason: string;
    // when it was withdrawn.
    withdrawnAt: Date;
    // who withdrew it.
    withdrawnBy: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(input: PypiWithdrawalEntityInput) {
        this.versionId = input.versionId;
        this.reason = input.reason;
        this.withdrawnAt = input.withdrawnAt;
        this.withdrawnBy = input.withdrawnBy;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // withdraw the version again, with a new reason, time and publisher.
    withdrawAgain(input: PypiWithdrawalEntityInput): void {
        this.reason = input.reason;
        this.withdrawnAt = input.withdrawnAt;
        this.withdrawnBy = input.withdrawnBy;
    }
}

// =====================================================================================================================
// how a withdrawal is stored.
export const PypiWithdrawalEntitySchema: EntitySchema<PypiWithdrawalEntity> = new EntitySchema<PypiWithdrawalEntity>({
    class: PypiWithdrawalEntity,
    tableName: "pypi_withdrawals",
    properties: {
        versionId: {
            kind: "m:1",
            type: "CatalogVersionEntity",
            mapToPk: true,
            primary: true,
            fieldName: "version_id",
        },
        reason: {
            type: "text",
        },
        withdrawnAt: {
            type: "Date",
        },
        withdrawnBy: {
            type: "string",
        },
    },
});
