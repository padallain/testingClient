const crypto = require('crypto');
const pdf = require('pdf-parse');
const IsolaInvoice = require('../models/isolaInvoice.model');
const Client = require('../models/client.model');
const RouteAssignment = require('../models/routeAssignment.model');

function cleanText(value) {
  return String(value || '').replace(/\uFFFD/g, ' ').replace(/\s+/g, ' ').trim();
}

function decimalNumber(value) {
  if (typeof value === 'number') return value;
  let normalized = String(value || '').trim();
  if (!normalized) return 0;
  normalized = normalized.replace(/[^0-9,.]/g, '');
  if (normalized.includes(',')) {
    normalized = normalized.replace(/\./g, '').replace(',', '.');
  }
  const number = Number(normalized);
  return Number.isFinite(number) ? number : 0;
}

function parseDate(value) {
  const match = String(value || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (!match) return null;
  return new Date(Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1])));
}

function parseItem(currentLine, nextLine) {
  if (!/^[\d\s.,]+\s+(CAJA|DISP|BOLSA|BULTO|UNID(?:AD)?|DISPLAY|POTE|TUBO|PAQUETE)/i.test(nextLine)) return null;

  let sku = '';
  let description = cleanText(currentLine);
  const numericCode = description.match(/^((?:\d+(?:A)?))(.*)$/);
  const cCode = description.match(/^((?:C\d+-[A-Z]))(.*)$/);
  const textCode = description.match(/^([A-Z]{2,}\d+[A-Z0-9_-]*?)([A-ZÁÉÍÓÚÑ].*)$/);
  if (cCode) {
    sku = cCode[1]; description = cleanText(cCode[2]);
  } else if (numericCode) {
    sku = numericCode[1]; description = cleanText(numericCode[2]);
  } else if (textCode) {
    sku = textCode[1]; description = cleanText(textCode[2]);
  }

  const quantityMatch = nextLine.match(/^([\d.,]+)\s+(CAJA|DISP|BOLSA|BULTO|UNID(?:AD)?|DISPLAY|POTE|TUBO|PAQUETE)\s*([\d]+,[\d]{2})([\d]+,[\d]{2})/i);
  if (!quantityMatch) return null;

  return {
    sku,
    description,
    quantity: decimalNumber(quantityMatch[1]),
    unit: quantityMatch[2].toUpperCase(),
    unitPrice: decimalNumber(quantityMatch[3]),
    netAmount: decimalNumber(quantityMatch[4]),
  };
}

function parseInvoiceBlock(block, pageNumber, sourceHash, sourceFile) {
  const lines = block.split('\n').map(cleanText).filter(Boolean);
  const text = lines.join('\n');

  const orderMatch = text.match(/Nro\. Pedido:\s*\n?\s*(C-[\d]+)/i);
  const dateMatch = text.match(/(\d{2}\/\d{2}\/\d{4})/);
  const invoiceDate = parseDate(dateMatch?.[1]);
  const noteMatch = text.match(/(?:ANGEL ROMERO[^\n]*\n)?(\d{9})\s*\n\d{2}\/\d{2}\/\d{4}/i);
  const rifMatch = text.match(/([JVGE]\d{8,9})/i);
  const customerRif = rifMatch ? rifMatch[1].toUpperCase() : '';

  let customerName = '';
  let phone = '';
  if (customerRif) {
    const index = lines.findIndex(line => line.toUpperCase().includes(customerRif));
    if (index >= 0) {
      customerName = cleanText(lines[index - 1]);
      const remainder = lines[index].slice(lines[index].toUpperCase().indexOf(customerRif) + customerRif.length).trim();
      const phoneMatch = remainder.match(/^(\d{7,12})/);
      phone = phoneMatch?.[1] || '';
    }
  }

  const addressIndex = lines.findIndex(line => /^(?:AV|CALLE|URB|SICA|CARRERA|PROLONGACION|ZONA|EDIF|RES|SECTOR)/i.test(line));
  const address = addressIndex >= 0 ? lines[addressIndex] : '';
  const deliveryAddress = addressIndex >= 0 ? lines[addressIndex + 1] || address : address;

  const sellerMatch = text.match(/([A-ZÁÉÍÓÚÑ]+(?:\s+[A-ZÁÉÍÓÚÑ]+)+\s+[A-Z]{3}\d{2})/i);
  const zoneMatch = text.match(/Nro\. OC:\s*\n?\s*([A-Z0-9_-]+)\s*\n(\d+)\s*\nZona::/i);
  const paymentMatch = text.match(/Zona::\s*\n(\w+)/i);

  const items = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const item = parseItem(lines[i], lines[i + 1]);
    if (item) items.push(item);
  }

  let netAmount = 0;
  const exemptMatch = text.match(/EXENTO\s*\n([\d.,]+)\s*\n([\d.,]+)\s*\nTotal/i);
  if (exemptMatch) netAmount = decimalNumber(exemptMatch[2]);
  if (!netAmount) {
    const totalMatch = text.match(/Total Bultos[^\n]*:\s*([\d.,]+)[\s\S]*?([\d.,]+)\n([\d.,]+)\n([\d.,]+)$/i);
    netAmount = decimalNumber(totalMatch?.[2]);
  }

  const bultosMatch = text.match(/Total Bultos \/ Cajas \/ Display:\s*([\d.,]+)/i);
  const warnings = [];
  if (!orderMatch) warnings.push('Pedido no encontrado');
  if (!invoiceDate) warnings.push('Fecha no encontrada');
  if (!customerRif) warnings.push('RIF no encontrado');
  if (!items.length) warnings.push('Detalle de productos no encontrado');

  return {
    pageNumber,
    sourceHash,
    sourceFile,
    invoiceDate,
    dispatchedAt: null,
    dispatchDay: invoiceDate ? invoiceDate.toISOString().slice(0, 10) : '',
    noteNumber: noteMatch?.[1] || '',
    orderNumber: orderMatch?.[1] || `SIN-PEDIDO-${pageNumber}`,
    customerName,
    customerRif,
    phone,
    address,
    deliveryAddress,
    seller: sellerMatch ? cleanText(sellerMatch[1]) : '',
    zoneCode: zoneMatch?.[1] || '',
    routeNumber: zoneMatch?.[2] || '',
    paymentTerms: paymentMatch?.[1] || '',
    totalBultos: decimalNumber(bultosMatch?.[1]),
    netAmount,
    items,
    extractionWarnings: warnings,
  };
}

