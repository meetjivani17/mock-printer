import { renderEpos } from "./epos-render.js";

const name = decodeURIComponent(location.pathname.split("/").filter(Boolean).pop() || "");
const api = (query = "") => `/api/main?op=printer&name=${encodeURIComponent(name)}${query}`;
const $ = (id) => document.getElementById(id);

const TOGGLES = [
    { key: "coverOpen", label: "Lid open", code: "EPTR_COVER_OPEN" },
    { key: "paperEnd", label: "Paper out", code: "EPTR_REC_EMPTY" },
    { key: "paperNearEnd", label: "Paper low", code: "near end (warning)", soft: true },
    { key: "drawerOpen", label: "Drawer open", code: "drawer kick (info)", soft: true },
    { key: "mechanicalErr", label: "Mechanical error", code: "EPTR_MECHANICAL" },
    { key: "cutterErr", label: "Cutter error", code: "EPTR_CUTTER" },
    { key: "unrecoverableErr", label: "Unrecoverable", code: "EPTR_UNRECOVERABLE" },
    { key: "autoRecoverErr", label: "Auto-recovery error", code: "EPTR_AUTOMATICAL" },
];
const ERROR_KEYS = TOGGLES.filter((t) => !t.soft).map((t) => t.key);
const CLEARED = Object.fromEntries([...TOGGLES.map((t) => [t.key, false]), ["forcedCode", ""]]);
const PRESETS = {
    ready: { ...CLEARED, power: true },
    cover: { ...CLEARED, power: true, coverOpen: true },
    paper: { ...CLEARED, power: true, paperEnd: true },
    near: { ...CLEARED, power: true, paperNearEnd: true },
    off: { power: false },
};
const STATUS_LABELS = {
    EPTR_COVER_OPEN: "Lid open",
    EPTR_REC_EMPTY: "Paper out",
    EPTR_MECHANICAL: "Mechanical error",
    EPTR_CUTTER: "Cutter error",
    EPTR_UNRECOVERABLE: "Unrecoverable error",
    EPTR_AUTOMATICAL: "Auto-recovery error",
    OFFLINE: "Offline",
};

let state = null;
let seq = 0;
let instance = null; // server instance holding the in-memory state
let jobs = [];
let pollFailures = 0;
let firstLoad = true;
let pollController = null;
let pollGeneration = 0;

/* ---------- helpers ---------- */

function toast(message, isError = false) {
    const el = document.createElement("div");
    el.className = "toast" + (isError ? " err" : "");
    el.textContent = message;
    $("toasts").appendChild(el);
    setTimeout(() => el.remove(), 3200);
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        toast("Copied to clipboard");
    } catch {
        toast("Copy failed, select the text manually", true);
    }
}

function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function hex(status) {
    return "0x" + (status >>> 0).toString(16).toUpperCase().padStart(8, "0");
}

function localSetting(key, fallback) {
    try {
        const value = localStorage.getItem(key);
        return value === null ? fallback : JSON.parse(value);
    } catch {
        return fallback;
    }
}

function saveSetting(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {}
}

function rememberPrinter() {
    const printers = localSetting("printers", []);
    if (!printers.some((p) => p.name === name)) {
        printers.unshift({ name });
        saveSetting("printers", printers);
    }
}

/* ---------- printer sound (no asset needed) ---------- */

let audioCtx;
function playPrintSound() {
    if (!$("sound").checked) return;
    try {
        audioCtx ??= new AudioContext();
        const duration = 0.9;
        const buffer = audioCtx.createBuffer(1, audioCtx.sampleRate * duration, audioCtx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) {
            const t = i / audioCtx.sampleRate;
            // Stepper-motor buzz: noise gated at ~38 Hz, plus a cutter click at the end.
            const gate = Math.sin(2 * Math.PI * 38 * t) > 0 ? 1 : 0.3;
            const click = t > duration - 0.08 ? 2.5 : 1;
            data[i] = (Math.random() * 2 - 1) * 0.12 * gate * click * Math.min(1, (duration - t) * 8);
        }
        const source = audioCtx.createBufferSource();
        const filter = audioCtx.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.value = 2200;
        source.buffer = buffer;
        source.connect(filter).connect(audioCtx.destination);
        source.start();
    } catch {}
}

