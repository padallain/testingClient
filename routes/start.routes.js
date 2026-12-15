const express = require('express');
const { register, login, getSession, logout, requestPasswordResetCode, verifyPasswordResetCode, resetPasswordWithCode, listUsersForAdmin, listReporterUsersForAdmin, approveUserByAdmin, updateUserRoleByAdmin, updateUserPasswordByAdmin, authMiddleware, requireAdminRole } = require('../controllers/auth.controllers');
const { makeRoute, authorizeDriverId, authorizeDriverRoute, getDriverCurrentRoute, getDriverRouteById, listRouteAssignments, listRouteDispatchStatuses, getRouteDispatchStatusDetail, getDriverPerformanceAnalytics, updateRouteAssignment, deleteRouteAssignment, updateStopDispatchStatus, addStopToDriverRoute, removeStopFromDriverRoute, reoptimizeDriverRoute, previewDriverRouteCustomization, customizeDriverRoute, resetDriverRoute, updateMissingClientResolution, createDispatchIssueReport, updateDispatchIssueReport, deleteDispatchIssueReport, listDispatchIssueReports, getRouteDispatchIssueSummary, exportRouteAsGpx } = require('../controllers/routing.controllers');
const { registerClient, countClients, getClient, getClientBranches, deleteClient, createClientLocationReport, listClientLocationReports, deleteClientLocationReport, cleanupDuplicateMainBranches } = require('../controllers/client.controllers');
const { createDailyCheck, getDailyCheckById, getDailyChecksByPlaca, getRecentDailyChecks, getDailyFuelConsumption, updateDailyCheck, deleteDailyCheck } = require('../controllers/dailyCheck.controllers');
const {
  createFuelReport,
  getDailyFuelConsumptionFromReports,
  getFuelSecurityOverview,
  getFuelConsumptionByPlaca,
  listPendingFuelPhotoDeletion,
  approveFuelPhotoDeletion,
} = require('../controllers/fuelReport.controllers');
const { createVehicleMaintenance, listRecentVehicleMaintenance, listUpcomingVehicleMaintenance, getVehicleMaintenanceById, getVehicleMaintenanceByPlaca, updateVehicleMaintenance, deleteVehicleMaintenance } = require('../controllers/vehicleMaintenance.controllers');
const { getDispatchPage, getDispatchConfig, calculateDispatch } = require('../controllers/dispatch.controllers');
const { getDespachoPage } = require('../controllers/despacho.controllers');
const { createPickingReport, listRecentPickingReports, getMyDailyPickingSummary, getDailyWarehousePerformance, getPickingSummary, getPickingReportById, getPickingReportByOrderNumber, createPickingErrorReport, updatePickingReport, deletePickingReport } = require('../controllers/picking.controllers');
const {
  sendTestEmailByAdmin,
  sendReminderEmailByAdmin,
  sendTestWhatsAppByAdmin,
  sendReminderWhatsAppByAdmin,
} = require('../controllers/notifications.controllers');
const { sendMissingDailyCheckReminderEmail } = require('../services/dailyCheckReminderService');
const despachoRoutes = require('./despacho.routes');
const addressCorrection = require('../controllers/clientAddressCorrection.controllers');
const multer = require('multer');
const { importIsolaInvoices, listIsolaInvoices, registerReception, addInvoiceNovelty } = require('../controllers/isolaInvoice.controllers');
const router = express.Router();

const isolaPdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, callback) => {
    if (file.mimetype === 'application/pdf') callback(null, true);
    else callback(new Error('Solo se permiten archivos PDF.'));
  },
});

router.use(express.json());

const requireAdminDeleteKey = (req, res, next) => {
  const configuredKey = process.env.ADMIN_DELETE_KEY || '4321';
  const providedKey = req.headers['x-admin-delete-key'];

  if (!configuredKey) {
    return res.status(500).json({ message: 'ADMIN_DELETE_KEY is not configured' });
  }

  if (!providedKey || providedKey !== configuredKey) {
    return res.status(403).json({ message: 'Forbidden' });
  }

  next();
};

const requireWarehouseOrAdminRole = (req, res, next) => {
  const role = String(req.user?.role || '').trim().toLowerCase();

  if (role === 'almacenista' || role === 'admin') {
    next();
    return;
  }

  return res.status(403).json({ message: 'Solo almacen o administracion pueden ejecutar esta accion.' });
};

