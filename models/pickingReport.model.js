const mongoose = require('mongoose');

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
    fechaHoraRegistro: { type: Date, default: Date.now, index: true },
  },
  {
    timestamps: true,
  },
);

pickingReportSchema.index({ responsableId: 1, fechaHoraRegistro: -1 });

module.exports = mongoose.model('PickingReport', pickingReportSchema);