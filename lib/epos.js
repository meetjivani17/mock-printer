/**
 * ePOS-Print XML printer behaviour (Epson ePOS-Print XML User's Manual,
 * chapter 4, <response>).
 */

export const ASB = Object.freeze({
    NO_RESPONSE: 0x00000001,
    PRINT_SUCCESS: 0x00000002,
    DRAWER_KICK: 0x00000004,
    OFF_LINE: 0x00000008,
    COVER_OPEN: 0x00000020,
    PAPER_FEED: 0x00000040,
    PANEL_SWITCH: 0x00000200,
    MECHANICAL_ERR: 0x00000400,
    AUTOCUTTER_ERR: 0x00000800,
    UNRECOVER_ERR: 0x00002000,
    AUTORECOVER_ERR: 0x00004000,
    RECEIPT_NEAR_END: 0x00020000,
    RECEIPT_END: 0x00080000,
    BUZZER: 0x01000000,
    SPOOLER_IS_STOPPED: 0x80000000,
});

/** Printer errors, by priority: the first active one is reported as `code`. */
const ERRORS = [
    ["coverOpen", "EPTR_COVER_OPEN", ASB.COVER_OPEN],
    ["paperEnd", "EPTR_REC_EMPTY", ASB.RECEIPT_END],
    ["mechanicalErr", "EPTR_MECHANICAL", ASB.MECHANICAL_ERR],
    ["cutterErr", "EPTR_CUTTER", ASB.AUTOCUTTER_ERR],
    ["unrecoverableErr", "EPTR_UNRECOVERABLE", ASB.UNRECOVER_ERR],
    ["autoRecoverErr", "EPTR_AUTOMATICAL", ASB.AUTORECOVER_ERR],
];

const EPOS_PRINT_RE = /<(?:[\w-]+:)?epos-print[\s/>]/;
const EPOS_EMPTY_RE = /<(?:[\w-]+:)?epos-print\b[^>]*?(?:\/>|>\s*<\/(?:[\w-]+:)?epos-print>)/;

/** Status bits that describe the printer, independently of a print job. */
export function statusBits(state) {
    let status = 0;
    for (const [flag, , bit] of ERRORS) {
        if (state[flag]) {
            status |= bit;
        }
    }
    if (status) {
        status |= ASB.OFF_LINE;
    }
    if (state.paperNearEnd) {
        status |= ASB.RECEIPT_NEAR_END;
    }
    if (state.drawerOpen) {
        status |= ASB.DRAWER_KICK;
    }
    return status >>> 0;
}

/** First active printer error code, or "". */
export function errorCode(state) {
    const error = ERRORS.find(([flag]) => state[flag]);
    return error ? error[1] : state.forcedCode || "";
}

/**
 * Decide how the printer answers a request.
 * @returns {{ unreachable?: boolean, success: boolean, code: string,
 *   status: number, statusOnly: boolean }}
 */
export function evaluateRequest(state, body, devid) {
    const statusOnly = EPOS_EMPTY_RE.test(body || "");
    if (!state.power) {
        return { unreachable: true, success: false, code: "", status: 0, statusOnly };
    }
    if (devid && devid !== state.devid) {
        return { success: false, code: "DeviceNotFound", status: 0, statusOnly };
    }
    if (!EPOS_PRINT_RE.test(body || "")) {
        return { success: false, code: "SchemaError", status: 0, statusOnly: false };
    }
    let status = statusBits(state);
    const code = errorCode(state);
    if (!code && !statusOnly) {
        status |= ASB.PRINT_SUCCESS;
    }
    return { success: !code, code, status: status >>> 0, statusOnly };
}

export function hasPulse(body) {
    return /<(?:[\w-]+:)?pulse[\s/>]/.test(body || "");
}

export function eposResponse({ success, code, status }) {
    return (
        '<?xml version="1.0" encoding="utf-8"?>' +
        '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>' +
        `<response xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print" success="${success}" code="${code}" status="${status >>> 0}" battery="0"/>` +
        "</s:Body></s:Envelope>"
    );
}