function splitPdfPages(text) {
  const matches = [...text.matchAll(/Nro\. Pedido:\s*\n?\s*(C-[\d]+)/gi)];
  if (!matches.length) return [];

  const blocks = [];
  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    blocks.push(text.slice(Math.max(0, start - 2800), end));
  }
  return blocks;
}

async function associateInvoice(invoice) {
  let client = null;
  if (invoice.customerRif) {
    client = await Client.findOne({ id: new RegExp(`^${invoice.customerRif.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }).lean();
  }
  if (!client && invoice.customerName) {
    client = await Client.findOne({ nombre: new RegExp(invoice.customerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }).lean();
  }

  if (!client) {
    invoice.associationStatus = 'client-not-found';
    return invoice;
  }

  const routes = await RouteAssignment.find({
    status: 'active',
    $or: [{ 'stops.clientId': client.id }, { 'stops.sucursal': client.sucursal }],
  }).lean();

  const matchingRoute = routes.find(route => (route.stops || []).some(stop =>
    String(stop.clientId).toUpperCase() === String(client.id).toUpperCase() &&
    (!client.sucursal || String(stop.sucursal || '').trim() === String(client.sucursal).trim())
  ));

  if (!matchingRoute) {
    invoice.associationStatus = 'route-not-found';
    invoice.extractionWarnings.push('Cliente sin ruta activa');
    return invoice;
  }

  const matchingStop = matchingRoute.stops.find(stop =>
    String(stop.clientId).toUpperCase() === String(client.id).toUpperCase() &&
    (!client.sucursal || String(stop.sucursal || '').trim() === String(client.sucursal).trim())
  );

  if (matchingStop?.dispatchedAt) {
    invoice.dispatchedAt = matchingStop.dispatchedAt;
    invoice.dispatchDay = new Date(matchingStop.dispatchedAt).toISOString().slice(0, 10);
  }

  invoice.routeId = matchingRoute._id;
  invoice.routeLabel = matchingRoute.routeLabel;
  invoice.associationStatus = 'associated';
  return invoice;
}

async function importPdf({ buffer, fileName }) {
  const parsed = await pdf(buffer);
  const sourceHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const blocks = splitPdfPages(parsed.text);
  const results = [];

  for (let i = 0; i < blocks.length; i++) {
    const invoice = parseInvoiceBlock(blocks[i], i + 1, sourceHash, fileName);
    if (!invoice.invoiceDate) continue;
    await associateInvoice(invoice);

    await IsolaInvoice.findOneAndUpdate(
      { sourceHash, orderNumber: invoice.orderNumber },
      { $set: invoice },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    results.push(invoice);
  }

  return {
    sourceHash,
    fileName,
    pages: parsed.numpages,
    detected: blocks.length,
    imported: results.length,
    associated: results.filter(value => value.associationStatus === 'associated').length,
    clientNotFound: results.filter(value => value.associationStatus === 'client-not-found').length,
    routeNotFound: results.filter(value => value.associationStatus === 'route-not-found').length,
  };
}

async function listInvoices(filters = {}) {
  const query = {};
  if (filters.date) {
    const start = new Date(`${filters.date}T00:00:00.000Z`);
    const end = new Date(`${filters.date}T23:59:59.999Z`);
    query.$or = [
      { dispatchDay: filters.date },
      { dispatchDay: '', invoiceDate: { $gte: start, $lte: end } },
    ];
  }
  if (filters.associationStatus) query.associationStatus = filters.associationStatus;
  if (filters.customerRif) query.customerRif = new RegExp(filters.customerRif, 'i');
  if (filters.routeId) query.routeId = filters.routeId;

  return IsolaInvoice.find(query).sort({ invoiceDate: -1, customerName: 1 }).limit(Number(filters.limit || 500)).lean();
}

module.exports = { importPdf, listInvoices, parseInvoiceBlock, splitPdfPages };
