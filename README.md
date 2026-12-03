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

No build step: static files in `public/`, serverless functions in `api/`.

## Routes

| URL | What |
| --- | --- |
| `/` | printer list (kept in the browser) |
| `/printer/<name>` | receipt page and status controls |
| `/<name>/cgi-bin/epos/service.cgi` | ePOS-Print endpoint (Odoo "Epson printer IP": `<domain>/<name>`) |
| `/iot/<name>` | Odoo module registering a fake IoT box `<name>.<domain>` |
| `<name>.<domain>/iot_drivers/action` | IoT printer endpoint (needs a wildcard domain) |
| `/api/printer?name=<name>` | GET state + jobs (polled), PATCH status, DELETE history |

Status bits and codes follow the Epson ePOS-Print XML User's Manual, chapter 4 `<response>`.

## Local development

```bash
npm install
npm test          # unit tests for status / response logic
npm run dev       # http://localhost:3000 (in-memory storage)
```

`vercel dev` works too.

## Deploy to Vercel

1. Storage (required): serverless instances do not share memory, so the
   receipt page needs Redis to see the jobs posted by Odoo. In the Vercel
   project, open **Storage → Marketplace → Upstash Redis** (free tier), create
   a database and connect it to the project. This sets `KV_REST_API_URL` and
   `KV_REST_API_TOKEN` (`UPSTASH_REDIS_REST_URL` / `_TOKEN` also work).
2. Deploy:
   ```bash
   npm i -g vercel
   vercel link        # create or select the project; root = this folder
   vercel --prod
   ```
   Or push this folder to a Git repository and import it in Vercel (framework
   preset "Other", no build command, root directory = this folder).
3. IoT (optional): add a custom domain and its wildcard (`pos.example.com`
   and `*.pos.example.com`) to the project. `*.vercel.app` cannot be used as
   a wildcard.

The page polls every 2 s while visible (15 s in the background); each poll is
one Redis command unless something changed. History keeps the last 30 jobs
per printer for 7 days.

## Notes

- Printer names are the only "secret": anyone who knows a name can see its
  receipts, as on the original site. Use names that are hard to guess.
- Odoo posts to `https://<address>/cgi-bin/epos/service.cgi`, so the POS must
  be served over HTTPS or allowed to reach this site.
