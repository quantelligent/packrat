// persistence for custom RBAC permission rules, stored in order so administrators can inspect and remove rules on the
// Roles and Authentication pages.

import * as crypto from "node:crypto";
import {EntitySchema} from "@mikro-orm/core";
import type {EntityManager} from "@mikro-orm/sql";
import {GrantRuleJsonSchema} from "@/core/auth/grant-rule";
import type {GrantJsonType, GrantRuleJsonType} from "@/core/auth/grant-rule";
import {Validation} from "@/core/validation/validation";

// =====================================================================================================================
// input used when inserting a permission rule row.
export type GrantRuleRecordInput = {
    position: number;
    roleName: string;
    grants: GrantJsonType[];
};

// =====================================================================================================================
// one stored permission rule row in auth_grant_rule.
export class GrantRuleRecord {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // create and persist a permission rule row in the caller's transaction.
    public static create(entityManager: EntityManager, input: GrantRuleRecordInput): GrantRuleRecord {
        const result: GrantRuleRecord = new GrantRuleRecord(
            crypto.randomUUID(),
            input.position,
            input.roleName,
            JSON.stringify(input.grants),
        );
        entityManager.persist(result);
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // read all stored permission rules in display order, validating their JSON payloads.
    public static async listRules(entityManager: EntityManager): Promise<GrantRuleJsonType[]> {
        const rows: GrantRuleRecord[] = await entityManager.find(
            GrantRuleRecord,
            {},
            {orderBy: {position: "asc"}},
        );
        const result: GrantRuleJsonType[] = rows.map((row) => row.toJson());
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // replace the stored rule list in the caller's transaction without nativeDelete so pending changes stay coherent.
    public static async replaceRules(entityManager: EntityManager, rules: GrantRuleJsonType[]): Promise<void> {
        const existingRows: GrantRuleRecord[] = await entityManager.find(GrantRuleRecord, {});
        for (const existingRow of existingRows) {
            existingRow.delete(entityManager);
        }
        for (let index: number = 0; index < rules.length; index += 1) {
            const rule: GrantRuleJsonType = rules[index];
            GrantRuleRecord.create(
                entityManager,
                {
                    position: index,
                    roleName: rule.role,
                    grants: rule.grants,
                },
            );
        }
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // generated primary key for the row.
    public readonly id: string;
    // zero-based display order of the rule.
    public position: number;
    // name of the role receiving the grants.
    public roleName: string;
    // JSON-serialized array of GrantJsonType items.
    public grantsJson: string;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(id: string, position: number, roleName: string, grantsJson: string) {
        this.id = id;
        this.position = position;
        this.roleName = roleName;
        this.grantsJson = grantsJson;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // parse and validate this row into its domain JSON shape.
    public toJson(): GrantRuleJsonType {
        const parsedGrants: unknown = JSON.parse(this.grantsJson);
        const result: GrantRuleJsonType = Validation.parse(
            GrantRuleJsonSchema,
            {
                role: this.roleName,
                grants: parsedGrants,
            },
            "invalid_grant_rule_record",
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // remove this row in the caller's transaction.
    public delete(entityManager: EntityManager): void {
        entityManager.remove(this);
    }
}

// =====================================================================================================================
// MikroORM entity schema for auth_grant_rule.
export const GrantRuleRecordSchema: EntitySchema<GrantRuleRecord> = new EntitySchema<GrantRuleRecord>({
    class: GrantRuleRecord,
    tableName: "auth_grant_rule",
    properties: {
        id: {
            type: "string",
            primary: true,
        },
        position: {
            type: "integer",
            index: true,
        },
        roleName: {
            type: "string",
            index: true,
        },
        grantsJson: {
            type: "text",
        },
    },
});
