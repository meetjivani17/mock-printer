import { isValidName } from "../lib/store.js";
import { zip } from "../lib/zip.js";

/** Odoo module that registers a fake IoT box + receipt printer pointing here. */

const escapeXml = (s) =>
    s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);

export function GET(request) {
    const url = new URL(request.url);
    const name = url.searchParams.get("printer");
    if (!isValidName(name)) {
        return new Response("Invalid printer name", { status: 400 });
    }
    const host = (request.headers.get("x-forwarded-host") || url.host).split(":")[0];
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
    const data = `<odoo>
  <record id="fake_iot_box" model="iot.box">
      <field name="name">Fake IoT Box (${escapeXml(name)})</field>
      <field name="identifier">00:00:00:00:00:00</field>
      <field name="ip">${escapeXml(`${name}.${host}`)}</field>
      <field name="version">19.12</field>
  </record>

  <record id="iot_printer" model="iot.device">
      <field name="name">Printer ${escapeXml(name)}</field>
      <field name="iot_id" ref="fake_iot_box" />
      <field name="identifier">printer_identifier</field>
      <field name="type">printer</field>
      <field name="subtype">receipt_printer</field>
      <field name="manufacturer"></field>
      <field name="connection">network</field>
  </record>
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
