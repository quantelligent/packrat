// this represents the identity making an application request. Browser logins, personal API keys, service-account API
// keys, and internal system tasks share one common shape for RBAC checks, repository write checks, and audit labels.

import type {ApiKeyRecord} from "@quantgebra/barnowl-auth/apikey/ApiKeyRecord.js";
import {UserRecord} from "@quantgebra/barnowl-auth/UserRecord.js";
import {RoleRecord} from "@quantgebra/barnowl-rbac/RoleRecord.js";

// =====================================================================================================================
// the kinds of authenticated principal recognized by PackRat.
export type ActorKind = "session_user" | "api_key_user" | "system";

// =====================================================================================================================
// this represents the identity making an application request.
export class Actor {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // -----------------------------------------------------------------------------------------------------------------
    // create the request actor from a browser user's login-time roles; browser cookies never publish packages directly.
    public static fromSessionUser(
        user: UserRecord,
        roleNames: string[],
        isAdmin: boolean = roleNames.includes(RoleRecord.ADMINISTRATORS),
    ): Actor {
        const result: Actor = new Actor(
            "session_user",
            isAdmin,
            user.issuer === UserRecord.SERVICE_ISSUER,
            false,
            user.id,
            user.username,
            undefined,
            [],
            roleNames,
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // create the request actor from an active personal or service-account API key and its resolved RBAC publish paths;
    // API keys never carry browser-only server administration rights.
    public static fromApiKey(
        owner: UserRecord,
        apiKey: ApiKeyRecord,
        roleNames: string[],
        isAdmin: boolean = false,
        repositoryPaths: readonly string[] = [],
    ): Actor {
        const effectiveAdmin: boolean = !apiKey.isReadOnly && isAdmin;
        const result: Actor = new Actor(
            "api_key_user",
            effectiveAdmin,
            owner.issuer === UserRecord.SERVICE_ISSUER,
            apiKey.isReadOnly,
            owner.id,
            owner.username,
            apiKey.id,
            repositoryPaths,
            roleNames,
        );
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // create an actor for a task the server runs itself, such as an administrative import, which may publish anywhere.
    public static system(name: string): Actor {
        const result: Actor = new Actor(
            "system",
            true,
            false,
            false,
            undefined,
            name,
            undefined,
            ["/"],
            [],
        );
        return result;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // how the actor authenticated: a browser session, an API key, or a server-internal task.
    public readonly kind: ActorKind;
    // whether this actor holds effective administrator access on this request.
    public readonly isAdmin: boolean;
    // whether the underlying user account is a non-interactive service account.
    public readonly isServiceAccount: boolean;
    // whether this actor authenticated with an API key capped by a read-only ceiling.
    public readonly isReadOnlyKey: boolean;
    // internal ID linking this actor to a saved user or service account.
    public readonly userId?: string;
    // login name of the authenticated user or service account, or the name of a system task.
    public readonly loginName?: string;
    // database ID of the API key used for this operation, when kind is api_key_user.
    public readonly apiKeyId?: string;
    // namespace paths this actor may publish to; "/" means every repository.
    public readonly repositoryPaths: readonly string[];
    // RBAC roles resolved for this actor.
    public readonly roleNames: readonly string[];

    // -----------------------------------------------------------------------------------------------------------------
    private constructor(
        kind: ActorKind,
        isAdmin: boolean,
        isServiceAccount: boolean,
        isReadOnlyKey: boolean,
        userId?: string,
        loginName?: string,
        apiKeyId?: string,
        repositoryPaths: readonly string[] = [],
        roleNames: readonly string[] = [],
    ) {
        if (kind === "system") {
            if (!loginName) {
                throw new Error("invalid_actor_system");
            }
        }
        else if (!userId) {
            throw new Error("invalid_actor_user");
        }
        if (kind === "api_key_user" && !apiKeyId) {
            throw new Error("invalid_actor_api_key");
        }
        this.kind = kind;
        this.isAdmin = isAdmin;
        this.isServiceAccount = isServiceAccount;
        this.isReadOnlyKey = isReadOnlyKey;
        this.userId = userId;
        this.loginName = loginName;
        this.apiKeyId = apiKeyId;
        this.repositoryPaths = repositoryPaths;
        this.roleNames = roleNames;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // whether this actor may write a file at a namespace path: one of its authorized paths equals or contains it.
    public canWrite(namespacePath: string): boolean {
        const result: boolean = this.repositoryPaths.some((repositoryPath) => {
            const isWholeNamespace: boolean = repositoryPath === "/";
            const isUnderRepository: boolean = namespacePath === repositoryPath
                || namespacePath.startsWith(`${repositoryPath}/`);
            return isWholeNamespace || isUnderRepository;
        });
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // whether this actor may write anywhere beneath a namespace path, such as a repository's mount, so a request can be
    // refused before its body is read.
    public canWriteWithin(namespacePath: string): boolean {
        const hasRepositoryInside: boolean = this.repositoryPaths.some(
            (repositoryPath) => repositoryPath.startsWith(`${namespacePath}/`),
        );
        const result: boolean = this.canWrite(namespacePath) || hasRepositoryInside;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // return a short stable principal label for provenance records, catalog commits, and logs.
    public label(): string {
        let result: string;
        if (this.kind === "system") {
            result = `system:${this.loginName}`;
        }
        else if (this.isServiceAccount) {
            result = `service:${this.loginName ?? "account"}`;
        }
        else {
            result = this.loginName ? `user:${this.loginName}` : "service:packrat";
        }
        return result;
    }
}
