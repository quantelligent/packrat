// this prepares Python package lists for people. Storage owns saved records; this object groups and sorts them.
// keeping the display work here lets the browser and the package index share the same view of published releases.

import type {PypiRepository} from "@/modules/pypi/persistence/pypi-repository";
import type {PypiProject} from "@/modules/pypi/model/pypi-project";
import type {PypiRelease} from "@/modules/pypi/model/pypi-release";
import type {EntityManager} from "@mikro-orm/sql";

// =====================================================================================================================
export class PypiCatalog {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // storage supplied by the feature module, so this class has no global directory settings.
    private readonly pypiRepository: PypiRepository;

    // -----------------------------------------------------------------------------------------------------------------
    // storage is supplied by the feature module, so this class has no global directory settings.
    constructor(pypiRepository: PypiRepository) {
        this.pypiRepository = pypiRepository;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // return newest versions first, using Python version comparison instead of alphabetical order.
    async releases(entityManager: EntityManager, project: PypiProject): Promise<PypiRelease[]> {
        const releasesByProject: Map<string, PypiRelease[]> = await this.releasesByProject(entityManager, [project]);
        const result: PypiRelease[] = releasesByProject.get(project.normalizedName)!;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // the releases of several projects, by normalized project name, each newest first; read together, so the number
    // of queries does not grow with the projects.
    async releasesByProject(entityManager: EntityManager, projects: PypiProject[]): Promise<Map<string, PypiRelease[]>> {
        const result: Map<string, PypiRelease[]> = await this.pypiRepository.releasesByProject(entityManager, projects);
        for (const releases of result.values()) {
            releases.sort((left, right) => right.version.compare(left.version));
        }
        return result;
    }
}