const requireCronKey = (req, res, next) => {
  const configuredKey = process.env.CRON_SECRET_KEY || process.env.ADMIN_DELETE_KEY || 'cron-secret-key';
  const providedKey = req.headers['x-cron-key'] || req.query.key;

  if (!configuredKey) {
    return res.status(500).json({ message: 'CRON_SECRET_KEY is not configured' });
  }

  if (!providedKey || providedKey !== configuredKey) {
    return res.status(403).json({ message: 'Forbidden: invalid cron secret key.' });
  }

  next();
};

// Auth routes
router.get('/', (req, res) => {
  res.send('You have to log in.');
});

// Auth routes
router.post('/register', register);
router.post('/login', login);
router.get('/session', getSession);
router.post('/logout', logout);
router.post('/recover-password/request-code', requestPasswordResetCode);
router.post('/recover-password/verify-code', verifyPasswordResetCode);
router.post('/recover-password/reset', resetPasswordWithCode);

// Administración de usuarios
router.get('/internal/admin/users', requireAdminRole, listUsersForAdmin);
router.get('/internal/admin/users/reporters', requireAdminRole, listReporterUsersForAdmin);
router.patch('/internal/admin/users/:userId/approval', requireAdminRole, approveUserByAdmin);
router.patch('/internal/admin/users/:userId/role', requireAdminRole, updateUserRoleByAdmin);
router.patch('/internal/admin/users/:userId/password', requireAdminRole, updateUserPasswordByAdmin);
router.post('/internal/admin/users', requireAdminRole, register);
router.post('/internal/admin/notifications/email-test', requireAdminRole, sendTestEmailByAdmin);
router.post('/internal/admin/notifications/reminder-email', requireAdminRole, sendReminderEmailByAdmin);
router.post('/internal/admin/notifications/daily-check-reminder', requireAdminRole, async (req, res) => {
  try {
    const result = await sendMissingDailyCheckReminderEmail();

    if (result.reason === 'db_unavailable') {
      return res.status(503).json({
        message: 'No se pudo consultar la base de datos para enviar el reporte diario.',
        result,
      });
    }

    return res.status(200).json({
      message: result.sent ? 'Recordatorio enviado a administradores.' : 'No hubo choferes pendientes para notificar.',
      result,
    });
  } catch (error) {
    console.error('[daily-check-reminder] Manual trigger failed:', error);
    return res.status(500).json({ message: 'No se pudo ejecutar el recordatorio manual.' });
  }
});
router.post('/internal/cron/morning-reminder', requireCronKey, async (req, res) => {
  try {
    const result = await require('../services/dailyCheckReminderService').sendMorningAdminReminderEmail();

    if (result.reason === 'db_unavailable') {
      return res.status(503).json({
        message: 'No se pudo consultar la base de datos para enviar el recordatorio matutino.',
        result,
      });
    }

    return res.status(200).json({
      message: result.sent ? 'Recordatorio matutino enviado a administradores.' : 'No se envio el recordatorio matutino.',
      result,
    });
  } catch (error) {
    console.error('[cron/morning-reminder] Cron trigger failed:', error);
    return res.status(500).json({ message: 'No se pudo ejecutar el recordatorio matutino desde cron.' });
  }
});
router.post('/internal/cron/daily-check-reminder', requireCronKey, async (req, res) => {
  try {
    const result = await sendMissingDailyCheckReminderEmail();

    if (result.reason === 'db_unavailable') {
      return res.status(503).json({
        message: 'No se pudo consultar la base de datos para enviar el reporte diario.',
        result,
      });
    }

    const failedRecipients = result.results?.filter(item => item.status !== 'sent') || [];
    if (!result.sent || failedRecipients.length) {
      return res.status(502).json({
        message: 'No se pudo enviar el reporte diario a todos los administradores.',
        result,
      });
    }

    return res.status(200).json({
      message: 'Reporte diario enviado a administradores.',
      result,
    });
  } catch (error) {
    console.error('[cron/daily-check-reminder] Cron trigger failed:', error);
    return res.status(500).json({ message: 'No se pudo ejecutar el reporte diario desde cron.' });
  }
});

router.use(authMiddleware);

router.use('/picking-supervision', (req, res, next) => {
  if (!['admin', 'almacenista', 'supervisor_picking'].includes(req.user?.role)) {
    return res.status(403).json({ message: 'Acceso exclusivo de picking.' });
  }
  next();
}, require('./pickingSupervision.routes'));

