// this checks that PackRat loads the shared auth, RBAC, and HTTP packages from their builds and registers both record sets.

import {describe, expect, it} from "vitest";
import * as authSchemasModule from "@quantgebra/barnowl-auth/AuthSchemas.js";
import * as rbacSchemasModule from "@quantgebra/barnowl-rbac/RbacSchemas.js";
import {AdministratorsRolePolicy} from "@quantgebra/barnowl-rbac/AdministratorsRolePolicy.js";
import {SessionCookie} from "@quantgebra/barnowl-http/SessionCookie.js";

describe("shared auth packages", () => {
    it("loads auth and RBAC schemas from their builds", () => {
        const authTables: string[] = authSchemasModule.AUTH_SCHEMAS.map((schema) => schema.meta.tableName ?? "");
        const rbacTables: string[] = rbacSchemasModule.RBAC_SCHEMAS.map((schema) => schema.meta.tableName ?? "");
        expect(authTables).toContain("app_user");
        expect(authTables).toContain("app_login_session");
        expect(authTables).toContain("app_api_key");
        expect(rbacTables).toContain("auth_role");
        expect(rbacTables).toContain("app_user_role");
    });

    it("loads the shared administrator policy and session cookie", () => {
        const policy: AdministratorsRolePolicy = new AdministratorsRolePolicy();
        const cookie: SessionCookie = new SessionCookie("packrat_test");
        expect(policy.isReservedRoleName("packrat-role")).toBe(false);
        expect(cookie.name).toBe("packrat_test");
    });
});
