// this owns local configuration and saved credentials. Named profiles keep each server address together with its key.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as yaml from "js-yaml";
import * as z from "zod";
import {CliError} from "@/infrastructure/cli-error";

// =====================================================================================================================
// the API key that the environment supplies, and the name of the variable that supplies it, for messages.
export type ApiKeyFromEnvironment = {
    // name of the environment variable, such as PACKRAT_API_KEY.
    variableName: string;
    // the key, trimmed, or null when the variable is unset or empty.
    value: string | null;
};

// =====================================================================================================================
// one named server and the credential saved for it.
type ServerProfile = {
    serverUrl: string;
    apiKey?: string;
};

// =====================================================================================================================
// the complete on-disk configuration; every saved value is sensitive because profiles contain keys.
type ConfigurationFile = {
    defaultProfile?: string;
    profiles: Record<string, ServerProfile>;
};

// =====================================================================================================================
// the profile selected for this invocation, after environment and command-line selection.
type ProfileSelection = {
    name: string;
    serverUrl: string;
    apiKey: string | null;
};

// =====================================================================================================================
// a server listing that describes credentials without revealing them.
export type ServerProfileReport = {
    name: string;
    serverUrl: string;
    isDefault: boolean;
    hasApiKey: boolean;
};

// =====================================================================================================================
// the selected profile report; the credential source identifies a location without exposing its value.
export type ConfigurationReport = {
    profile: string;
    serverUrl: string;
    configFile: string;
    credentialSource: string;
};

// =====================================================================================================================
// the secret-free report of every configured server profile.
export type ConfigurationListReport = {
    defaultProfile: string | null;
    configFile: string;
    profiles: ServerProfileReport[];
};

// =====================================================================================================================
// profile names are aliases, not filenames, but stay short and easy to pass on a command line.
const ProfileNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, "Use letters, numbers, dots, underscores, or hyphens.");

// =====================================================================================================================
// runtime validation for one server profile read from YAML.
const ServerProfileSchema: z.ZodType<ServerProfile> = z.object({
    serverUrl: z.string(),
    apiKey: z.string().optional(),
});

// =====================================================================================================================
// runtime validation for the complete YAML document.
const ConfigurationFileSchema: z.ZodType<ConfigurationFile> = z.object({
    defaultProfile: ProfileNameSchema.optional(),
    profiles: z.record(ProfileNameSchema, ServerProfileSchema).default({}),
});

// =====================================================================================================================
export class CliConfiguration {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // profile used when neither a command nor the environment selects one.
    private static readonly fallbackProfileName: string = "default";
    // loopback address used by a profile that has not been configured yet.
    private static readonly fallbackServerUrl: string = "http://localhost:3000";

    // -----------------------------------------------------------------------------------------------------------------
    // credentials must travel in headers, not inside the configured URL or log messages.
    static serverUrl(value: string): string {
        let url: URL;
        try {
            url = new URL(value.trim());
        }
        catch {
            throw new CliError("Use a valid http:// or https:// server address.");
        }
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
            throw new CliError("The server address must use HTTP or HTTPS and contain no credentials, query, or fragment.");
        }
        return url.href.replace(/\/+$/, "");
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    // an alternate directory allows isolated CI jobs and tests without changing the user's home directory.
    private readonly directory: string;
    // the key the environment supplies, which wins over a saved key.
    private readonly apiKeyFromEnvironment: ApiKeyFromEnvironment;
    // the default profile override supplied by PACKRAT_PROFILE.
    private readonly profileFromEnvironment: string | null;
    // the single sensitive YAML document containing every profile.
    readonly configPath: string;
    // explicit profile for this invocation, or nullish when the configured default applies.
    private selectedProfileName: string | undefined;
    // direct URL override, which also restricts use of saved credentials.
    private selectedServerOverride: string | undefined;

    // -----------------------------------------------------------------------------------------------------------------
    constructor(directory: string, apiKeyFromEnvironment: ApiKeyFromEnvironment, profileFromEnvironment: string | null = null) {
        this.directory = directory;
        this.apiKeyFromEnvironment = apiKeyFromEnvironment;
        this.profileFromEnvironment = profileFromEnvironment;
        this.configPath = path.join(directory, "config.yaml");
    }

    // -----------------------------------------------------------------------------------------------------------------
    // select one profile for every configuration and client lookup made by this command.
    select(profile?: string, server?: string): void {
        const requestedProfile: string | undefined = profile ?? this.profileFromEnvironment ?? undefined;
        this.selectedProfileName = requestedProfile === undefined ? undefined : ProfileNameSchema.parse(requestedProfile);
        this.selectedServerOverride = server;
    }

