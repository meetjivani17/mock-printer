import { store, isValidName, sanitizeStatePatch } from "../lib/store.js";
import { statusBits, errorCode } from "../lib/epos.js";
import { json } from "../lib/http.js";

/**
 * Receipt page API.
 * GET    ?name=&after=<seq>  state + jobs newer than <seq> (polled by the page)
 * PATCH  ?name=              update the simulated printer status
 * DELETE ?name=              clear the print history
 */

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
    const after = Number(new URL(request.url).searchParams.get("after")) || 0;
    const { state, seq } = await store.snapshot(name);
    const jobs = seq > after ? await store.listJobs(name, after) : [];
    return json({ seq, storage: store.kind, state: describe(state), jobs });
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
    const state = await store.setState(name, patch);
    return json({ state: describe(state) });
}

export async function DELETE(request) {
    const name = printerName(request);
    if (!name) {
        return json({ error: "Invalid printer name" }, 400);
    }
    await store.clearJobs(name);
    return json({ ok: true });
}
