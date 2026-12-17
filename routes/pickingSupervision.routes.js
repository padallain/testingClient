const express = require('express');
const mongoose = require('mongoose');
const User = require('../models/user.model');
const PickingReport = require('../models/pickingReport.model');
const Assignment = require('../models/pickingPhoneAssignment.model');
const { canSupervise, canReleasePhone, PICKING_METHODS } = require('../services/pickingPhone.service');
const { normalizeEvaluation, normalizeMissingProduct } = require('../services/pickingEvaluation.service');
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
      res.status(error.status || 500).json({ message: error.status ? error.message : 'No se pudo completar la operacion de picking.' });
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
  const numeroTelefono = String(req.body.numeroTelefono ?? '').trim();
  if (!/^[1-5]$/.test(numeroTelefono) || !mongoose.isValidObjectId(req.body.userId)) {
    return res.status(400).json({ message: 'Selecciona un equipo del 1 al 5 y el pickeador.' });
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

router.patch('/reports/:reportId/evaluation', supervisor, handler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.reportId)) return res.status(400).json({ message: 'Picking invalido.' });
  const report = await PickingReport.findById(req.params.reportId);
  if (!report) return res.status(404).json({ message: 'Picking no encontrado.' });
  const evaluation = normalizeEvaluation(req.body);
  const hasPendingProducts = report.productosFaltantes.some(product => product.estadoSeguimiento === 'pendiente');
  if (evaluation.estado === 'bien' && hasPendingProducts) {
    return res.status(409).json({ message: 'Resuelve los productos faltantes antes de evaluar el picking como bien.' });
  }
  report.evaluacion = {
    estado: evaluation.estado,
    observacion: evaluation.observacion,
    evaluadoPor: req.user.username,
    evaluadoEn: new Date(),
  };
  report.estadoPicking = evaluation.estadoPicking;
  report.estadoPickingActualizadoPor = req.user.username;
  report.estadoPickingActualizadoEn = new Date();
  await report.save();
  res.json({ report });
}));

router.post('/reports/:reportId/missing-products', supervisor, handler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.reportId)) return res.status(400).json({ message: 'Picking invalido.' });
  const report = await PickingReport.findById(req.params.reportId);
  if (!report) return res.status(404).json({ message: 'Picking no encontrado.' });
  const missingProduct = normalizeMissingProduct(req.body);
  report.productosFaltantes.push({ ...missingProduct, reportadoPor: req.user.username });
  report.evaluacion = {
    estado: 'con_novedades',
    observacion: report.evaluacion?.observacion || '',
    evaluadoPor: req.user.username,
    evaluadoEn: new Date(),
  };
  await report.save();
  res.status(201).json({ report });
}));

router.patch('/reports/:reportId/missing-products/:productId', supervisor, handler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.reportId) || !mongoose.isValidObjectId(req.params.productId)) {
    return res.status(400).json({ message: 'Picking o producto invalido.' });
  }
  const estadoSeguimiento = String(req.body.estadoSeguimiento || '').trim();
  if (!['pendiente', 'resuelto'].includes(estadoSeguimiento)) {
    return res.status(400).json({ message: 'Selecciona pendiente o resuelto.' });
  }
  const report = await PickingReport.findById(req.params.reportId);
  if (!report) return res.status(404).json({ message: 'Picking no encontrado.' });
  const missingProduct = report.productosFaltantes.id(req.params.productId);
  if (!missingProduct) return res.status(404).json({ message: 'Producto faltante no encontrado.' });
  missingProduct.estadoSeguimiento = estadoSeguimiento;
  missingProduct.resueltoPor = estadoSeguimiento === 'resuelto' ? req.user.username : '';
  missingProduct.resueltoEn = estadoSeguimiento === 'resuelto' ? new Date() : null;
  await report.save();
  res.json({ report });
}));

router.get('/reports', supervisor, handler(async (req, res) => {
  const query = {};
  const search = String(req.query.search || '').trim().slice(0, 100);
  if (search) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.$or = ['idPicking', 'zonaPicking', 'responsableId', 'numeroTelefono', 'metodoPicking']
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
  const [reports, total, performance] = await Promise.all([
    PickingReport.find(query).sort({ fechaHoraRegistro: -1 }).skip((page - 1) * 50).limit(50).lean(),
    PickingReport.countDocuments(query),
    PickingReport.aggregate([
      { $match: query },
      { $group: {
        _id: '$responsableId',
        total: { $sum: 1 },
        bien: { $sum: { $cond: [{ $eq: ['$evaluacion.estado', 'bien'] }, 1, 0] } },
        conNovedades: { $sum: { $cond: [{ $eq: ['$evaluacion.estado', 'con_novedades'] }, 1, 0] } },
        pendientes: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$evaluacion.estado', 'pendiente'] }, 'pendiente'] }, 1, 0] } },
        yaCargado: { $sum: { $cond: [{ $eq: ['$estadoPicking', 'ya_cargado'] }, 1, 0] } },
        parcialmenteCargado: { $sum: { $cond: [{ $eq: ['$estadoPicking', 'parcialmente_cargado'] }, 1, 0] } },
        sinHacer: { $sum: { $cond: [{ $eq: ['$estadoPicking', 'sin_hacer'] }, 1, 0] } },
        faltantesAbiertos: { $sum: { $size: { $filter: {
          input: { $ifNull: ['$productosFaltantes', []] },
          as: 'product',
          cond: { $eq: ['$$product.estadoSeguimiento', 'pendiente'] },
        } } } },
      } },
      { $sort: { conNovedades: -1, bien: -1, total: -1, _id: 1 } },
    ]),
  ]);
  res.json({ reports, total, performance, page, pageSize: 50 });
}));

module.exports = router;