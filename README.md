# POS Printer Simulator

Virtual Epson ePOS / IoT receipt printers for testing Odoo Point of Sale.
A rewrite of pos.stva.ovh for Vercel, with:

- live receipt feed rendered from the ePOS-Print XML (text styles, raster
  images, barcodes, QR codes, cuts, drawer kicks);
- **download a receipt as PNG**, copy it to the clipboard, download or view the XML;
- **printer status simulation** with real Epson codes and status bits:
  lid (cover) open `EPTR_COVER_OPEN`, paper out `EPTR_REC_EMPTY`, paper low
  (near-end warning bit), drawer open, mechanical / cutter / unrecoverable /
  auto-recovery errors, forced `EX_*` codes, response delay, wrong device ID
  (`DeviceNotFound`) and **power off** (no CORS answer, so the POS reports the
  printer as unreachable);
- 80 / 58 mm paper, test print, print sound, light and dark theme;
- fake IoT box: a downloadable Odoo module plus `/iot_drivers/action` and
  `/hw_drivers/action`.

No build step and no database: static files in `public/`, one serverless
function `api/main.js` (handlers in `lib/handlers/`). Printer state and recent
receipts live in memory only.

## Routes

| URL | What |
| --- | --- |
| `/` | printer list (kept in the browser) |
| `/printer/<name>` | receipt page and status controls |
| `/<name>/cgi-bin/epos/service.cgi` | ePOS-Print endpoint (Odoo "Epson printer IP": `<domain>/<name>`) |
| `/iot/<name>` | Odoo module registering a fake IoT box `<domain>?printer=<name>` |
| `/iot_drivers/action?printer=<name>` | IoT printer endpoint (`<name>.<domain>` also works with a wildcard domain) |
| `/api/main?op=printer&name=<name>` | GET state + jobs (long-poll), PATCH status, DELETE history |

Status bits and codes follow the Epson ePOS-Print XML User's Manual, chapter 4 `<response>`.

## Local development

```bash
npm install
npm test          # unit tests for status / response logic
npm run dev       # http://localhost:3000
```

`vercel dev` works too.

## Deploy to Vercel

```bash
npm i -g vercel
vercel link        # create or select the project; root = this folder
vercel --prod
```

Or push this folder to a Git repository and import it in Vercel (framework
preset "Other", no build command, root directory = this folder).

Check that **Settings → Functions → Fluid Compute** is enabled (the default for
new projects; `vercel.json` also sets `"fluid": true`).

IoT needs no extra DNS: the fake box address is `<domain>?printer=<name>`.
Odoo keeps the query string when it calls `/iot_drivers/action`, which is how
the printer is selected.

### How it works without a database

All routes go to the single function `api/main.js`. With Fluid compute, the
POS request and the receipt page are served by the same warm instance, so they
share its memory. The open receipt page keeps a long-poll request on that
instance, which delivers receipts immediately and keeps the instance warm.

When Vercel recycles the instance, its memory is empty: the page detects the
new instance id, re-sends the printer status set on the page, and keeps the
receipts it already shows. A reload starts with an empty history. Under load
or across regions, Vercel may run several instances; a receipt that lands on
another instance than the open page is then not shown.

## Notes

- Printer names are the only "secret": anyone who knows a name can see its
  receipts, as on the original site. Use names that are hard to guess.
- Vercel only answers HTTPS (HTTP gets a redirect without CORS headers, which
  the browser reports as unreachable). In Odoo, leave "Use Local Network
  Access" unchecked on the printer; the backend Test button works only when
  Odoo itself is served over HTTPS.
