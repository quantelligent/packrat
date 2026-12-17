#!/usr/bin/env node
// this executable reads the environment and the command line, and creates the application with them. All command
// behavior lives in feature classes.
import * as os from "node:os";
import * as path from "node:path";
import {CliApplication} from "@/app/cli-application";
import {CliConfiguration} from "@/configuration/cli-configuration";
import {CliOutput} from "@/infrastructure/cli-output";

// the configuration directory: PACKRAT_CONFIG_DIR selects an isolated directory; otherwise all state lives in ~/.packrat.
const configDirectory: string = process.env.PACKRAT_CONFIG_DIR || path.join(os.homedir(), ".packrat");
const apiKey: string | null = process.env.PACKRAT_API_KEY?.trim() || null;
const profile: string | null = process.env.PACKRAT_PROFILE?.trim() || null;
const cliConfiguration: CliConfiguration = new CliConfiguration(
    configDirectory,
    {
        variableName: "PACKRAT_API_KEY",
        value: apiKey,
    },
    profile,
);

void new CliApplication(cliConfiguration, new CliOutput()).run(process.argv);
