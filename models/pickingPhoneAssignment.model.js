const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  numeroTelefono: { type: String, required: true, trim: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  username: { type: String, required: true },
  assignedBy: { type: String, required: true },
  assignedAt: { type: Date, default: Date.now },
  active: { type: Boolean, default: true },
  releasedAt: { type: Date, default: null },
  releasedBy: { type: String, default: '' },
}, { timestamps: true });

schema.index({ numeroTelefono: 1 }, { unique: true, partialFilterExpression: { active: true } });
schema.index({ userId: 1 }, { unique: true, partialFilterExpression: { active: true } });
schema.index({ assignedAt: -1 });

module.exports = mongoose.model('PickingPhoneAssignment', schema);