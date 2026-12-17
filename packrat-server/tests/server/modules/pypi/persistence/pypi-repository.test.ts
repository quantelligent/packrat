// these tests check how published Python files are read back from the catalog and blob store, with the metadata kept
// for each, and that a finished file name never changes its bytes, while a release still accepts new files.

import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {TransactionFixture} from "@/tests/support/transactions/transaction-fixture";
import {PypiDistribution} from "@/modules/pypi/model/pypi-distribution";
import {PypiProject} from "@/modules/pypi/model/pypi-project";
import {PypiVersion} from "@/modules/pypi/model/pypi-version";
import {PypiModule} from "@/modules/pypi/pypi-module";
import {PypiTestPackage} from "@/tests/support/pypi/pypi-test-package";
import type {Transaction} from "@/core/transactions/transaction";
import type {PypiWithdrawalEntity} from "@/modules/pypi/persistence/pypi-withdrawal-entity";
import type {EntityManager} from "@mikro-orm/sql";

let transactionFixture: TransactionFixture;
beforeEach(async () => {
    transactionFixture = await TransactionFixture.create();
});
afterEach(async () => {
    await transactionFixture.close();
});

describe("Python repository", () => {
    it("reads a published wheel back with its metadata, publisher and bytes, and accepts an identical retry", async () => {
        const sample: PypiTestPackage = new PypiTestPackage();
        await transactionFixture.publishPython([transactionFixture.pythonFile(sample)]);
        await transactionFixture.publishPython([transactionFixture.pythonFile(sample)]);
        const files: PypiDistribution[] = await transactionFixture.pypiRepository.files(transactionFixture.reader(), new PypiProject("packrat-sample"));
        expect(files).toHaveLength(1);
        expect(files[0].fileName).toBe(sample.fileName);
        expect(files[0].metadata.requiresPython).toBe(">=3.9");
        expect(files[0].uploadedBy).toBe(transactionFixture.actor.label());
        expect(await transactionFixture.pypiRepository.download(transactionFixture.reader(), files[0])).toEqual(sample.wheel());
        const found: PypiDistribution | null = await transactionFixture.pypiRepository.find(transactionFixture.reader(), new PypiProject("packrat-sample"), new PypiVersion("1.0"), sample.fileName);
        expect(found?.sha256).toBe(files[0].sha256);
        expect(await transactionFixture.pypiRepository.find(transactionFixture.reader(), new PypiProject("packrat-sample"), new PypiVersion("2.0"), sample.fileName)).toBeNull();
    });

    it("refuses other bytes under a published file name and leaves the transaction open", async () => {
        const sample: PypiTestPackage = new PypiTestPackage();
        await transactionFixture.publishPython([transactionFixture.pythonFile(sample)]);
        const changed: Buffer = sample.wheel("Metadata-Version: 2.4\nName: packrat-sample\nVersion: 1.0.0\n\nchanged");
        const transaction: Transaction = await transactionFixture.transactionClient.begin(transactionFixture.actor);
        await transactionFixture.transactionClient.stage(transaction.id, transactionFixture.actor, PypiModule.mount, [transactionFixture.pythonFile(sample, changed)]);
        await expect(transactionFixture.transactionClient.commit(transaction.id, transactionFixture.actor)).rejects.toThrow("file_already_exists");
        expect((await transactionFixture.load(transaction.id)).status).toBe("open");
        const files: PypiDistribution[] = await transactionFixture.pypiRepository.files(transactionFixture.reader(), new PypiProject("packrat-sample"));
        expect(await transactionFixture.pypiRepository.download(transactionFixture.reader(), files[0])).toEqual(sample.wheel());
    });

    it("adds a later file to a published release, and puts every spelling of a name in one project", async () => {
        const first: PypiTestPackage = new PypiTestPackage("My_Package");
        await transactionFixture.publishPython([transactionFixture.pythonFile(first)]);
        const wheel: Buffer = first.wheel();
        const platform: string = first.fileName.replace("-py3", "-1-py3");
        await transactionFixture.publishPython([
            {
                ...transactionFixture.pythonFile(first, wheel),
                path: platform,
            },
        ]);
        await transactionFixture.publishPython([transactionFixture.pythonFile(new PypiTestPackage("my-package", "2.0.0"))]);
        expect(await transactionFixture.pypiRepository.files(transactionFixture.reader(), new PypiProject("my.package"))).toHaveLength(3);
        expect((await transactionFixture.pypiRepository.projects(transactionFixture.reader())).map((project) => project.normalizedName)).toEqual(["my-package"]);
    });

    it("withdraws a published release without touching its files, and replaces the reason when withdrawn again", async () => {
        const sample: PypiTestPackage = new PypiTestPackage();
        await transactionFixture.publishPython([transactionFixture.pythonFile(sample)]);
        const project: PypiProject = new PypiProject("packrat-sample");
        const version: PypiVersion = new PypiVersion("1.0.0");
        expect(await transactionFixture.pypiRepository.withdrawal(transactionFixture.reader(), project, version)).toBeNull();
        await transactionFixture.entityManager.transactional(
            (entityManager: EntityManager) => transactionFixture.pypiRepository.withdraw(entityManager, project, version, "broken build", "user:admin"),
        );
        await transactionFixture.entityManager.transactional(
            (entityManager: EntityManager) => transactionFixture.pypiRepository.withdraw(entityManager, project, version, "  broken wheel  ", "user:other"),
        );
        const withdrawal: PypiWithdrawalEntity | null = await transactionFixture.pypiRepository.withdrawal(transactionFixture.reader(), project, version);
        expect(withdrawal?.reason).toBe("broken wheel");
        expect(withdrawal?.withdrawnBy).toBe("user:other");
        expect(await transactionFixture.pypiRepository.files(transactionFixture.reader(), project)).toHaveLength(1);
        await expect(transactionFixture.entityManager.transactional(
            (entityManager: EntityManager) => transactionFixture.pypiRepository.withdraw(entityManager, project, new PypiVersion("9.0"), "missing", "user:admin"),
        )).rejects.toThrow("package_not_found");
        await expect(transactionFixture.entityManager.transactional(
            (entityManager: EntityManager) => transactionFixture.pypiRepository.withdraw(entityManager, project, version, " ", "user:admin"),
        )).rejects.toThrow("withdrawal_reason_required");
    });
});
