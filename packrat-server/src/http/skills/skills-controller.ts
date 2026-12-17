// this serves the agent skills shipped with this PackRat server over /api/skills and /api/skills.tar.gz for CLI and
// curl workflows authenticated with an API key.

import * as express from "express";
import type {SkillsArchive, SkillSummary} from "@/http/skills/skills-archive";

// =====================================================================================================================
// the JSON payload returned by GET /api/skills.
type SkillListJsonType = {
    skills: SkillSummary[];
};

// =====================================================================================================================
// serves /api/skills and /api/skills.tar.gz from a pre-built SkillsArchive.
export class SkillsController {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // filename suggested when downloading the skills archive.
    static readonly ARCHIVE_FILE_NAME: string = "packrat-skills.tar.gz";

    // -----------------------------------------------------------------------------------------------------------------
    // sends the gzipped tar archive of the server's skills on an HTTP response.
    static sendArchive(response: express.Response, skillsArchive: SkillsArchive): void {
        response
            .status(200)
            .type("application/gzip")
            .setHeader("Content-Disposition", `attachment; filename="${SkillsController.ARCHIVE_FILE_NAME}"`)
            .send(skillsArchive.archiveBytes());
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // the pre-loaded skills archive served to callers.
    private readonly skillsArchive: SkillsArchive;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(skillsArchive: SkillsArchive) {
        this.skillsArchive = skillsArchive;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // build the Express router handling GET /api/skills and GET /api/skills.tar.gz.
    createRouter(): express.Router {
        const result: express.Router = express.Router();
        result.get("/api/skills", this.list.bind(this));
        result.get("/api/skills.tar.gz", this.downloadArchive.bind(this));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // GET /api/skills: lists the shipped skills with their descriptions and files.
    private list(_request: express.Request, response: express.Response): void {
        const body: SkillListJsonType = {
            skills: this.skillsArchive.summaries(),
        };
        response.json(body);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // GET /api/skills.tar.gz: downloads the shipped skills as a .tar.gz archive.
    private downloadArchive(_request: express.Request, response: express.Response): void {
        SkillsController.sendArchive(response, this.skillsArchive);
    }
}
