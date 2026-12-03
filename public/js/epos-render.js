/**
 * Render an ePOS-Print XML document to a canvas, the way a TM thermal printer
 * would print it (203 dpi, 576 dots for 80 mm paper, 384 dots for 58 mm).
 *
 * Supported: text (font, dw/dh, width/height, em, ul, reverse, color, align,
 * linespc, x), feed, image (mono / gray16), barcode, symbol (QR), hline,
 * logo (placeholder), cut, pulse, sound, page (basic) and command (logged).
 */

const FONTS = {
    font_a: { w: 12, h: 24 },
    font_b: { w: 9, h: 17 },
    font_c: { w: 9, h: 17 },
    font_d: { w: 10, h: 24 },
    font_e: { w: 8, h: 16 },
    special_a: { w: 12, h: 24 },
    special_b: { w: 12, h: 24 },
};
const COLORS = { color_1: "#111", color_2: "#c62828", color_3: "#111", color_4: "#111" };
const FONT_FAMILY = "'DejaVu Sans Mono', 'Menlo', 'Consolas', 'Courier New', monospace";
const MARGIN = 16;

function bool(value) {
    return value === "true" || value === "1";
}

function isWide(ch) {
    const code = ch.codePointAt(0);
    return (
        (code >= 0x1100 && code <= 0x115f) ||
        (code >= 0x2e80 && code <= 0xa4cf) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe30 && code <= 0xfe4f) ||
        (code >= 0xff00 && code <= 0xff60) ||
        (code >= 0xffe0 && code <= 0xffe6) ||
        code >= 0x1f300
    );
}

class Layout {
    constructor(width) {
        this.width = width;
        this.y = 0;
        this.ops = []; // (ctx, ox) => void, drawn after layout
        this.line = []; // pending text segments
        this.lineX = 0;
        this.events = [];
        this.warnings = new Set();
        this.style = {
            font: "font_a",
            dw: false,
            dh: false,
            w: 1,
            h: 1,
            em: false,
            ul: false,
            reverse: false,
            color: "color_1",
            align: "left",
            linespc: 30,
        };
    }

    cell(style = this.style) {
        const base = FONTS[style.font] || FONTS.font_a;
        return {
            w: base.w * style.w * (style.dw ? 2 : 1),
            h: base.h * style.h * (style.dh ? 2 : 1),
        };
    }

    applyTextAttributes(el) {
        const s = this.style;
        const get = (name) => el.getAttribute(name);
        if (get("font")) s.font = get("font");
        if (get("dw") !== null) s.dw = bool(get("dw"));
        if (get("dh") !== null) s.dh = bool(get("dh"));
        if (get("width")) s.w = Math.max(1, Math.min(8, +get("width") || 1));
        if (get("height")) s.h = Math.max(1, Math.min(8, +get("height") || 1));
        if (get("em") !== null) s.em = bool(get("em"));
        if (get("ul") !== null) s.ul = bool(get("ul"));
        if (get("reverse") !== null) s.reverse = bool(get("reverse"));
        if (get("color")) s.color = get("color");
        if (get("align")) this.setAlign(get("align"));
        if (get("linespc")) s.linespc = Math.max(0, +get("linespc") || 0);
        if (get("x") !== null) this.lineX = Math.max(0, +get("x") || 0);
    }

    setAlign(align) {
        if (["left", "center", "right"].includes(align)) {
            this.style.align = align;
        }
    }

    text(content) {
        const parts = content.split("\n");
        parts.forEach((part, index) => {
            if (part) {
                this.addSegment(part.replace(/\t/g, "    "));
            }
            if (index < parts.length - 1) {
                this.newline();
            }
        });
    }

    addSegment(text) {
        const style = { ...this.style };
        const cell = this.cell(style);
        const chars = [...text];
        const width = chars.reduce((sum, ch) => sum + (isWide(ch) ? 2 : 1) * cell.w, 0);
        // Wrap like the printer does when the line is full.
        const used = this.lineX + this.line.reduce((sum, seg) => sum + seg.width, 0);
        if (used + width > this.width && chars.length > 1) {
            let fit = 0;
            let fitWidth = 0;
            for (const ch of chars) {
                const w = (isWide(ch) ? 2 : 1) * cell.w;
                if (used + fitWidth + w > this.width) break;
                fitWidth += w;
                fit++;
            }
            if (fit === 0 && this.line.length) {
                this.newline();
                return this.addSegment(text);
            }
            const head = chars.slice(0, Math.max(fit, 1)).join("");
            this.line.push({ text: head, style, cell, width: fitWidth || cell.w });
            this.newline();
            return this.addSegment(chars.slice(Math.max(fit, 1)).join(""));
        }
        this.line.push({ text, style, cell, width });
    }