router.use('/transport-kpis', require('./transport.routes'));
router.use('/dispatch-companies', require('./dispatchCompany.routes'));
router.post('/isola-invoices/import', requireAdminRole, isolaPdfUpload.single('pdf'), importIsolaInvoices);
router.get('/isola-invoices', requireAdminRole, listIsolaInvoices);
router.patch('/isola-invoices/:invoiceId/reception', requireAdminRole, registerReception);
router.post('/isola-invoices/:invoiceId/novelties', requireAdminRole, addInvoiceNovelty);

router.post('/internal/admin/notifications/whatsapp-test', requireAdminRole, sendTestWhatsAppByAdmin);
router.post('/internal/admin/notifications/reminder-whatsapp', requireAdminRole, sendReminderWhatsAppByAdmin);

// Rutas de clientes
router.post('/registerClient', registerClient);
router.get('/countClients', countClients);
router.get('/getClient/:id', getClient);
router.get('/getClient/:id/sedes', getClientBranches);
router.post('/internal/admin/clients/cleanup-duplicate-branches', requireAdminRole, requireAdminDeleteKey, cleanupDuplicateMainBranches);
router.post('/clientLocationReports', addressCorrection.requireDriverOrAdmin, createClientLocationReport);
router.get('/clientLocationReports', addressCorrection.requireDriverOrAdmin, listClientLocationReports);
router.post('/clientLocationReports/:reportId/approve', requireAdminRole, addressCorrection.approveRequest);
router.post('/clientLocationReports/:reportId/reject', requireAdminRole, addressCorrection.rejectRequest);
router.get('/internal/admin/clientLocationReports', requireAdminRole, requireAdminDeleteKey, listClientLocationReports);
router.delete('/internal/admin/clientLocationReports/:reportId', requireAdminRole, requireAdminDeleteKey, deleteClientLocationReport);
router.delete('/internal/admin/deleteClient/:id', requireAdminRole, requireAdminDeleteKey, deleteClient);
 
