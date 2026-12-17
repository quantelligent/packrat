// this writes the small settings file that Maven reads locally. The deployment URL carries the transaction ID.
// a fixed template needs no XML parser and never edits the user's other Maven settings.
import * as fs from "node:fs";
import * as path from "node:path";
import * as z from "zod";
import {CliError} from "@/infrastructure/cli-error";

// =====================================================================================================================
export class MavenSettings {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // settings file path chosen with --out.
    readonly filePath: string;
    readonly serverIds: string[];

    // -----------------------------------------------------------------------------------------------------------------
    constructor(filePath: string, downloadRepositoryIds: string[] = []) {
        this.filePath = filePath;
        // IDs match the repository IDs in pom.xml; a small allowed alphabet also keeps the XML safe.
        const ids: string[] = z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "Use letters, numbers, dots, underscores, or hyphens for repository IDs.")).parse(downloadRepositoryIds);
        this.serverIds = [...new Set(["packrat", ...ids])];
    }

    // -----------------------------------------------------------------------------------------------------------------
    // reference the shell's API key instead of saving a secret in the XML file.
    write(shouldOverwrite: boolean = false): void {
        if (fs.existsSync(this.filePath) && !shouldOverwrite) {
            throw new CliError("Settings file already exists. Use --overwrite or choose another --out path.");
        }
        const servers: string = this.serverIds.map((id) => `    <server>
      <id>${id}</id>
      <username>token</username>
      <password>\${env.PACKRAT_API_KEY}</password>
    </server>`).join("\n");
        const text: string = `<settings>
  <servers>
${servers}
  </servers>
</settings>
`;
        fs.mkdirSync(path.dirname(path.resolve(this.filePath)), {recursive: true});
        // exclusive creation also protects a file created after the existence check above.
        fs.writeFileSync(
            this.filePath,
            text,
            {
                encoding: "utf8",
                mode: 0o600,
                flag: shouldOverwrite ? "w" : "wx",
            },
        );
        fs.chmodSync(this.filePath, 0o600);
    }
}
