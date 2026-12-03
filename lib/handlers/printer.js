import { store, isValidName, sanitizeStatePatch } from "../store.js";
import { statusBits, errorCode } from "../epos.js";
import { json } from "../http.js";

/**
 * Receipt page API.
 * GET    ?name=&after=<seq>&instance=<id>&wait=1  state + jobs newer than <seq>;
 *        with wait=1, holds the request until something changes (long-poll)
 * PATCH  ?name=              update the simulated printer status
 * DELETE ?name=              clear the recent jobs
 */

const LONG_POLL_MS = 25000;

function printerName(request) {
    const name = new URL(request.url).searchParams.get("name");
    return isValidName(name) ? name : null;
}

function describe(state) {
    return { ...state, status: statusBits(state), code: state.power ? errorCode(state) : "OFFLINE" };
}

export async function GET(request) {
    const name = printerName(request);
    if (!name) {
        return json({ error: "Invalid printer name" }, 400);
    }
    const params = new URL(request.url).searchParams;
    // A sequence number from another instance means nothing here.
    const sameInstance = params.get("instance") === store.instance;
    const after = sameInstance ? Number(params.get("after")) || 0 : -1;
    if (params.get("wait") === "1" && after >= 0) {
        await store.waitForChange(name, after, LONG_POLL_MS, request.signal);
    }
    const { state, seq } = store.snapshot(name);
    const jobs = seq > after ? store.listJobs(name, Math.max(after, 0)) : [];
    return json({ instance: store.instance, seq, state: describe(state), jobs });
}

export async function PATCH(request) {
    const name = printerName(request);
    if (!name) {
        return json({ error: "Invalid printer name" }, 400);
    }
    let patch;
    try {
        patch = sanitizeStatePatch(await request.json());
    } catch {
        return json({ error: "Invalid JSON" }, 400);
    }
    const state = store.setState(name, patch);
    return json({ instance: store.instance, state: describe(state) });
}

export function DELETE(request) {
    const name = printerName(request);
    if (!name) {
        return json({ error: "Invalid printer name" }, 400);
    }
    store.clearJobs(name);
    return json({ ok: true });
}