    // -----------------------------------------------------------------------------------------------------------------
    server(): string {
        let result: string;
        if (this.selectedServerOverride !== undefined) {
            result = CliConfiguration.serverUrl(this.selectedServerOverride);
        }
        else {
            result = this.selection(this.read()).serverUrl;
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    setServer(value: string): void {
        const configuration: ConfigurationFile = this.read();
        const selection: ProfileSelection = this.selection(configuration);
        const serverUrl: string = CliConfiguration.serverUrl(value);
        configuration.defaultProfile ??= selection.name;
        configuration.profiles[selection.name] = {
            serverUrl,
            apiKey: selection.apiKey ?? undefined,
        };
        this.write(configuration);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // make an existing profile the default for commands that do not select one explicitly.
    use(profileName: string): void {
        const configuration: ConfigurationFile = this.read();
        const validProfileName: string = ProfileNameSchema.parse(profileName);
        if (configuration.profiles[validProfileName] === undefined) {
            throw new CliError(`Unknown profile: ${validProfileName}. Create it with config set-server --profile ${validProfileName}.`);
        }
        configuration.defaultProfile = validProfileName;
        this.write(configuration);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // environment keys win, and a direct server override never receives another server's saved key.
    key(isRequired: boolean = true): string | undefined {
        let result: string | undefined = this.apiKeyFromEnvironment.value ?? undefined;
        let selection: ProfileSelection | undefined;
        if (result === undefined) {
            selection = this.selection(this.read());
            result = selection.apiKey ?? undefined;
            if (this.selectedServerOverride !== undefined) {
                const overrideUrl: string = CliConfiguration.serverUrl(this.selectedServerOverride);
                if (overrideUrl !== selection.serverUrl) {
                    result = undefined;
                }
            }
        }
        if (isRequired && !result) {
            const profileName: string = selection?.name ?? this.selectedProfileName ?? this.profileFromEnvironment ?? CliConfiguration.fallbackProfileName;
            throw new CliError(`Provide ${this.apiKeyFromEnvironment.variableName} or run packrat authenticate --profile ${profileName} to save a key.`, 3);
        }
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // save a key beside its server address and update permissions even when replacing older configuration.
    saveKey(value: string): void {
        const apiKey: string = z.string().trim().min(1).refine((text) => !/[\r\n]/.test(text), "Supply one API key.").parse(value);
        const configuration: ConfigurationFile = this.read();
        const selection: ProfileSelection = this.selection(configuration);
        const serverUrl: string = CliConfiguration.serverUrl(this.selectedServerOverride ?? selection.serverUrl);
        configuration.defaultProfile ??= selection.name;
        configuration.profiles[selection.name] = {
            serverUrl,
            apiKey,
        };
        this.write(configuration);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // remove only the selected profile's local key, preserving its server address and every other profile.
    logout(): void {
        if (fs.existsSync(this.configPath)) {
            const configuration: ConfigurationFile = this.read();
            const selection: ProfileSelection = this.selection(configuration);
            const profile: ServerProfile | undefined = configuration.profiles[selection.name];
            if (profile !== undefined) {
                delete profile.apiKey;
                this.write(configuration);
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // report only the selected profile and credential source, never the credential itself.
    report(): ConfigurationReport {
        const selection: ProfileSelection = this.selection(this.read());
        let source: string = "none";
        if (this.apiKeyFromEnvironment.value !== null) {
            source = this.apiKeyFromEnvironment.variableName;
        }
        else if (this.key(false)) {
            source = this.configPath;
        }
        return {
            profile: selection.name,
            serverUrl: this.server(),
            configFile: this.configPath,
            credentialSource: source,
        };
    }

    // -----------------------------------------------------------------------------------------------------------------
    // list all configured servers, marking the default and which profiles have saved credentials.
    list(): ConfigurationListReport {
        const configuration: ConfigurationFile = this.read();
        const profileNames: string[] = Object.keys(configuration.profiles).sort();
        const profiles: ServerProfileReport[] = profileNames.map((name: string): ServerProfileReport => {
            const profile: ServerProfile = configuration.profiles[name];
            return {
                name,
                serverUrl: CliConfiguration.serverUrl(profile.serverUrl),
                isDefault: name === configuration.defaultProfile,
                hasApiKey: profile.apiKey !== undefined,
            };
        });
        return {
            defaultProfile: configuration.defaultProfile ?? null,
            configFile: this.configPath,
            profiles,
        };
    }

    // -----------------------------------------------------------------------------------------------------------------
    // reject malformed configuration rather than silently connecting to another server.
    private read(): ConfigurationFile {
        const value: unknown = fs.existsSync(this.configPath) ? yaml.load(fs.readFileSync(this.configPath, "utf8")) : {};
        return ConfigurationFileSchema.parse(value);
    }

    // -----------------------------------------------------------------------------------------------------------------
    private selection(configuration: ConfigurationFile): ProfileSelection {
        const name: string = ProfileNameSchema.parse(this.selectedProfileName ?? configuration.defaultProfile ?? CliConfiguration.fallbackProfileName);
        const profile: ServerProfile | undefined = configuration.profiles[name];
        return {
            name,
            serverUrl: CliConfiguration.serverUrl(profile?.serverUrl ?? CliConfiguration.fallbackServerUrl),
            apiKey: profile?.apiKey ?? null,
        };
    }

    // -----------------------------------------------------------------------------------------------------------------
    // replace the whole file atomically so an interrupted update cannot destroy unrelated profiles.
    private write(configuration: ConfigurationFile): void {
        fs.mkdirSync(this.directory, {
            recursive: true,
            mode: 0o700,
        });
        fs.chmodSync(this.directory, 0o700);
        const temporaryPath: string = path.join(this.directory, `.config.yaml.${process.pid}.${crypto.randomUUID()}.tmp`);
        try {
            fs.writeFileSync(temporaryPath, yaml.dump(configuration), {
                encoding: "utf8",
                mode: 0o600,
            });
            fs.renameSync(temporaryPath, this.configPath);
            fs.chmodSync(this.configPath, 0o600);
        }
        finally {
            fs.rmSync(temporaryPath, {force: true});
        }
    }
}
