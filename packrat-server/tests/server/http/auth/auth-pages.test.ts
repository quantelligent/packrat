// this file checks signing in with an account of PackRat: the first administrator's link, signing in and out, wrong
// passwords, links that cannot be used, changing the password, and what the browser is told about who is signed in.

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import request from "supertest";
import {afterAll, afterEach, beforeEach, describe, expect, it} from "vitest";
import {Main} from "@/main";
import {ServerConfig} from "@/server/server-config";
import * as testUtils from "@/tests/support/test-utils";
import type {FirstAdministratorOutcome, InviteLink} from "@quantgebra/barnowl-auth/local/LocalAuthentication.js";

const PASSWORD: string = "correct horse battery staple";

// temporary test folder removed after the test finishes.
let root: string;
// the server of the test, closed after it.
let main: Main;

beforeEach(async () => {
    testUtils.applyTestEnv();
    await testUtils.testDatabase.reset();
    root = await fs.mkdtemp(path.join(os.tmpdir(), "packrat-auth-pages-"));
    main = new Main(
        new ServerConfig({
            core: {
                isInsecureHttpAllowed: true,
                dataRoot: root,
                databaseUrl: null,
                publicPath: path.resolve(__dirname, "..", "..", "..", "..", "ui", "public"),
                cleanupIntervalMs: 0,
            },
            modules: {
                artifacts: {},
            },
        }),
        {database: testUtils.testDatabase},
    );
});

afterEach(async () => {
    await main.close();
    await fs.rm(root, {recursive: true, force: true});
});

afterAll(async () => {
    await testUtils.testDatabase.close();
});

// ---------------------------------------------------------------------------------------------------------------------
// the path of a link that the server made, which the test's agent opens.
function pathOf(link: InviteLink): string {
    const result: string = link.path;
    return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// the first administrator's link, which a server with no accounts makes.
async function firstAdministratorLink(): Promise<InviteLink> {
    const outcome: FirstAdministratorOutcome = await main.packRatServer.ensureFirstAdministrator();
    if (outcome.kind !== "link") {
        throw new Error("expected the first administrator's link");
    }
    return outcome.link;
}

// ---------------------------------------------------------------------------------------------------------------------
// the value of the hidden field that carries the secret of the login, in a page.
function csrfTokenIn(page: string): string {
    const result: string = /name="_csrf" value="([^"]+)"/.exec(page)?.[1] ?? "";
    return result;
}

