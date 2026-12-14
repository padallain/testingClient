const mongoose = require('mongoose');

const itemSchema = new mongoose.Schema({
  sku: { type: String, default: '', trim: true },
  description: { type: String, default: '', trim: true },
  quantity: { type: Number, default: 0, min: 0 },
  unit: { type: String, default: '', trim: true },
  unitPrice: { type: Number, default: 0, min: 0 },
  netAmount: { type: Number, default: 0, min: 0 },
}, { _id: false });

const noveltySchema = new mongoose.Schema({
  text: { type: String, required: true, trim: true },
  createdBy: { type: String, default: '', trim: true },
  createdAt: { type: Date, default: Date.now },
}, { _id: true });

const isolaInvoiceSchema = new mongoose.Schema({
  sourceHash: { type: String, required: true, trim: true, index: true },
  sourceFile: { type: String, default: '', trim: true },
  pageNumber: { type: Number, required: true, min: 1 },
  invoiceDate: { type: Date, required: true, index: true },
  noteNumber: { type: String, default: '', trim: true, index: true },
  orderNumber: { type: String, required: true, trim: true, index: true },
  customerName: { type: String, default: '', trim: true },
  customerRif: { type: String, default: '', trim: true, index: true },
  phone: { type: String, default: '', trim: true },
  address: { type: String, default: '', trim: true },
  deliveryAddress: { type: String, default: '', trim: true },
  seller: { type: String, default: '', trim: true },
  zoneCode: { type: String, default: '', trim: true },
  routeNumber: { type: String, default: '', trim: true },
  paymentTerms: { type: String, default: '', trim: true },
  totalBultos: { type: Number, default: 0, min: 0 },
  netAmount: { type: Number, default: 0, min: 0 },
  items: { type: [itemSchema], default: [] },
  routeId: { type: mongoose.Schema.Types.ObjectId, ref: 'RouteAssignment', default: null, index: true },
  routeLabel: { type: String, default: '', trim: true },
  associationStatus: { type: String, enum: ['associated', 'client-not-found', 'route-not-found', 'manual'], default: 'manual', index: true },
  extractionWarnings: { type: [String], default: [] },
  receivedAt: { type: Date, default: null, index: true },
  receivedBy: { type: String, default: '', trim: true },
  dispatchDurationMinutes: { type: Number, default: null, min: 0 },
  novelties: { type: [noveltySchema], default: [] },
  dispatchedAt: { type: Date, default: null, index: true },
  dispatchDay: { type: String, default: '', trim: true, index: true },
}, { timestamps: true });

isolaInvoiceSchema.index({ sourceHash: 1, orderNumber: 1 }, { unique: true });

module.exports = mongoose.model('IsolaInvoice', isolaInvoiceSchema);