/* ---------- status panel ---------- */

function buildToggles() {
    const wrap = $("toggles");
    for (const t of TOGGLES) {
        const label = document.createElement("label");
        label.className = "toggle" + (t.soft ? " soft" : "");
        label.dataset.key = t.key;
        const input = document.createElement("input");
        input.type = "checkbox";
        input.addEventListener("change", () => updateState({ [t.key]: input.checked }));
        const text = document.createElement("span");
        text.textContent = t.label;
        const small = document.createElement("small");
        small.textContent = t.code;
        text.appendChild(small);
        label.append(input, text);
        wrap.appendChild(label);
    }
}

function renderState() {
    if (!state) return;
    $("power").checked = state.power;
    document.querySelector(".sidebar").classList.toggle("off", !state.power);
    for (const label of $("toggles").children) {
        const on = !!state[label.dataset.key];
        label.querySelector("input").checked = on;
        label.classList.toggle("on", on);
    }
    $("forced-code").value = state.forcedCode;
    $("delay").value = state.delayMs;
    $("delay-value").textContent = `${(state.delayMs / 1000).toFixed(1)} s`;
    if (document.activeElement !== $("devid")) {
        $("devid").value = state.devid;
    }
    for (const button of document.querySelectorAll("[data-paper]")) {
        button.setAttribute("aria-checked", String(+button.dataset.paper === state.paperWidth));
    }

    // Response preview, as the POS will receive it.
    const preview = $("response-preview");
    if (!state.power) {
        preview.textContent = "No answer: the POS reports the printer as unreachable.";
    } else {
        const code = state.code;
        const status = (state.status | (code ? 0 : 2)) >>> 0;
        preview.textContent = `success="${!code}" code="${code}" status="${status}" (${hex(status)})`;
    }

    // Header pill.
    const pill = $("status-pill");
    const hasError = !state.power || ERROR_KEYS.some((k) => state[k]) || state.forcedCode;
    const warning = state.paperNearEnd || state.delayMs > 0;
    pill.className = "badge " + (hasError ? "err" : warning ? "warn" : "ok");
    const label = !state.power
        ? "Offline"
        : STATUS_LABELS[state.code] || state.forcedCode || (state.paperNearEnd ? "Paper low" : "Ready");
    pill.replaceChildren(
        Object.assign(document.createElement("span"), { className: "dot" + (pollFailures ? "" : " live") }),
        document.createTextNode(pollFailures ? "Connection lost" : label)
    );
    if (pollFailures) pill.className = "badge warn";
}

async function updateState(patch) {
    // Optimistic update, the server answer is authoritative.
    state = { ...state, ...patch };
    renderState();
    try {
        const res = await fetch(api(), {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
        });
        if (!res.ok) throw new Error(res.statusText);
        const data = await res.json();
        const paperChanged = data.state.paperWidth !== state.paperWidth;
        state = data.state;
        renderState();
        if ("paperWidth" in patch || paperChanged) rerenderAll();
        if (data.instance !== instance) poll();
    } catch {
        toast("Could not update the printer status", true);
        poll();
    }
}

/* ---------- receipts ---------- */