describe("signing in with an account of PackRat", () => {
    it("lets the first administrator choose a password with the link, and signs them in as one", async () => {
        const link: InviteLink = await firstAdministratorLink();
        expect(link.path).toMatch(/^\/invite\/[A-Za-z0-9_-]{43}$/);

        const browser: ReturnType<typeof request.agent> = request.agent(main.httpServer.application);
        const page: request.Response = await browser.get(pathOf(link)).expect(200);
        expect(page.text).toContain("Choose the password of the account admin");

        // two passwords that differ, or one that is too short, are refused and the link still works
        await browser.post(pathOf(link)).type("form")
            .send({password: PASSWORD, confirmation: "something else"}).expect(400);
        await browser.post(pathOf(link)).type("form").send({password: "short", confirmation: "short"}).expect(400);

        await browser.post(pathOf(link)).type("form").send({password: PASSWORD, confirmation: PASSWORD})
            .expect(303)
            .expect("location", "/");
        const me: request.Response = await browser.get("/api/me").expect(200);
        expect(me.body.user).toMatchObject({
            loginName: "admin",
            name: "Administrator",
            isAdmin: true,
        });

        // the link is used up, and the server makes no new one once there is an account
        await request(main.httpServer.application).get(pathOf(link)).expect(404);
        expect((await main.packRatServer.ensureFirstAdministrator()).kind).toBe("not_needed");
    });

    it("signs in and out with the password, and says the same for every wrong one", async () => {
        const link: InviteLink = await firstAdministratorLink();
        await request(main.httpServer.application).post(pathOf(link)).type("form")
            .send({password: PASSWORD, confirmation: PASSWORD}).expect(303);

        const browser: ReturnType<typeof request.agent> = request.agent(main.httpServer.application);
        const wrong: request.Response = await browser.post("/auth/login").type("form")
            .send({username: "admin", password: "not the password at all"}).expect(401);
        const nobody: request.Response = await browser.post("/auth/login").type("form")
            .send({username: "nobody", password: PASSWORD}).expect(401);
        expect(wrong.text).toContain("The user name or the password is not right.");
        expect(nobody.text).toContain("The user name or the password is not right.");
        expect((await browser.get("/api/me").expect(200)).body.user).toBeNull();

        // signing in goes back to the page that asked, and never to another site
        await browser.post("/auth/login").type("form")
            .send({username: "admin", password: PASSWORD, returnTo: "//evil.example.test/"})
            .expect(303)
            .expect("location", "/");
        expect((await browser.get("/api/me").expect(200)).body.user.loginName).toBe("admin");
        await browser.get("/auth/logout").expect(302);
        expect((await browser.get("/api/me").expect(200)).body.user).toBeNull();
    });

    it("sends a browser that is not signed in to the sign-in page, which returns to where it was going", async () => {
        const link: InviteLink = await firstAdministratorLink();
        await request(main.httpServer.application).post(pathOf(link)).type("form")
            .send({password: PASSWORD, confirmation: PASSWORD}).expect(303);
        const page: request.Response = await request(main.httpServer.application).get("/profile").expect(303);
        expect(page.headers.location).toBe("/auth/login?next=%2Fprofile");
        const login: request.Response = await request(main.httpServer.application).get(page.headers.location).expect(200);
        expect(login.text).toContain('name="returnTo" value="/profile"');
    });

    it("changes the password with the present one, from its own page only, and ends the other logins", async () => {
        const link: InviteLink = await firstAdministratorLink();
        const browser: ReturnType<typeof request.agent> = request.agent(main.httpServer.application);
        await browser.post(pathOf(link)).type("form").send({password: PASSWORD, confirmation: PASSWORD}).expect(303);
        const other: ReturnType<typeof request.agent> = request.agent(main.httpServer.application);
        await other.post("/auth/login").type("form").send({username: "admin", password: PASSWORD}).expect(303);

        const page: request.Response = await browser.get("/auth/password").expect(200);
        const csrfToken: string = csrfTokenIn(page.text);
        expect(csrfToken.length).toBeGreaterThan(20);
        const newPassword: string = "a brand new long password";

        // a form without the secret of the login, as another site would send it, changes nothing
        await browser.post("/auth/password").type("form")
            .send({current: PASSWORD, password: newPassword, confirmation: newPassword}).expect(403);
        await browser.post("/auth/password").type("form")
            .send({_csrf: csrfToken, current: "wrong password here", password: newPassword, confirmation: newPassword})
            .expect(401);
        const changed: request.Response = await browser.post("/auth/password").type("form")
            .send({_csrf: csrfToken, current: PASSWORD, password: newPassword, confirmation: newPassword})
            .expect(200);
        expect(changed.text).toContain("Your password was changed.");

        // this login goes on, the other one has ended, and only the new password signs in
        expect((await browser.get("/api/me").expect(200)).body.user.loginName).toBe("admin");
        expect((await other.get("/api/me").expect(200)).body.user).toBeNull();
        await request(main.httpServer.application).post("/auth/login").type("form")
            .send({username: "admin", password: PASSWORD}).expect(401);
        await request(main.httpServer.application).post("/auth/login").type("form")
            .send({username: "admin", password: newPassword}).expect(303);
    });

    it("refuses a link that is no link", async () => {
        const page: request.Response = await request(main.httpServer.application)
            .get("/invite/not-a-real-link").expect(404);
        expect(page.text).toContain("This link cannot be used");
        await request(main.httpServer.application).post("/invite/not-a-real-link").type("form")
            .send({password: PASSWORD, confirmation: PASSWORD}).expect(404);
    });
});