    newline() {
        const segments = this.line;
        const height = Math.max(this.cell().h, ...segments.map((s) => s.cell.h));
        const advance = Math.max(this.style.linespc, height);
        if (segments.length) {
            const total = this.lineX + segments.reduce((sum, s) => sum + s.width, 0);
            const align = this.style.align;
            let x = this.lineX;
            if (align === "center") x += Math.max(0, (this.width - total) / 2);
            if (align === "right") x += Math.max(0, this.width - total);
            const baseline = this.y + height;
            for (const seg of segments) {
                this.ops.push(drawSegment(seg, x, baseline));
                x += seg.width;
            }
        }
        this.y += advance;
        this.line = [];
        this.lineX = 0;
    }

    /** Before block elements, finish the pending text line (if any). */
    flush() {
        if (this.line.length || this.lineX) {
            this.newline();
        }
    }

    blockX(width, align) {
        align ||= this.style.align;
        if (align === "center") return Math.max(0, (this.width - width) / 2);
        if (align === "right") return Math.max(0, this.width - width);
        return 0;
    }

    block(source, width, height, align) {
        this.flush();
        const x = this.blockX(width, align);
        const y = this.y;
        this.ops.push((ctx, ox) => ctx.drawImage(source, ox + x, y, width, height));
        this.y += height;
    }

    placeholder(label, height = 60) {
        this.flush();
        const y = this.y;
        const width = Math.min(this.width, 320);
        const x = this.blockX(width);
        this.ops.push((ctx, ox) => {
            ctx.save();
            ctx.strokeStyle = "#999";
            ctx.setLineDash([6, 4]);
            ctx.strokeRect(ox + x + 1, y + 1, width - 2, height - 2);
            ctx.fillStyle = "#777";
            ctx.font = `16px ${FONT_FAMILY}`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(label, ox + x + width / 2, y + height / 2, width - 12);
            ctx.restore();
        });
        this.y += height;
    }
}

function drawSegment(seg, x, baseline) {
    return (ctx, ox) => {
        const { style, cell, text, width } = seg;
        const top = baseline - cell.h;
        ctx.save();
        if (style.reverse) {
            ctx.fillStyle = "#111";
            ctx.fillRect(ox + x, top, width, cell.h);
        }
        ctx.fillStyle = style.reverse ? "#fff" : COLORS[style.color] || "#111";
        const fontPx = cell.h / (style.h * (style.dh ? 2 : 1));
        ctx.font = `${style.em ? "bold " : ""}${Math.round(fontPx * 0.92)}px ${FONT_FAMILY}`;
        ctx.textBaseline = "alphabetic";
        let cx = ox + x;
        for (const ch of text) {
            const cells = isWide(ch) ? 2 : 1;
            const cw = cell.w * cells;
            // Stretch each glyph to its printer cell (dw/dh/width/height).
            const glyph = ctx.measureText(ch).width || 1;
            ctx.save();
            ctx.translate(cx, baseline - cell.h * 0.2);
            ctx.scale(cw / glyph, style.h * (style.dh ? 2 : 1));
            ctx.fillText(ch, 0, 0);
            ctx.restore();
            cx += cw;
        }
        if (style.ul) {
            ctx.fillRect(ox + x, baseline - 2, width, 2);
        }
        ctx.restore();
    };
}

function decodeBase64(text) {
    const clean = (text || "").replace(/\s+/g, "");
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function rasterCanvas(el, layout) {
    const width = +el.getAttribute("width") || 0;
    const height = +el.getAttribute("height") || 0;
    if (!width || !height) {
        layout.warnings.add("<image> without width/height");
        return null;
    }
    const mode = el.getAttribute("mode") || "mono";
    const bytes = decodeBase64(el.textContent);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(width, height);
    const ink = el.getAttribute("color") === "color_2" ? [198, 40, 40] : [17, 17, 17];
    const rowBytes = mode === "gray16" ? Math.ceil(width / 2) : Math.ceil(width / 8);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let darkness;
            if (mode === "gray16") {
                const byte = bytes[y * rowBytes + (x >> 1)] ?? 0xff;
                const level = x & 1 ? byte & 0x0f : byte >> 4;
                darkness = 1 - Math.min(level, 15) / 15; // 0 black .. 15 white
            } else {
                const byte = bytes[y * rowBytes + (x >> 3)] ?? 0;
                darkness = (byte >> (7 - (x & 7))) & 1; // 1 black
            }
            const i = (y * width + x) * 4;
            img.data[i] = 255 - (255 - ink[0]) * darkness;
            img.data[i + 1] = 255 - (255 - ink[1]) * darkness;
            img.data[i + 2] = 255 - (255 - ink[2]) * darkness;
            img.data[i + 3] = 255;
        }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
}

