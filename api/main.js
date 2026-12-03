import * as epos from "../lib/handlers/epos.js";
import * as iot from "../lib/handlers/iot.js";
import * as iotModule from "../lib/handlers/iot-module.js";
import * as printer from "../lib/handlers/printer.js";
import { preflight } from "../lib/http.js";

/**
 * Single entry point for every endpoint (see the rewrites in vercel.json).
 *
 * There is no database: printer state and jobs live in memory. Keeping all
 * routes in one function lets the POS request and the receipt page share the
 * same warm instance (Fluid compute), and therefore the same memory.
 */

const ROUTES = { epos, iot, "iot-module": iotModule, printer };

function dispatch(method) {
    return (request) => {
        const op = new URL(request.url).searchParams.get("op");
        const handler = ROUTES[op]?.[method];
        if (handler) {
            return handler(request);
        }
        if (method === "OPTIONS") {
            return preflight();
        }
        return new Response("Not found", { status: 404 });
    };
}

export const GET = dispatch("GET");
export const POST = dispatch("POST");
export const PATCH = dispatch("PATCH");
export const DELETE = dispatch("DELETE");
export const OPTIONS = dispatch("OPTIONS");
