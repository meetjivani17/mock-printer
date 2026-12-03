import { isValidName } from "../store.js";
import { zip } from "../zip.js";

/** Odoo module that registers a fake IoT box + receipt printer pointing here. */

const escapeXml = (s) =>
    s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);

export function GET(request) {
    const url = new URL(request.url);
    const name = url.searchParams.get("printer");
    if (!isValidName(name)) {
        return new Response("Invalid printer name", { status: 400 });
    }
    // Keep the port: Odoo calls `<protocol>//<box ip>`, so a dropped port breaks local dev.
    const host = request.headers.get("x-forwarded-host") || url.host;
    // Odoo only replaces the path of the box address, so the query string reaches
    // /iot_drivers/action and selects the printer without a wildcard domain.
    const address = `${host}?printer=${name}`;
    const slug = name.toLowerCase().replace(/[^a-z0-9_]/g, "_");
    const module = `fake_iot_printer_${slug}`;
    const manifest = `{
    'name': 'Fake IoT Thermal Printer (${name})',
    'version': '1.0',
    'category': 'Tools',
    'summary': 'Creates a fake IoT Box and Thermal Printer device for ${name}',
    'depends': ['iot'],
    'data': [
        'data.xml',
    ],
    'installable': True,
    'application': False,
    'license': 'LGPL-3',
}
`;
    // Pure data: "Import Module" (base_import_module) never runs Python files.
    const data = `<odoo>
  <record id="fake_iot_box" model="iot.box">
      <field name="name">Fake IoT Box (${escapeXml(name)})</field>
      <field name="identifier">00:00:00:00:00:00</field>
      <field name="ip">${escapeXml(address)}</field>
      <field name="version">19.12</field>
  </record>

  <record id="iot_printer" model="iot.device">
      <field name="name">Printer ${escapeXml(name)}</field>
      <field name="iot_id" ref="fake_iot_box" />
      <field name="identifier">printer_identifier</field>
      <field name="type">printer</field>
      <field name="connection">network</field>
  </record>

  <!-- 19.x only offers devices with subtype "receipt_printer" as POS printers;
       master removed the field. -->
  <function model="iot.device" name="write"
      eval="[[ref('iot_printer')], {'subtype': 'receipt_printer'} if obj().fields_get(['subtype']) else {}]" />
</odoo>
`;
    const archive = zip({
        [`${module}/__init__.py`]: "",
        [`${module}/__manifest__.py`]: manifest,
        [`${module}/data.xml`]: data,
    });
    return new Response(archive, {
        headers: {
            "Content-Type": "application/zip",
            "Content-Disposition": `attachment; filename="${module}.zip"`,
            "Cache-Control": "no-store",
        },
    });
}
