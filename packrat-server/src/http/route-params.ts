// this reads the parameters of a route's path. Express 5 types every one as a string or a list of strings, since a
// wildcard (/*path) matches as the list of the segments it covers; these say which one a handler means.

import type {Request} from "express";

// =====================================================================================================================
// the value of a named parameter (/:name), which is one segment of the path and so always one string; a list means the
// route names a wildcard instead, which is a mistake in the route.
export function routeParam(req: Request, name: string): string {
    const value: string | string[] | undefined = req.params[name];
    if (Array.isArray(value)) {
        throw new Error(`route_param_is_a_wildcard: ${name}`);
    }
    const result: string = value ?? "";
    return result;
}

// =====================================================================================================================
// the part of the path that a wildcard (/*name) matched, as a path again: its segments joined with slashes. Nothing
// matched is the empty path.
export function wildcardPath(req: Request, name: string): string {
    let result: string;
    const value: string | string[] | undefined = req.params[name];
    if (Array.isArray(value)) {
        result = value.join("/");
    } else {
        result = value ?? "";
    }
    return result;
}
