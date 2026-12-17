// the OCI module owns one private distribution registry at the standard /v2 API; /oci/main is its upload-key scope.
import * as path from "node:path";
import * as z from "zod";
import {Mount} from "@/core/namespace/mount";
import type {PackRatModule, ModuleBootSettings} from "@/core/packrat-module";
import type {TransactionPublisher} from "@/core/transactions/transaction-publisher";
import {OciRepository} from "@/modules/oci/persistence/oci-repository";

// =====================================================================================================================
const ociModuleOptionsSchema: z.ZodType<Record<string, never>> = z.strictObject({});

// =====================================================================================================================
// validate the module body and build its registry under the server's data root.
export function createOciModule(config: unknown, context: ModuleBootSettings): OciModule {
    const parsed: z.ZodSafeParseResult<Record<string, never>> = ociModuleOptionsSchema.safeParse(config);
    if (!parsed.success) {
        throw new Error(`invalid_module_config: ${context.source}`);
    }
    const result: OciModule = new OciModule(path.join(context.dataRoot, "oci"));
    return result;
}

// =====================================================================================================================
export class OciModule implements PackRatModule {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    // the logical repository used for upload-key scopes and accounting; OCI repository names live beneath it.
    static readonly mount: Mount = new Mount("oci", "main");

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
    readonly name: string = "oci";
    // blobs, manifests, tags and resumable uploads.
    readonly ociRepository: OciRepository;
    // OCI clients use their native upload sessions instead of PackRat's transaction endpoint.
    readonly publishers: TransactionPublisher[];

    // -----------------------------------------------------------------------------------------------------------------
    constructor(root: string) {
        this.ociRepository = new OciRepository(root);
        this.publishers = [];
    }

    // -----------------------------------------------------------------------------------------------------------------
    mounts(): Mount[] {
        return [OciModule.mount];
    }
}