// Rutas de logística
router.post('/makeRoute', requireAdminRole, makeRoute);
router.post('/makeRoute/preview', requireAdminRole, (req, res) => { req.previewOnly = true; return makeRoute(req, res); });
router.patch('/driver-routes/:routeId/guide', requireAdminRole, makeRoute);
router.get('/driver-routes/:driverId/current', authMiddleware, authorizeDriverId, getDriverCurrentRoute);
router.get('/driver-routes/by-id/:routeId', authMiddleware, authorizeDriverRoute, getDriverRouteById);
router.get('/driver-routes/:routeId/export-gpx', authMiddleware, authorizeDriverRoute, exportRouteAsGpx);
router.get('/driver-routes/:routeId/issues-summary', authMiddleware, authorizeDriverRoute, getRouteDispatchIssueSummary);
router.post('/driver-routes/:routeId/customize/preview', authMiddleware, authorizeDriverRoute, previewDriverRouteCustomization);
router.patch('/driver-routes/:routeId/customize', authMiddleware, authorizeDriverRoute, customizeDriverRoute);
router.post('/driver-routes/:routeId/reset', authMiddleware, authorizeDriverRoute, resetDriverRoute);
router.get('/route-dispatch-status', requireAdminRole, listRouteDispatchStatuses);
router.get('/route-dispatch-status/:routeId', authMiddleware, authorizeDriverRoute, getRouteDispatchStatusDetail);
router.get('/driver-performance-analytics', requireAdminRole, getDriverPerformanceAnalytics);
router.get('/internal/admin/routes', requireAdminRole, requireAdminDeleteKey, listRouteAssignments);
router.patch('/internal/admin/routes/:routeId', requireAdminRole, requireAdminDeleteKey, updateRouteAssignment);
router.delete('/internal/admin/routes/:routeId', requireAdminRole, requireAdminDeleteKey, deleteRouteAssignment);
router.patch('/driver-routes/:routeId/stops/:clientId/dispatch', authMiddleware, authorizeDriverRoute, updateStopDispatchStatus);
router.post('/driver-routes/:routeId/stops', authMiddleware, authorizeDriverRoute, addStopToDriverRoute);
router.delete('/driver-routes/:routeId/stops/:clientId', authMiddleware, authorizeDriverRoute, removeStopFromDriverRoute);
router.post('/driver-routes/:routeId/reoptimize', authMiddleware, authorizeDriverRoute, reoptimizeDriverRoute);
router.patch('/driver-routes/:routeId/missing/:clientId/resolve', authMiddleware, authorizeDriverRoute, updateMissingClientResolution);
router.post('/driver-routes/:routeId/stops/:clientId/issues', authMiddleware, authorizeDriverRoute, createDispatchIssueReport);
router.post('/internal/admin/driver-routes/:routeId/stops/:clientId/issues', requireAdminRole, requireAdminDeleteKey, createDispatchIssueReport);
router.get('/internal/admin/dispatchIssueReports', requireAdminRole, requireAdminDeleteKey, listDispatchIssueReports);
router.patch('/internal/admin/dispatchIssueReports/:reportId', requireAdminRole, requireAdminDeleteKey, updateDispatchIssueReport);
router.delete('/internal/admin/dispatchIssueReports/:reportId', requireAdminRole, requireAdminDeleteKey, deleteDispatchIssueReport);
router.post('/dailyCheck', createDailyCheck);
router.get('/dailyCheck', getRecentDailyChecks);
router.get('/fuel-consumption/daily', getDailyFuelConsumption);
router.post('/fuel-reports', createFuelReport);
router.get('/fuel-reports/daily-summary', getDailyFuelConsumptionFromReports);
router.get('/fuel-reports/consumption-by-placa', getFuelConsumptionByPlaca);
router.get('/internal/admin/fuel-reports/security-overview', requireAdminRole, requireAdminDeleteKey, getFuelSecurityOverview);
router.get('/internal/admin/fuel-reports/pending-photo-deletion', requireAdminRole, requireAdminDeleteKey, listPendingFuelPhotoDeletion);
router.post('/internal/admin/fuel-reports/approve-photo-deletion', requireAdminRole, requireAdminDeleteKey, approveFuelPhotoDeletion);
router.get('/internal/admin/fuel-reports/consumption-by-placa', requireAdminRole, requireAdminDeleteKey, getFuelConsumptionByPlaca);
router.get('/dailyCheck/placa/:placa', getDailyChecksByPlaca);
router.get('/dailyCheck/:id', getDailyCheckById);
router.patch('/internal/admin/dailyCheck/:id', requireAdminRole, requireAdminDeleteKey, updateDailyCheck);
router.delete('/internal/admin/dailyCheck/:id', requireAdminRole, requireAdminDeleteKey, deleteDailyCheck);
router.post('/vehicle-maintenance', requireAdminRole, requireAdminDeleteKey, createVehicleMaintenance);
router.get('/vehicle-maintenance', listRecentVehicleMaintenance);
router.get('/vehicle-maintenance/upcoming', listUpcomingVehicleMaintenance);
router.get('/vehicle-maintenance/placa/:placa', getVehicleMaintenanceByPlaca);
router.get('/vehicle-maintenance/:id', getVehicleMaintenanceById);
router.patch('/internal/admin/vehicle-maintenance/:id', requireAdminRole, requireAdminDeleteKey, updateVehicleMaintenance);
router.delete('/internal/admin/vehicle-maintenance/:id', requireAdminRole, requireAdminDeleteKey, deleteVehicleMaintenance);

// Picking operativo
router.get('/picking', (req, res) => {
  res.sendFile(require('path').join(__dirname, '../public/picking.html'));
});
router.post('/picking-reports', requireWarehouseOrAdminRole, createPickingReport);
router.get('/picking-reports/my-daily-summary', requireWarehouseOrAdminRole, getMyDailyPickingSummary);
router.get('/picking-reports/:id', getPickingReportById);
router.get('/internal/admin/picking-reports', requireAdminRole, requireAdminDeleteKey, listRecentPickingReports);
router.patch('/internal/admin/picking-reports/:id', requireAdminRole, requireAdminDeleteKey, updatePickingReport);
router.delete('/internal/admin/picking-reports/:id', requireAdminRole, requireAdminDeleteKey, deletePickingReport);
router.get('/internal/admin/picking-reports/order/:numeroPedido', requireAdminRole, requireAdminDeleteKey, getPickingReportByOrderNumber);
router.post('/internal/admin/picking-reports/order/:numeroPedido/errors', requireAdminRole, requireAdminDeleteKey, createPickingErrorReport);
router.get('/internal/admin/picking-reports/summary', requireAdminRole, requireAdminDeleteKey, getPickingSummary);
router.get('/internal/admin/picking-reports/daily-performance', requireAdminRole, getDailyWarehousePerformance);

// Despacho logístico
router.get('/dispatch', getDispatchPage);
router.get('/dispatch/config', getDispatchConfig);
router.post('/dispatch/calculate', calculateDispatch);
router.get('/despacho', getDespachoPage);
router.use('/api/despacho', despachoRoutes);

module.exports = router;