const mongoose = require('mongoose');

const missingProductSchema = new mongoose.Schema({
  producto: { type: String, required: true, trim: true },
  cantidad: { type: Number, required: true, min: 1, validate: Number.isInteger },
  observacion: { type: String, default: '', trim: true },
  estadoSeguimiento: { type: String, enum: ['pendiente', 'resuelto'], default: 'pendiente' },
  reportadoPor: { type: String, required: true, trim: true },
  reportadoEn: { type: Date, default: Date.now },
  resueltoPor: { type: String, default: '', trim: true },
  resueltoEn: { type: Date, default: null },
}, { timestamps: false });

const pickingReportSchema = new mongoose.Schema(
  {
    responsableId: { type: String, required: true, trim: true, index: true },
    numeroPedido: { type: String, default: undefined, trim: true, index: true },
    numeroCajas: { type: Number, default: undefined, min: 1 },
    idPicking: { type: String, trim: true, index: true },
    zonaPicking: { type: String, trim: true, index: true },
    metodoPicking: { type: String, enum: ['Por pedido', 'Por zona', 'Por lote', 'Por ola', 'Por fecha'] },
    numeroTelefono: { type: String, trim: true },
    phoneAssignmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'PickingPhoneAssignment' },
    evaluacion: {
      estado: { type: String, enum: ['pendiente', 'bien', 'con_novedades'], default: 'pendiente' },
      observacion: { type: String, default: '', trim: true },
      evaluadoPor: { type: String, default: '', trim: true },
      evaluadoEn: { type: Date, default: null },
    },
    estadoPicking: { type: String, enum: ['ya_cargado', 'parcialmente_cargado', 'sin_hacer'], default: undefined, index: true },
    estadoPickingActualizadoPor: { type: String, default: '', trim: true },
    estadoPickingActualizadoEn: { type: Date, default: null },
    productosFaltantes: { type: [missingProductSchema], default: [] },
    fechaHoraRegistro: { type: Date, default: Date.now, index: true },
  },
  {
    timestamps: true,
  },
);

pickingReportSchema.index({ responsableId: 1, fechaHoraRegistro: -1 });

module.exports = mongoose.model('PickingReport', pickingReportSchema);