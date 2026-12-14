const { importPdf, listInvoices } = require('../services/isolaInvoiceService');

async function importIsolaInvoices(req, res) {
  try {
    if (!req.file) return res.status(400).json({ message: 'Adjunta un archivo PDF.' });
    if (req.file.mimetype !== 'application/pdf') return res.status(400).json({ message: 'Solo se permiten archivos PDF.' });

    const result = await importPdf({ buffer: req.file.buffer, fileName: req.file.originalname });
    return res.status(200).json({ message: 'Facturación ISOLA importada.', result });
  } catch (error) {
    console.error('[isola-invoices] import failed', error);
    return res.status(500).json({ message: 'No se pudo importar el PDF de facturación.' });
  }
}

async function listIsolaInvoices(req, res) {
  try {
    const invoices = await listInvoices(req.query);
    const summary = {
      count: invoices.length,
      netAmount: invoices.reduce((sum, invoice) => sum + Number(invoice.netAmount || 0), 0),
      associated: invoices.filter(invoice => invoice.associationStatus === 'associated').length,
      clientNotFound: invoices.filter(invoice => invoice.associationStatus === 'client-not-found').length,
      routeNotFound: invoices.filter(invoice => invoice.associationStatus === 'route-not-found').length,
    };
    return res.status(200).json({ summary, invoices });
  } catch (error) {
    console.error('[isola-invoices] list failed', error);
    return res.status(500).json({ message: 'No se pudo consultar la facturación ISOLA.' });
  }
}

async function registerReception(req, res) {
  try {
    const IsolaInvoice = require('../models/isolaInvoice.model');
    const invoice = await IsolaInvoice.findById(req.params.invoiceId);
    if (!invoice) return res.status(404).json({ message: 'Factura no encontrada.' });

    const receivedAt = req.body.receivedAt ? new Date(req.body.receivedAt) : new Date();
    if (Number.isNaN(receivedAt.getTime())) return res.status(400).json({ message: 'Fecha de recepción no válida.' });

    invoice.receivedAt = receivedAt;
    invoice.receivedBy = String(req.body.receivedBy || req.user?.username || '').trim();
    if (invoice.invoiceDate) {
      invoice.dispatchDurationMinutes = Math.max(0, Math.round((receivedAt.getTime() - invoice.invoiceDate.getTime()) / 60000));
    }
    await invoice.save();
    return res.status(200).json({ message: 'Recepción registrada.', invoice });
  } catch (error) {
    console.error('[isola-invoices] reception failed', error);
    return res.status(500).json({ message: 'No se pudo registrar la recepción.' });
  }
}

async function addInvoiceNovelty(req, res) {
  try {
    const IsolaInvoice = require('../models/isolaInvoice.model');
    const text = String(req.body.text || '').trim();
    if (!text) return res.status(400).json({ message: 'Escribe la novedad.' });

    const invoice = await IsolaInvoice.findById(req.params.invoiceId);
    if (!invoice) return res.status(404).json({ message: 'Factura no encontrada.' });

    invoice.novelties.unshift({ text, createdBy: String(req.body.createdBy || req.user?.username || '').trim(), createdAt: new Date() });
    await invoice.save();
    return res.status(201).json({ message: 'Novedad registrada.', novelty: invoice.novelties[0], invoice });
  } catch (error) {
    console.error('[isola-invoices] novelty failed', error);
    return res.status(500).json({ message: 'No se pudo registrar la novedad.' });
  }
}

module.exports = { importIsolaInvoices, listIsolaInvoices, registerReception, addInvoiceNovelty };
