export const CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, SOAPAction, If-Modified-Since",
    // Chrome Local Network Access / Private Network Access preflights.
    "Access-Control-Allow-Private-Network": "true",
};

export function json(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
    });
}

export function preflight() {
    return new Response(null, { status: 204, headers: { ...CORS, "Access-Control-Max-Age": "86400" } });
}

/**
 * A powered-off printer does not answer. The closest a hosted endpoint can
 * get is an answer without CORS headers: the browser then rejects the fetch
 * exactly like an unreachable host, and the POS shows "printer not reachable".
 */
export function unreachable() {
    return new Response("Printer is powered off", { status: 503, headers: { "Cache-Control": "no-store" } });
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
