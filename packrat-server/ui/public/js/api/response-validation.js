// this checks server responses before pages use them and gives callers the existing readable error.

import {z} from "zod";

// =====================================================================================================================
export class ResponseValidation {

    // validate and return checked data; rejected response contents are not included in the error.
    // -----------------------------------------------------------------------------------------------------------------
    /** @template Value @param {import("zod").ZodType<Value>} schema @param {unknown} value @returns {Value} */
    static parse(schema, value) {
        /** @type {import("zod").ZodSafeParseResult<Value>} */
        const parsed = schema.safeParse(value);
        if (!parsed.success) throw new Error("Invalid JSON response");
        return parsed.data;
    }
}
