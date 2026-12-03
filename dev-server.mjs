/**
 * Local stand-in for `vercel dev`: serves public/, applies the vercel.json
 * rewrites and calls the api/ handlers (Web Request/Response signature).
 * Usage: npm run dev  (PORT=3000 by default)
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const { rewrites } = JSON.parse(await readFile(join(root, "vercel.json"), "utf8"));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

function rewrite(pathname) {
    for (const { source, destination } of rewrites) {
        const names = [];
        const re = new RegExp("^" + source.replace(/:(\w+)/g, (_, n) => (names.push(n), "([^/]+)")) + "$");
        const m = pathname.match(re);
        if (m) {
            return names.reduce((d, n, i) => d.replaceAll(`:${n}`, m[i + 1]), destination);
        }
    }
    return pathname;
}

createServer(async (req, res) => {
    try {
        const url = new URL(req.url, `http://${req.headers.host}`);
        const target = new URL(rewrite(url.pathname), url);
        for (const [k, v] of url.searchParams) target.searchParams.append(k, v);
        if (target.pathname.startsWith("/api/")) {
            const mod = await import(join(root, target.pathname + ".js"));
            const handler = mod[req.method];
            if (!handler) {
                res.writeHead(405).end();
                return;
            }
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const body = ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks);
            const response = await handler(new Request(target, { method: req.method, headers: req.headers, body }));
            res.writeHead(response.status, Object.fromEntries(response.headers));
            res.end(Buffer.from(await response.arrayBuffer()));
            return;
        }
        let file = target.pathname === "/" ? "/index.html" : target.pathname;
        if (!extname(file)) file += ".html";
        const path = normalize(join(root, "public", file));
        if (!path.startsWith(join(root, "public"))) throw new Error("bad path");
        const data = await readFile(path);
        res.writeHead(200, { "Content-Type": TYPES[extname(path)] || "application/octet-stream" }).end(data);
    } catch (error) {
        res.writeHead(error.code === "ENOENT" ? 404 : 500).end(String(error.code === "ENOENT" ? "Not found" : error));
    }
}).listen(process.env.PORT || 3000, () => console.log(`http://localhost:${process.env.PORT || 3000}`));
