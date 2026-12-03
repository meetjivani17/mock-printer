import { store, isValidName } from "../store.js";
import { errorCode } from "../epos.js";
import { CORS, json, preflight, sleep, unreachable } from "../http.js";

/**
 * Fake IoT box, reached at https://<domain>/iot_drivers/action?printer=<printer>
 * (or the legacy /hw_drivers/action). The printer name is the `printer` query
 * parameter, or else the first label of the host (wildcard domain).
 */

const MAX_RECEIPT = 4 * 1024 * 1024;

function printerName(request) {
    const url = new URL(request.url);
    const fromQuery = url.searchParams.get("printer");
    const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
    const name = fromQuery || host.split(".")[0];
    return isValidName(name) ? name : null;
}

export function OPTIONS() {
    return preflight();
}

export function GET(request) {
    if (new URL(request.url).searchParams.get("route") === "hello") {
        return new Response("ping", { headers: { ...CORS, "Content-Type": "text/plain" } });
    }
    return new Response("Not found", { status: 404, headers: CORS });
}

export async function POST(request) {
    const name = printerName(request);
    if (!name) {
        return json({ error: "Unknown printer: use <domain>?printer=<printer> as IoT box address" }, 404, CORS);
    }
    let payload;
    try {
        payload = await request.json();
    } catch {
        return json({ error: "Invalid JSON" }, 400, CORS);
    }
    const params = payload?.params || {};
    const data = params.data || {};
    const action = data.action || "print_receipt";
    const receipt = typeof data.receipt === "string" ? data.receipt : "";
    if (action === "print_receipt" && !receipt) {
        return new Response("Missing receipt data", { status: 400, headers: CORS });
    }
    if (receipt.length > MAX_RECEIPT) {
        return new Response("Receipt too large", { status: 413, headers: CORS });
    }

    const state = await store.getState(name);
    const code = state.power ? errorCode(state) : "OFFLINE";
    if (state.delayMs) {
        await sleep(state.delayMs);
    }
    await store.addJob(name, {
        kind: "iot",
        image: action === "print_receipt" ? receipt.replace(/^data:image\/\w+;base64,/, "") : "",
        ok: !code,
        code,
        status: 0,
        drawer: action === "cashbox",
        action,
        origin: request.headers.get("origin") || "",
    });
    if (!state.power) {
        return unreachable();
    }
    const result = code
        ? { status: "error", result: false, message: code }
        : { status: "success", result: true };
    return json(
        {
            jsonrpc: "2.0",
            id: payload?.id ?? null,
            result: {
                ...result,
                session_id: params.session_id,
                device_identifier: params.device_identifier,
                time: Date.now() / 1000,
            },
        },
        200,
        CORS
    );
}
