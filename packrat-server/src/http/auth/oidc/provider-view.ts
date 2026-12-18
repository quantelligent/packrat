import type {EntityManager} from "@mikro-orm/sql";
import {OidcProviderRecord} from "@quantgebra/barnowl-auth/oidc/OidcProviderRecord.js";
import type {OidcProviderSettings} from "@quantgebra/barnowl-auth/oidc/OidcProviderSettings.js";

// =====================================================================================================================
// a provider as the settings page shows it, with whether a secret exists but never the secret.
export type ProviderView = {
    name: string;
    label: string;
    issuer: string;
    clientId: string;
    isSecretPresent: boolean;
    scopes: string;
    groupsClaim: string;
    usernameClaim: string;
    nameClaim: string;
    emailClaim: string;
    logout: string;
    isInsecureHttpAllowed: boolean;
    authorizeParameters: string;
    callbackUrl: string;
};

// =====================================================================================================================
// read every provider as a safe page view in the caller's transaction.
export async function listProviderViews(entityManager: EntityManager, origin: string): Promise<ProviderView[]> {
    const records: OidcProviderRecord[] = await OidcProviderRecord.listAll(entityManager);
    const result: ProviderView[] = records.map((record) => describeProvider(record, origin));
    return result;
}

// =====================================================================================================================
// describe one provider without exposing its client secret.
function describeProvider(record: OidcProviderRecord, origin: string): ProviderView {
    const provider: OidcProviderSettings = record.toSettings();
    const result: ProviderView = {
        name: provider.name,
        label: provider.label,
        issuer: provider.issuer,
        clientId: provider.clientId,
        isSecretPresent: record.hasSecret(),
        scopes: provider.scopes.join(" "),
        groupsClaim: provider.claims.groups,
        usernameClaim: provider.claims.username,
        nameClaim: provider.claims.name,
        emailClaim: provider.claims.email,
        logout: provider.logout,
        isInsecureHttpAllowed: provider.isInsecureHttpAllowed,
        authorizeParameters: Object.entries(provider.authorizeParameters).map(([name, value]) => `${name}=${value}`).join("\n"),
        callbackUrl: `${origin}/auth/oidc/${encodeURIComponent(provider.name)}/callback`,
    };
    return result;
}
