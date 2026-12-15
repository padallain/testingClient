const express = require('express');
const mongoose = require('mongoose');
const User = require('../models/user.model');
const PickingReport = require('../models/pickingReport.model');
const Assignment = require('../models/pickingPhoneAssignment.model');
const { canSupervise, canReleasePhone, PICKING_METHODS } = require('../services/pickingPhone.service');
const router = express.Router();

function supervisor(req, res, next) {
  if (!canSupervise(req.user)) return res.status(403).json({ message: 'Solo supervisor de picking o administrador.' });
  next();
}

function handler(action) {
  return async (req, res) => {
    try { await action(req, res); } catch (error) {
      if (error.code === 11000) return res.status(409).json({ message: 'El telefono o el pickeador ya tiene una asignacion activa.' });
      console.error('[picking-supervision]', error.message);
      res.status(500).json({ message: 'No se pudo completar la operacion de picking.' });
    }
  };
}

router.get('/my-phone', handler(async (req, res) => {
  const assignment = await Assignment.findOne({ userId: req.user.id, active: true }).lean();
  const history = await Assignment.find({ userId: req.user.id }).sort({ assignedAt: -1 }).limit(50).lean();
  res.json({ assignment, history, methods: PICKING_METHODS });
}));

router.get('/phones', supervisor, handler(async (_req, res) => {
  const [assignments, pickers] = await Promise.all([
    Assignment.find().sort({ assignedAt: -1 }).limit(500).lean(),
    User.find({ role: 'almacenista' }).select('username').sort({ username: 1 }).lean(),
  ]);
  res.json({ assignments, pickers });
}));

router.post('/phones', supervisor, handler(async (req, res) => {
  const rawPhone = String(req.body.numeroTelefono || '').trim();
  const numeroTelefono = rawPhone.replace(/[\s()+.-]/g, '');
  if (!/^\d{7,15}$/.test(numeroTelefono) || !mongoose.isValidObjectId(req.body.userId)) {
    return res.status(400).json({ message: 'Indica un telefono de 7 a 15 digitos y el pickeador.' });
  }
  const picker = await User.findOne({ _id: req.body.userId, role: 'almacenista' }).lean();
  if (!picker) return res.status(404).json({ message: 'Pickeador no encontrado.' });
  await Assignment.init();
  const assignment = await Assignment.create({ numeroTelefono, userId: picker._id, username: picker.username,
    assignedBy: req.user.username });
  res.status(201).json({ assignment });
}));

router.patch('/phones/:id/release', handler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Asignacion invalida.' });
  const assignment = await Assignment.findById(req.params.id).lean();
  if (!assignment) return res.status(404).json({ message: 'Asignacion no encontrada.' });
  if (!canReleasePhone(req.user, assignment)) return res.status(403).json({ message: 'No puedes devolver el telefono de otra persona.' });
  const released = await Assignment.findOneAndUpdate({ _id: assignment._id, active: true },
    { $set: { active: false, releasedAt: new Date(), releasedBy: req.user.username } }, { new: true });
  if (!released) return res.status(409).json({ message: 'Este telefono ya fue devuelto.' });
  res.json({ assignment: released });
}));

router.get('/reports', supervisor, handler(async (req, res) => {
  const query = {};
  const search = String(req.query.search || '').trim().slice(0, 100);
  if (search) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.$or = ['idPicking', 'zonaPicking', 'numeroPedido', 'responsableId', 'numeroTelefono', 'metodoPicking']
      .map(field => ({ [field]: { $regex: escaped, $options: 'i' } }));
  }
  if (req.query.from || req.query.to) {
    const from = req.query.from ? new Date(`${req.query.from}T00:00:00Z`) : null;
    const to = req.query.to ? new Date(`${req.query.to}T23:59:59.999Z`) : null;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime())) || (from && to && from > to)) {
      return res.status(400).json({ message: 'Rango de fechas invalido.' });
    }
    query.fechaHoraRegistro = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  }
  const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
  const [reports, total] = await Promise.all([
    PickingReport.find(query).sort({ fechaHoraRegistro: -1 }).skip((page - 1) * 50).limit(50).lean(),
    PickingReport.countDocuments(query),
  ]);
  res.json({ reports, total, page, pageSize: 50 });
}));

module.exports = router;