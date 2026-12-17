// this checks outside data with Zod and keeps the error names used by the application.
// schemas stay with their owning features; this shared code only handles common checks and error translation.

import * as z from "zod";

// =====================================================================================================================
// each error identifies the bad field without copying its rejected value.
export type ValidationIssue = {
    path: string;
    message: string;
};

// =====================================================================================================================
export class Validation {

    // =================================================================================================================
    // CLASS
    // =================================================================================================================
    static readonly dateTime = z.iso.datetime({offset: true});
    static readonly nonnegativeInteger = z.number().int().nonnegative();
    static readonly json = z.json();

    // -----------------------------------------------------------------------------------------------------------------
    // use Zod's built-in string limits so exported JSON schemas describe the same rules.
    static text(minimum: number, maximum: number = Number.POSITIVE_INFINITY): z.ZodString {
        const schema: z.ZodString = z.string().min(minimum);
        const result: z.ZodString = Number.isFinite(maximum) ? schema.max(maximum) : schema;
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // report paths and readable messages without copying rejected values or secrets into HTTP errors.
    static issues(error: z.ZodError): ValidationIssue[] {
        const result: ValidationIssue[] = error.issues.map((issue) => ({
            path: issue.path.map(String).join("."), message: issue.message,
        }));
        return result;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // report the feature's existing error code instead of exposing a library-specific exception.
    static parse<Value>(schema: z.ZodType<Value>, value: unknown, errorCode: string): Value {
        const parsed: z.ZodSafeParseResult<Value> = schema.safeParse(value);
        if (!parsed.success) {
            throw new Error(errorCode);
        }
        return parsed.data;
    }

    // =================================================================================================================
    // INSTANCE
    // =================================================================================================================
}
