/**
 * Printer state and recent jobs, kept in memory only (no database).
 *
 * Every endpoint runs in the same Vercel function (api/main.js) so that, with
 * Fluid compute, they share one warm instance and therefore this memory. When
 * Vercel recycles the instance, everything here is lost: `instance` changes,
 * and the receipt page re-sends its printer status.
 */

export const MAX_JOBS = 30;
const NAME_RE = /^[A-Za-z0-9_-]{1,40}$/;

export const DEFAULT_STATE = Object.freeze({
    power: true,
    coverOpen: false,
    paperEnd: false,
    paperNearEnd: false,
    drawerOpen: false,
    mechanicalErr: false,
    cutterErr: false,
    unrecoverableErr: false,
    autoRecoverErr: false,
    forcedCode: "",
    delayMs: 0,
    devid: "local_printer",
    paperWidth: 80,
});

const STATE_TYPES = Object.fromEntries(
    Object.entries(DEFAULT_STATE).map(([key, value]) => [key, typeof value])
);
const FORCED_CODES = new Set([
    "",
    "EPTR_BATTERY_LOW",
    "EX_TIMEOUT",
    "EX_BADPORT",
    "EX_SPOOLER",
    "EX_DEVICE_BUSY",
    "EX_ENPC_TIMEOUT",
    "PrintSystemError",
    "TooManyRequests",
    "RequestEntityTooLarge",
]);

export function isValidName(name) {
    return typeof name === "string" && NAME_RE.test(name);
}

/** Keep only known keys with the right type and range. */
export function sanitizeStatePatch(patch) {
    const clean = {};
    for (const [key, value] of Object.entries(patch || {})) {
        if (!(key in STATE_TYPES) || typeof value !== STATE_TYPES[key]) {
            continue;
        }
        if (key === "forcedCode" && !FORCED_CODES.has(value)) {
            continue;
        }
        if (key === "delayMs") {
            clean.delayMs = Math.max(0, Math.min(8000, Math.round(value)));
        } else if (key === "paperWidth") {
            clean.paperWidth = value === 58 ? 58 : 80;
        } else if (key === "devid") {
            clean.devid = value.trim().slice(0, 40) || DEFAULT_STATE.devid;
        } else {
            clean[key] = value;
        }
    }
    return clean;
}

class MemoryStore {
    instance = Math.random().toString(36).slice(2, 10);
    printers = new Map();

    get(name) {
        if (!this.printers.has(name)) {
            this.printers.set(name, { state: { ...DEFAULT_STATE }, seq: 0, jobs: [], waiters: new Set() });
        }
        return this.printers.get(name);
    }

    notify(p) {
        for (const wake of p.waiters) {
            wake();
        }
        p.waiters.clear();
    }

    snapshot(name) {
        const p = this.get(name);
        return { state: { ...p.state }, seq: p.seq };
    }

    getState(name) {
        return { ...this.get(name).state };
    }

    setState(name, patch) {
        const p = this.get(name);
        Object.assign(p.state, patch);
        p.seq++;
        this.notify(p);
        return { ...p.state };
    }

    addJob(name, job) {
        const p = this.get(name);
        const record = { ...job, id: ++p.seq, at: new Date().toISOString() };
        p.jobs.unshift(record);
        p.jobs.length = Math.min(p.jobs.length, MAX_JOBS);
        this.notify(p);
        return record;
    }

    listJobs(name, afterId = 0) {
        return this.get(name).jobs.filter((job) => job.id > afterId);
    }

    clearJobs(name) {
        const p = this.get(name);
        p.jobs = [];
        p.seq++;
        this.notify(p);
    }

    /** Resolve when the printer changes after `afterSeq`, or after `timeoutMs`. */
    waitForChange(name, afterSeq, timeoutMs, signal) {
        const p = this.get(name);
        if (p.seq !== afterSeq) {
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            const done = () => {
                clearTimeout(timer);
                p.waiters.delete(done);
                signal?.removeEventListener("abort", done);
                resolve();
            };
            const timer = setTimeout(done, timeoutMs);
            p.waiters.add(done);
            signal?.addEventListener("abort", done);
        });
    }
}

export const store = (globalThis.__posPrinterStore ??= new MemoryStore());
