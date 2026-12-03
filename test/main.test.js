import { test } from "node:test";
import assert from "node:assert/strict";
import * as main from "../api/main.js";
import { store } from "../lib/store.js";

const BASE = "https://pos.test";
const JOB = '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print"><text>Hi&#10;</text></epos-print></s:Body></s:Envelope>';

const call = (method, query, body) =>
    main[method](new Request(`${BASE}/api/main?${query}`, { method, body }));

test("an ePOS job reaches the receipt page through memory", async () => {
    const first = await (await call("GET", "op=printer&name=t1")).json();
    assert.equal(first.jobs.length, 0);
    const res = await call("POST", "op=epos&printer=t1&devid=local_printer", JOB);
    assert.match(await res.text(), /success="true"/);
    const next = await (await call("GET", `op=printer&name=t1&after=${first.seq}&instance=${first.instance}`)).json();
    assert.equal(next.jobs.length, 1);
    assert.equal(next.jobs[0].xml, JOB);
});

test("long-poll wakes up when a job arrives", async () => {
    const { seq, instance } = await (await call("GET", "op=printer&name=t2")).json();
    const started = Date.now();
    const pending = call("GET", `op=printer&name=t2&after=${seq}&instance=${instance}&wait=1`);
    setTimeout(() => call("POST", "op=epos&printer=t2", JOB), 50);
    const data = await (await pending).json();
    assert.equal(data.jobs.length, 1);
    assert.ok(Date.now() - started < 2000);
});

test("a stale instance id gets the full state back immediately", async () => {
    await call("POST", "op=epos&printer=t3", JOB);
    const data = await (await call("GET", "op=printer&name=t3&after=99&instance=other&wait=1")).json();
    assert.equal(data.instance, store.instance);
    assert.equal(data.jobs.length, 1);
});

test("status set on the page changes the printer answer", async () => {
    await call("PATCH", "op=printer&name=t4", JSON.stringify({ coverOpen: true }));
    const res = await call("POST", "op=epos&printer=t4", JOB);
    assert.match(await res.text(), /success="false" code="EPTR_COVER_OPEN"/);
    await call("PATCH", "op=printer&name=t4", JSON.stringify({ power: false }));
    assert.equal((await call("POST", "op=epos&printer=t4", JOB)).status, 503);
});

test("unknown op is a 404", async () => {
    assert.equal((await call("GET", "op=nope")).status, 404);
});
