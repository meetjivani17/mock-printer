import { Redis } from "@upstash/redis";

/**
 * Printer state and print history.
 *
 * On Vercel, serverless instances do not share memory, so a Redis store
 * (Upstash, from the Vercel Marketplace) is required for the receipt page to
 * see the jobs posted by Odoo. Without credentials (local dev, tests) an
 * in-memory store is used.
 */

export const MAX_JOBS = 30;
const TTL_SECONDS = 7 * 24 * 3600;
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

const keys = (name) => ({
    state: `pos-printer:${name}:state`,
    seq: `pos-printer:${name}:seq`,
    jobs: `pos-printer:${name}:jobs`,
});

class RedisStore {
    kind = "redis";

    constructor(redis) {
        this.redis = redis;
    }

    async snapshot(name) {
        const k = keys(name);
        const [state, seq] = await this.redis.mget(k.state, k.seq);
        return { state: { ...DEFAULT_STATE, ...(state || {}) }, seq: Number(seq) || 0 };
    }

    async getState(name) {
        return (await this.snapshot(name)).state;
    }

    async setState(name, patch) {
        const k = keys(name);
        const state = { ...(await this.getState(name)), ...patch };
        await this.redis.set(k.state, state, { ex: TTL_SECONDS });
        // Bump the sequence so open receipt pages pick up the change.
        await this.redis.incr(k.seq);
        await this.redis.expire(k.seq, TTL_SECONDS);
        return state;
    }

    async addJob(name, job) {
        const k = keys(name);
        const id = await this.redis.incr(k.seq);
        const record = { ...job, id, at: new Date().toISOString() };
        await this.redis
            .pipeline()
            .lpush(k.jobs, record)
            .ltrim(k.jobs, 0, MAX_JOBS - 1)
            .expire(k.jobs, TTL_SECONDS)
            .expire(k.seq, TTL_SECONDS)
            .exec();
        return record;
    }

    async listJobs(name, afterId = 0) {
        const jobs = await this.redis.lrange(keys(name).jobs, 0, MAX_JOBS - 1);
        return jobs.filter((job) => job.id > afterId);
    }

    async clearJobs(name) {
        const k = keys(name);
        await this.redis.del(k.jobs);
        await this.redis.incr(k.seq);
    }
}

class MemoryStore {
    kind = "memory";
    printers = new Map();

    get(name) {
        if (!this.printers.has(name)) {
            this.printers.set(name, { state: { ...DEFAULT_STATE }, seq: 0, jobs: [] });
        }
        return this.printers.get(name);
    }

    async snapshot(name) {
        const p = this.get(name);
        return { state: { ...p.state }, seq: p.seq };
    }

    async getState(name) {
        return { ...this.get(name).state };
    }

    async setState(name, patch) {
        const p = this.get(name);
        Object.assign(p.state, patch);
        p.seq++;
        return { ...p.state };
    }

    async addJob(name, job) {
        const p = this.get(name);
        const record = { ...job, id: ++p.seq, at: new Date().toISOString() };
        p.jobs.unshift(record);
        p.jobs.length = Math.min(p.jobs.length, MAX_JOBS);
        return record;
    }

    async listJobs(name, afterId = 0) {
        return this.get(name).jobs.filter((job) => job.id > afterId);
    }

    async clearJobs(name) {
        const p = this.get(name);
        p.jobs = [];
        p.seq++;
    }
}

function createStore() {
    const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
    if (url && token) {
        return new RedisStore(new Redis({ url, token }));
    }
    return new MemoryStore();
}

export const store = (globalThis.__posPrinterStore ??= createStore());
