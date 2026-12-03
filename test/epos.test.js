import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_STATE, sanitizeStatePatch } from "../lib/store.js";
import { ASB, evaluateRequest, eposResponse } from "../lib/epos.js";

const JOB = '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print"><text>Hi&#10;</text><cut/></epos-print></s:Body></s:Envelope>';
const EMPTY = '<s:Envelope><s:Body><epos-print xmlns="x"></epos-print></s:Body></s:Envelope>';
const state = (patch = {}) => ({ ...DEFAULT_STATE, ...patch });

test("ready printer prints", () => {
    const r = evaluateRequest(state(), JOB, "local_printer");
    assert.deepEqual([r.success, r.code, r.status], [true, "", ASB.PRINT_SUCCESS]);
});

test("cover open and paper out report Epson codes and status bits", () => {
    const cover = evaluateRequest(state({ coverOpen: true }), JOB, "local_printer");
    assert.equal(cover.code, "EPTR_COVER_OPEN");
    assert.equal(cover.status, ASB.COVER_OPEN | ASB.OFF_LINE);
    const paper = evaluateRequest(state({ paperEnd: true }), JOB, "local_printer");
    assert.equal(paper.code, "EPTR_REC_EMPTY");
    assert.ok(paper.status & 0x00080000);
});

test("paper near end still prints with warning bit", () => {
    const r = evaluateRequest(state({ paperNearEnd: true }), JOB, "local_printer");
    assert.equal(r.success, true);
    assert.equal(r.status, ASB.PRINT_SUCCESS | 0x00020000);
});

test("offline, wrong devid, schema error, forced code, status query", () => {
    assert.equal(evaluateRequest(state({ power: false }), JOB).unreachable, true);
    assert.equal(evaluateRequest(state(), JOB, "other").code, "DeviceNotFound");
    assert.equal(evaluateRequest(state(), "<foo/>").code, "SchemaError");
    assert.equal(evaluateRequest(state({ forcedCode: "EX_TIMEOUT" }), JOB).code, "EX_TIMEOUT");
    assert.equal(evaluateRequest(state(), EMPTY).statusOnly, true);
});

test("response XML matches what Odoo parses", () => {
    const xml = eposResponse({ success: false, code: "EPTR_COVER_OPEN", status: 0x80000028 });
    assert.match(xml, /<response [^>]*success="false" code="EPTR_COVER_OPEN" status="2147483688"/);
});

test("state patch is sanitized", () => {
    assert.deepEqual(sanitizeStatePatch({ coverOpen: true, evil: 1, delayMs: 99999, forcedCode: "x", paperWidth: 12 }), {
        coverOpen: true,
        delayMs: 8000,
        paperWidth: 80,
    });
});