const BARCODE_FORMATS = {
    upc_a: "UPC",
    upc_e: "UPCE",
    ean13: "EAN13",
    jan13: "EAN13",
    ean8: "EAN8",
    jan8: "EAN8",
    code39: "CODE39",
    itf: "ITF",
    codabar: "codabar",
    nw7: "codabar",
    code93: "CODE93",
    code128: "CODE128",
    gs1_128: "CODE128",
    code128_auto: "CODE128",
};

function barcodeCanvas(el, layout) {
    const type = el.getAttribute("type") || "code128";
    let data = el.textContent || "";
    const format = BARCODE_FORMATS[type];
    if (!format || !window.JsBarcode) {
        return null;
    }
    if (type === "code128" || type === "gs1_128") {
        // ePOS code set selectors ({A, {B, {C) and escaped braces ({{).
        data = data.replace(/\{[ABC]/g, "").replace(/\{\{/g, "{");
    }
    const hri = el.getAttribute("hri") || "none";
    const canvas = document.createElement("canvas");
    try {
        window.JsBarcode(canvas, data, {
            format,
            ean128: type === "gs1_128",
            width: Math.max(1, Math.min(6, +el.getAttribute("width") || 3)),
            height: Math.max(1, Math.min(255, +el.getAttribute("height") || 80)),
            displayValue: hri !== "none",
            textPosition: hri === "above" ? "top" : "bottom",
            font: "monospace",
            fontSize: el.getAttribute("font") === "font_b" ? 17 : 22,
            margin: 0,
            background: "#ffffff",
            lineColor: "#111111",
        });
    } catch {
        layout.warnings.add(`Invalid ${type} barcode data: ${data}`);
        return null;
    }
    return canvas;
}

const QR_LEVELS = { level_l: "L", level_m: "M", level_q: "Q", level_h: "H", default: "M" };

function symbolCanvas(el, layout) {
    const type = el.getAttribute("type") || "qrcode_model_2";
    if (!type.startsWith("qrcode") || !window.qrcode) {
        return null;
    }
    const module = Math.max(1, Math.min(16, +el.getAttribute("width") || 3));
    try {
        const qr = window.qrcode(0, QR_LEVELS[el.getAttribute("level") || "default"] || "M");
        qr.addData(el.textContent || "", "Byte");
        qr.make();
        const count = qr.getModuleCount();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = count * module;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#111";
        for (let r = 0; r < count; r++) {
            for (let c = 0; c < count; c++) {
                if (qr.isDark(r, c)) ctx.fillRect(c * module, r * module, module, module);
            }
        }
        return canvas;
    } catch {
        layout.warnings.add("Invalid QR code data");
        return null;
    }
}

function renderChildren(parent, layout) {
    for (const el of parent.children) {
        renderElement(el, layout);
    }
}

function renderElement(el, layout) {
    const tag = el.localName;
    switch (tag) {
        case "text": {
            layout.applyTextAttributes(el);
            if (el.textContent) {
                layout.text(el.textContent);
            }
            break;
        }
        case "feed": {
            const line = el.getAttribute("line");
            const unit = el.getAttribute("unit");
            if (el.getAttribute("linespc")) {
                layout.style.linespc = +el.getAttribute("linespc") || 30;
            }
            if (line !== null) {
                layout.flush();
                layout.y += (+line || 0) * layout.style.linespc;
            } else if (unit !== null) {
                layout.flush();
                layout.y += +unit || 0;
            } else {
                layout.newline();
            }
            break;
        }
        case "image": {
            const canvas = rasterCanvas(el, layout);
            if (canvas) {
                layout.block(canvas, canvas.width, canvas.height, el.getAttribute("align"));
            }
            break;
        }
        case "barcode": {
            const canvas = barcodeCanvas(el, layout);
            if (canvas) {
                const scale = Math.min(1, layout.width / canvas.width);
                layout.block(canvas, canvas.width * scale, canvas.height, el.getAttribute("align"));
            } else {
                layout.placeholder(`${el.getAttribute("type") || "barcode"}: ${el.textContent}`);
            }
            break;
        }
        case "symbol": {
            const canvas = symbolCanvas(el, layout);
            if (canvas) {
                layout.block(canvas, canvas.width, canvas.height, el.getAttribute("align"));
            } else {
                layout.placeholder(`${el.getAttribute("type")}: ${el.textContent}`.slice(0, 40), 120);
            }
            break;
        }
        case "hline": {
            layout.flush();
            const x1 = +el.getAttribute("x1") || 0;
            const x2 = +el.getAttribute("x2") || layout.width;
            const style = el.getAttribute("style") || "thin";
            const thickness = style.startsWith("wide") ? 3 : style.startsWith("medium") ? 2 : 1;
            const double = style.endsWith("double");
            const y = layout.y + 4;
            layout.ops.push((ctx, ox) => {
                ctx.fillStyle = "#111";
                ctx.fillRect(ox + x1, y, x2 - x1, thickness);
                if (double) ctx.fillRect(ox + x1, y + thickness + 2, x2 - x1, thickness);
            });
            layout.y += 12;
            break;
        }
        case "logo": {
            layout.placeholder(`NV logo ${el.getAttribute("key1")}/${el.getAttribute("key2")}`);
            break;
        }
        case "cut": {
            layout.flush();
            const y = layout.y + 14;
            layout.ops.push(drawCut(y));
            layout.y += 28;
            layout.events.push({ type: "cut", detail: el.getAttribute("type") || "feed" });
            break;
        }
        case "pulse": {
            layout.events.push({
                type: "drawer",
                detail: `${el.getAttribute("drawer") || "drawer_1"}, ${el.getAttribute("time") || "pulse_100"}`,
            });
            break;
        }
        case "sound": {
            layout.events.push({ type: "sound", detail: el.getAttribute("pattern") || "pattern_a" });
            break;
        }
        case "command": {
            layout.events.push({ type: "command", detail: (el.textContent || "").slice(0, 40) });
            break;
        }
        case "page": {
            renderPage(el, layout);
            break;
        }
        case "recovery":
        case "reset":
        case "layout":
        case "vline-begin":
        case "vline-end":
            layout.events.push({ type: tag, detail: "" });
            break;
        default:
            layout.warnings.add(`Unsupported element <${tag}>`);
    }
}

/** Page mode: content placed at <position> inside an <area>. Approximation. */
function renderPage(page, layout) {
    layout.flush();
    const top = layout.y;
    let areaHeight = 0;
    let originX = 0;
    let bottom = top;
    for (const el of page.children) {
        const tag = el.localName;
        if (tag === "area") {
            originX = +el.getAttribute("x") || 0;
            areaHeight = +el.getAttribute("height") || 0;
        } else if (tag === "position") {
            layout.flush();
            const cell = layout.cell();
            layout.y = top + Math.max(0, (+el.getAttribute("y") || cell.h) - cell.h);
            layout.lineX = originX + (+el.getAttribute("x") || 0);
        } else if (tag === "direction") {
            layout.warnings.add("Page mode <direction> is rendered as left_to_right");
        } else {
            renderElement(el, layout);
        }
        bottom = Math.max(bottom, layout.y);
    }
    layout.flush();
    layout.y = Math.max(bottom, layout.y, top + areaHeight);
}

function drawCut(y) {
    return (ctx, ox, fullWidth) => {
        ctx.save();
        ctx.strokeStyle = "#9ca3af";
        ctx.lineWidth = 2;
        ctx.setLineDash([10, 8]);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(fullWidth, y);
        ctx.stroke();
        ctx.fillStyle = "#9ca3af";
        ctx.font = "20px sans-serif";
        ctx.textBaseline = "middle";
        ctx.fillText("✂", 4, y - 1);
        ctx.restore();
    };
}

/**
 * @param {string} xml ePOS-Print document (SOAP envelope or bare <epos-print>)
 * @param {{ paperWidth?: 58|80 }} options
 * @returns {{ canvas: HTMLCanvasElement|null, events: object[], warnings: string[], error?: string }}
 */
export function renderEpos(xml, { paperWidth = 80 } = {}) {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) {
        return { canvas: null, events: [], warnings: [], error: "Invalid XML (SchemaError)" };
    }
    const [root] = doc.getElementsByTagNameNS("*", "epos-print");
    if (!root) {
        return { canvas: null, events: [], warnings: [], error: "No <epos-print> element" };
    }
    const printable = paperWidth === 58 ? 384 : 576;
    const layout = new Layout(printable);
    renderChildren(root, layout);
    layout.flush();

    const events = layout.events.filter((e) => e.type !== "cut");
    const hasInk = layout.ops.length > layout.events.filter((e) => e.type === "cut").length;
    if (!hasInk) {
        return { canvas: null, events, warnings: [...layout.warnings] };
    }
    const fullWidth = printable + MARGIN * 2;
    const canvas = document.createElement("canvas");
    canvas.width = fullWidth;
    canvas.height = Math.max(40, Math.ceil(layout.y) + MARGIN * 2);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(0, MARGIN);
    for (const op of layout.ops) {
        op(ctx, MARGIN, fullWidth);
    }
    return { canvas, events, warnings: [...layout.warnings] };
}
