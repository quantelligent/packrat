// this saves users of the auth package for tests, the way a provider's sign-in did: the same issuer and subject are the
// same user, whose name is taken again each time.

import * as crypto from "node:crypto";
import type {EntityManager} from "@mikro-orm/sql";
import {UserRecord} from "@quantgebra/barnowl-auth/UserRecord.js";

// ---------------------------------------------------------------------------------------------------------------------
// who a test user is.
export type TestUserInput = {
    // who vouches for the user.
    issuer: string;
    // what the issuer calls the user.
    subject: string;
    // the user name.
    username: string;
    // the name shown, when there is one.
    name?: string | null;
    // the email address, when there is one.
    email?: string | null;
};

// ---------------------------------------------------------------------------------------------------------------------
// save the user, made the first time and given the name again after, and return them as stored.
export async function saveTestUser(entityManager: EntityManager, input: TestUserInput): Promise<UserRecord> {
    const result: UserRecord = await entityManager.transactional((inner: EntityManager) => saveTestUserIn(inner, input));
    return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// make the user the first time, or give it the name again, in the caller's transaction.
async function saveTestUserIn(entityManager: EntityManager, input: TestUserInput): Promise<UserRecord> {
    let result: UserRecord | null = await UserRecord.findByIssuerAndSubject(entityManager, input.issuer, input.subject);
    if (result === null) {
        result = UserRecord.create(
            entityManager,
            {
                id: crypto.randomUUID(),
                issuer: input.issuer,
                subject: input.subject,
                username: input.username,
                displayName: input.name ?? input.username,
                email: input.email ?? null,
                isDisabled: false,
                createdAt: new Date(),
            },
        );
    }
    else {
        result.username = input.username;
        result.displayName = input.name ?? input.username;
        result.email = input.email ?? null;
        result.isDisabled = false;
    }
    return result;
}