function highlightXml(xml) {
    const escaped = xml.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
    // Base64 payloads make the source unreadable: shorten long text nodes.
    return escaped
        .replace(/&gt;([A-Za-z0-9+/=\s]{200,})&lt;/g, (_, data) => `&gt;[${data.length} base64 chars]&lt;`)
        .replace(/(&lt;\/?)([\w:-]+)/g, '$1<span class="t">$2</span>')
        .replace(/([\w:-]+)=("[^"]*"|'[^']*')/g, '<span class="a">$1</span>=<span class="v">$2</span>');
}

function formatXml(xml) {
    let depth = 0;
    return xml
        .replace(/>\s*</g, ">\n<")
        .split("\n")
        .map((line) => {
            if (/^<\//.test(line)) depth = Math.max(0, depth - 1);
            const out = "  ".repeat(depth) + line;
            if (/^<[^/?!][^>]*[^/]>$/.test(line) && !/<\/[^>]+>$/.test(line)) depth++;
            return out;
        })
        .join("\n");
}

function badge(text, cls = "") {
    return Object.assign(document.createElement("span"), { className: `badge ${cls}`, textContent: text });
}

function jobImageElement(job, rendered) {
    if (job.kind === "iot") {
        if (!job.image) return null;
        const img = new Image();
        img.alt = `Receipt #${job.id}`;
        img.src = "data:image/jpeg;base64," + job.image;
        img.addEventListener("error", () =>
            img.replaceWith(Object.assign(document.createElement("div"), { className: "nothing", textContent: "Invalid image data" }))
        );
        return img;
    }
    return rendered?.canvas || null;
}

function renderJob(job) {
    const node = $("job-template").content.firstElementChild.cloneNode(true);
    node.dataset.id = job.uid;
    const rendered = job.kind === "epos" ? renderEpos(job.xml || "", { paperWidth: state?.paperWidth }) : null;

    node.querySelector(".kind").textContent = job.kind === "iot" ? "IoT" : "ePOS";
    const result = node.querySelector(".result");
    if (job.ok) {
        result.className = "badge ok";
        result.textContent = "Printed";
    } else {
        result.className = "badge err";
        result.textContent = job.code === "OFFLINE" ? "Missed: printer offline" : `Rejected: ${job.code || "error"}`;
        node.classList.add("failed");
    }
    const time = node.querySelector("time");
    time.dateTime = job.at;
    time.textContent = `#${job.id} · ${new Date(job.at).toLocaleString()}`;
    if (job.origin) time.title = `From ${job.origin}`;

    const notes = node.querySelector(".job-notes");
    if (job.kind === "epos" && job.status) {
        notes.appendChild(badge(`status ${hex(job.status)}`));
    }
    for (const event of rendered?.events || []) {
        const labels = { drawer: "Cash drawer kicked", sound: "Buzzer", command: "Raw command" };
        notes.appendChild(badge(`${labels[event.type] || event.type}${event.detail ? ": " + event.detail : ""}`, event.type === "drawer" ? "warn" : ""));
    }
    if (job.kind === "iot" && job.drawer) {
        notes.appendChild(badge("Cash drawer kicked", "warn"));
    }
    if (rendered?.error) {
        notes.appendChild(badge(rendered.error, "err"));
    }
    for (const warning of rendered?.warnings || []) {
        notes.appendChild(badge(warning, "warn"));
    }

    const paper = node.querySelector(".paper");
    paper.classList.toggle("narrow", job.kind === "epos" && state?.paperWidth === 58);
    const visual = jobImageElement(job, rendered);
    if (visual) {
        paper.appendChild(visual);
    } else {
        paper.appendChild(
            Object.assign(document.createElement("div"), {
                className: "nothing",
                textContent: job.drawer ? "Cash drawer command (nothing printed)" : "Nothing printed",
            })
        );
    }

    const actions = node.querySelector(".job-actions");
    const pngButton = actions.querySelector('[data-action="png"]');
    const copyButton = actions.querySelector('[data-action="copy"]');
    const xmlButton = actions.querySelector('[data-action="xml"]');
    const sourceButton = actions.querySelector('[data-action="source"]');
    const source = node.querySelector(".source");
    if (!visual) {
        pngButton.remove();
        copyButton.remove();
    }
    if (job.kind !== "epos") {
        xmlButton.remove();
        sourceButton.remove();
    }
    const filename = `receipt-${name}-${job.id}`;
    pngButton?.addEventListener("click", async () => {
        const blob = await toPngBlob(visual);
        if (blob) download(blob, `${filename}.png`);
        else toast("Could not export the image", true);
    });
    copyButton?.addEventListener("click", async () => {
        try {
            await navigator.clipboard.write([new ClipboardItem({ "image/png": toPngBlob(visual) })]);
            toast("Receipt image copied");
        } catch {
            toast("This browser cannot copy images, use Download", true);
        }
    });
    xmlButton?.addEventListener("click", () => {
        download(new Blob([job.xml], { type: "application/xml" }), `${filename}.xml`);
    });
    sourceButton?.addEventListener("click", () => {
        if (!source.innerHTML) source.innerHTML = highlightXml(formatXml(job.xml || ""));
        source.hidden = !source.hidden;
        sourceButton.setAttribute("aria-expanded", String(!source.hidden));
        sourceButton.textContent = source.hidden ? "View source" : "Hide source";
    });
    return node;
}

async function toPngBlob(visual) {
    let canvas = visual;
    if (visual instanceof HTMLImageElement) {
        if (!visual.complete) await visual.decode().catch(() => {});
        canvas = document.createElement("canvas");
        canvas.width = visual.naturalWidth;
        canvas.height = visual.naturalHeight;
        canvas.getContext("2d").drawImage(visual, 0, 0);
    }
    return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

function addJobs(newJobs, animate) {
    // Jobs arrive newest first.
    const fresh = newJobs
        .map((job) => ({ ...job, uid: `${instance}:${job.id}` }))
        .filter((job) => !jobs.some((j) => j.uid === job.uid));
    if (!fresh.length) return;
    jobs = [...fresh, ...jobs].sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id).slice(0, 30);
    const feed = $("feed");
    for (const job of [...fresh].reverse()) {
        const node = renderJob(job);
        if (animate) {
            node.classList.add("fresh");
            setTimeout(() => node.classList.remove("fresh"), 4000);
        }
        feed.prepend(node);
    }
    while (feed.children.length > 30) feed.lastElementChild.remove();
    $("empty").hidden = jobs.length > 0;
    if (animate) {
        playPrintSound();
        document.title = `(${fresh.length}) ${name} · POS Printer`;
        setTimeout(() => (document.title = `${name} · POS Printer`), 4000);
    }
}

function rerenderAll() {
    const feed = $("feed");
    feed.replaceChildren(...jobs.map(renderJob));
}

/* ---------- polling ---------- */

/**
 * Long-poll: the server holds the request until a job arrives or the status
 * changes. There is no database, so if Vercel moves us to a fresh instance
 * (new `instance` id), its memory is empty: re-send the printer status the
 * user had set, and keep the receipts already shown on this page.
 */
function poll() {
    pollController?.abort();
    pollController = new AbortController();
    pollOnce(++pollGeneration, pollController.signal);
}

async function pollOnce(generation, signal) {
    let wait = 0;
    try {
        const query = instance ? `&after=${seq}&instance=${instance}&wait=1` : "";
        const res = await fetch(api(query), { cache: "no-store", signal });
        if (!res.ok) throw new Error(res.statusText);
        const data = await res.json();
        if (generation !== pollGeneration) return;
        if (instance && data.instance !== instance && state) {
            await restoreState(data.state);
            data.state = state;
        }
        const paperChanged = state && data.state.paperWidth !== state.paperWidth;
        instance = data.instance;
        state = data.state;
        pollFailures = 0;
        addJobs(data.jobs, !firstLoad);
        seq = data.seq;
        if (paperChanged) rerenderAll();
        firstLoad = false;
    } catch (error) {
        if (error.name === "AbortError" || generation !== pollGeneration) return;
        pollFailures++;
        wait = Math.min(15000, 1000 * 2 ** pollFailures);
    }
    renderState();
    if (generation === pollGeneration) {
        setTimeout(() => generation === pollGeneration && pollOnce(generation, signal), wait);
    }
}

/** Re-send the status set on this page to a fresh server instance. */
async function restoreState(serverState) {
    const changed = Object.keys(serverState).some(
        (key) => !["status", "code"].includes(key) && serverState[key] !== state[key]
    );
    if (!changed) return;
    try {
        const res = await fetch(api(), {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(state),
        });
        if (res.ok) state = (await res.json()).state;
    } catch {}
}

/* ---------- test print ---------- */

function testReceipt() {
    const now = new Date();
    const order = String(now.getTime()).slice(-6);
    return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">
  <s:Body>
    <epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">
      <text lang="en" smooth="true" align="center" font="font_a"/>
      <text dw="true" dh="true" em="true">My Company&#10;</text>
      <text dw="false" dh="false" em="false">Main Street 1, Brussels&#10;Tel: +32 2 123 45 67&#10;</text>
      <feed line="1"/>
      <text reverse="true" em="true"> TEST PRINT &#10;</text>
      <text reverse="false" em="false">Printer: ${name}&#10;</text>
      <hline x1="0" x2="576" style="medium"/>
      <text align="left">Order 00042-${order}&#10;${now.toLocaleString()}&#10;</text>
      <feed line="1"/>
      <text>2 x Margherita Pizza              24.00&#10;</text>
      <text>1 x Sparkling Water                3.50&#10;</text>
      <text>1 x Tiramisu                       6.50&#10;</text>
      <text ul="true">                                          &#10;</text>
      <text ul="false" em="true" dw="true">TOTAL       34.00&#10;</text>
      <text em="false" dw="false">Card                              34.00&#10;</text>
      <text color="color_2">Red ink line (two-color printers)&#10;</text>
      <feed line="1"/>
      <text align="center"/>
      <barcode type="code128" hri="below" width="2" height="64" font="font_a">{BORDER-${order}</barcode>
      <feed line="1"/>
      <symbol type="qrcode_model_2" level="level_m" width="5">https://www.odoo.com/</symbol>
      <feed line="1"/>
      <text font="font_b" color="color_1">Thank you for your visit!&#10;</text>
      <feed line="3"/>
      <cut type="feed"/>
    </epos-print>
  </s:Body>
</s:Envelope>`;
}

async function testPrint() {
    const button = $("test-print");
    button.disabled = true;
    try {
        const url = `/${encodeURIComponent(name)}/cgi-bin/epos/service.cgi?devid=${encodeURIComponent(
            state?.devid || "local_printer"
        )}&timeout=15000`;
        const res = await fetch(url, { method: "POST", body: testReceipt() });
        if (!res.ok) {
            toast(res.status === 503 ? "No answer: the printer is offline" : `HTTP ${res.status}`, true);
        } else {
            const doc = new DOMParser().parseFromString(await res.text(), "application/xml");
            const response = doc.querySelector("response");
            const ok = response?.getAttribute("success") === "true";
            const code = response?.getAttribute("code");
            toast(ok ? "Printed" : `Printer answered ${code || "an error"}`, !ok);
        }
    } catch {
        toast("Printer unreachable", true);
    } finally {
        button.disabled = false;
        poll();
    }
}

/* ---------- init ---------- */

function init() {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) {
        document.querySelector("main").innerHTML =
            '<div class="card" style="margin-top:24px">Invalid printer name. <a href="/">Back to printers</a></div>';
        return;
    }
    rememberPrinter();
    document.title = `${name} · POS Printer`;
    $("printer-title").textContent = name;
    $("epos-address").textContent = `${location.host}/${name}`;
    $("iot-address").textContent = `${location.host}?printer=${name}`;
    $("iot-download").href = `/iot/${encodeURIComponent(name)}`;

    for (const button of document.querySelectorAll("[data-copy]")) {
        button.addEventListener("click", () => copyText($(button.dataset.copy).textContent));
    }
    buildToggles();
    $("power").addEventListener("change", (e) => updateState({ power: e.target.checked }));
    $("forced-code").addEventListener("change", (e) => updateState({ forcedCode: e.target.value }));
    $("delay").addEventListener("input", (e) => {
        $("delay-value").textContent = `${(e.target.value / 1000).toFixed(1)} s`;
    });
    $("delay").addEventListener("change", (e) => updateState({ delayMs: +e.target.value }));
    $("devid").addEventListener("change", (e) => updateState({ devid: e.target.value.trim() || "local_printer" }));
    for (const button of document.querySelectorAll("[data-paper]")) {
        button.addEventListener("click", () => updateState({ paperWidth: +button.dataset.paper }));
    }
    for (const button of document.querySelectorAll("[data-preset]")) {
        button.addEventListener("click", () => updateState(PRESETS[button.dataset.preset]));
    }
    $("sound").checked = localSetting("sound", true);
    $("sound").addEventListener("change", (e) => saveSetting("sound", e.target.checked));
    $("test-print").addEventListener("click", testPrint);
    $("clear").addEventListener("click", async () => {
        if (!jobs.length || !confirm("Clear the print history of this printer?")) return;
        await fetch(api(), { method: "DELETE" }).catch(() => {});
        jobs = [];
        $("feed").replaceChildren();
        $("empty").hidden = false;
        poll();
    });
    poll();
}

// JsBarcode / qrcode are deferred classic scripts: wait for them before rendering.
if (document.readyState === "complete") init();
else window.addEventListener("load", init);
