import { store, isValidName } from "../lib/store.js";
import { evaluateRequest, eposResponse, hasPulse } from "../lib/epos.js";
import { CORS, preflight, sleep, unreachable } from "../lib/http.js";

/** Epson ePOS-Print endpoint: /<printer>/cgi-bin/epos/service.cgi */

const MAX_BODY = 3 * 1024 * 1024;

export function OPTIONS() {
    return preflight();
}

export function GET() {
    return new Response("ePOS-Print service: POST an <epos-print> SOAP document.", {
        headers: { ...CORS, "Content-Type": "text/plain" },
    });
}

export async function POST(request) {
    const url = new URL(request.url);
    const name = url.searchParams.get("printer");
    if (!isValidName(name)) {
        return new Response("Unknown printer", { status: 404, headers: CORS });
    }
    const body = await request.text();
    if (body.length > MAX_BODY) {
        return xml({ success: false, code: "RequestEntityTooLarge", status: 0 });
    }
    const state = await store.getState(name);
    const result = evaluateRequest(state, body, url.searchParams.get("devid"));
    if (state.delayMs) {
        await sleep(state.delayMs);
    }
    if (!result.statusOnly) {
        await store.addJob(name, {
            kind: "epos",
            xml: body,
            ok: result.success,
            code: result.unreachable ? "OFFLINE" : result.code,
            status: result.status,
            drawer: hasPulse(body),
            origin: request.headers.get("origin") || "",
        });
    }
    if (result.unreachable) {
        return unreachable();
    }
    return xml(result);
}

function xml(result) {
    return new Response(eposResponse(result), {
        headers: { ...CORS, "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" },
    });
}
