const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validatePickingDetails, canReleasePhone, canSupervise } = require('./pickingPhone.service');

test('Normaliza el ID y exige zona y metodo de picking', () => {
  assert.deepEqual(validatePickingDetails({ idPicking: ' pk-01 ', zonaPicking: ' Norte ', metodoPicking: 'Por zona' }),
    { idPicking: 'PK-01', zonaPicking: 'Norte', metodoPicking: 'Por zona' });
  assert.throws(() => validatePickingDetails({ idPicking: 'PK-01' }), { status: 400 });
});

test('Solo titular, supervisor o administrador pueden devolver un telefono', () => {
  const assignment = { userId: 'picker-1' };
  assert.equal(canReleasePhone({ id: 'picker-1', role: 'almacenista' }, assignment), true);
  assert.equal(canReleasePhone({ id: 'picker-2', role: 'almacenista' }, assignment), false);
  assert.equal(canReleasePhone({ id: 'sup', role: 'supervisor_picking' }, assignment), true);
  assert.equal(canSupervise({ role: 'chofer' }), false);
});

const express = require('express');
const Phone = require('../models/pickingPhoneAssignment.model');
const PickingReport = require('../models/pickingReport.model');
const User = require('../models/user.model');
const router = require('../routes/pickingSupervision.routes');
const { createPickingReport } = require('../controllers/picking.controllers');
test('Por fecha esta disponible en el catalogo y se acepta al guardar picking', () => {
  const { PICKING_METHODS } = require('./pickingPhone.service');
  assert.ok(PICKING_METHODS.includes('Por fecha'));
  const details = validatePickingDetails({ idPicking: 'PK-FECHA', zonaPicking: 'Norte', metodoPicking: 'Por fecha' });
  const report = new PickingReport({ ...details, responsableId: 'PICKER', numeroPedido: 'PED-FECHA', numeroCajas: 1 });
  assert.equal(report.validateSync(), undefined);
  assert.equal(report.metodoPicking, 'Por fecha');
});
const pickerId = '507f1f77bcf86cd799439011';
const assignmentId = '507f1f77bcf86cd799439012';

async function withApi(action) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: pickerId, username: 'Picker', role: req.headers['x-role'] || 'almacenista' };
    next();
  });
  app.post('/register', createPickingReport);
  app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const request = (path, role = 'almacenista', method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method, headers: { 'Content-Type': 'application/json', 'x-role': role }, body: body ? JSON.stringify(body) : undefined,
  });
  try { await action(request); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

test('API bloquea consulta global y asignacion a pickeadores', async () => {
  await withApi(async request => {
    assert.equal((await request('/reports')).status, 403);
    assert.equal((await request('/phones', 'almacenista', 'POST', {})).status, 403);
  });
});

test('No se registra picking sin telefono y se guarda el equipo asignado', async context => {
  let phone = null;
  context.mock.method(Phone, 'findOne', () => ({ lean: async () => phone }));
  context.mock.method(PickingReport, 'findOne', async () => null);
  context.mock.method(PickingReport, 'create', async value => value);
  const payload = { idPicking: 'PK-1', zonaPicking: 'Norte', metodoPicking: 'Por zona', numeroTelefono: 'FALSO' };
  await withApi(async request => {
    assert.equal((await request('/register', 'almacenista', 'POST', payload)).status, 409);
    phone = { _id: assignmentId, numeroTelefono: '1' };
    const response = await request('/register', 'almacenista', 'POST', payload);
    assert.equal(response.status, 201);
    const result = await response.json();
    assert.equal(result.pickingReport.numeroTelefono, phone.numeroTelefono);
    assert.equal(result.pickingReport.phoneAssignmentId, assignmentId);
    assert.equal(result.pickingReport.responsableId, 'PICKER');
    assert.equal(result.pickingReport.numeroPedido, undefined);
    assert.equal(result.pickingReport.numeroCajas, undefined);
  });
});

test('Indices unicos impiden dos custodias activas por equipo o persona', () => {
  const indexes = Phone.schema.indexes().filter(([, options]) => options.unique);
  assert.equal(indexes.length, 2);
  assert.ok(indexes.every(([, options]) => options.partialFilterExpression.active === true));
});

test('API registra devolucion, rechaza equipo ajeno y doble devolucion', async context => {
  let owner = assignmentId;
  let active = true;
  context.mock.method(Phone, 'findById', () => ({ lean: async () => ({ _id: assignmentId, userId: owner }) }));
  context.mock.method(Phone, 'findOneAndUpdate', async (_query, update) => {
    if (!active) return null;
    active = false;
    assert.equal(update.$set.active, false);
    assert.ok(update.$set.releasedAt instanceof Date);
    assert.equal(update.$set.releasedBy, 'Picker');
    return update.$set;
  });
  await withApi(async request => {
    assert.equal((await request(`/phones/${assignmentId}/release`, 'almacenista', 'PATCH')).status, 403);
    owner = pickerId;
    assert.equal((await request(`/phones/${assignmentId}/release`, 'almacenista', 'PATCH')).status, 200);
    assert.equal((await request(`/phones/${assignmentId}/release`, 'almacenista', 'PATCH')).status, 409);
  });
});

test('API responde conflicto de asignacion sin duplicar custodia', async context => {
  context.mock.method(User, 'findOne', () => ({ lean: async () => ({ _id: pickerId, username: 'Picker' }) }));
  context.mock.method(Phone, 'init', async () => {});
  context.mock.method(Phone, 'create', async () => { throw Object.assign(new Error('duplicate'), { code: 11000 }); });
  await withApi(async request => {
    assert.equal((await request('/phones', 'supervisor_picking', 'POST', { userId: pickerId, numeroTelefono: '1' })).status, 409);
  });
});

test('Administrador y supervisor asignan equipos 1 a 5 y rechazan otros identificadores', async context => {
  context.mock.method(User, 'findOne', () => ({ lean: async () => ({ _id: pickerId, username: 'Picker' }) }));
  context.mock.method(Phone, 'init', async () => {});
  context.mock.method(Phone, 'create', async value => value);
  await withApi(async request => {
    for (const numeroTelefono of ['1', '2', '3', '4', '5']) {
      for (const role of ['admin', 'supervisor_picking']) {
        const response = await request('/phones', role, 'POST', { userId: pickerId, numeroTelefono });
        assert.equal(response.status, 201);
        assert.equal((await response.json()).assignment.numeroTelefono, numeroTelefono);
      }
    }
    for (const numeroTelefono of ['0', '6', '12', '01', '1.0', '04141234567', '']) {
      assert.equal((await request('/phones', 'admin', 'POST', { userId: pickerId, numeroTelefono })).status, 400);
    }
  });
});

test('Supervisor busca literalmente y puede paginar todos los registros', async context => {
  let capturedQuery;
  let capturedSkip;
  context.mock.method(PickingReport, 'find', query => {
    capturedQuery = query;
    return { sort: () => ({ skip: value => {
      capturedSkip = value;
      return { limit: () => ({ lean: async () => [{ _id: assignmentId }] }) };
    } }) };
  });
  context.mock.method(PickingReport, 'countDocuments', async () => 75);
  context.mock.method(PickingReport, 'aggregate', async () => [{ _id: 'Picker', total: 3, bien: 2, conNovedades: 1, pendientes: 0, faltantesAbiertos: 1 }]);
  await withApi(async request => {
    const response = await request('/reports?search=PK.*&page=2', 'supervisor_picking');
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.total, 75);
    assert.deepEqual(result.performance[0], { _id: 'Picker', total: 3, bien: 2, conNovedades: 1, pendientes: 0, faltantesAbiertos: 1 });
    assert.equal(capturedSkip, 50);
    assert.equal(capturedQuery.$or[0].idPicking.$regex, 'PK\\.\\*');
    assert.equal((await request('/reports?from=invalid', 'supervisor_picking')).status, 400);
  });
});

test('Supervisor evalua picking, registra faltantes y cierra su seguimiento', async context => {
  const { normalizeEvaluation, normalizeMissingProduct } = require('./pickingEvaluation.service');
  assert.throws(() => normalizeEvaluation({ estado: 'desconocido' }), { status: 400 });
  assert.throws(() => normalizeMissingProduct({ producto: 'Arroz', cantidad: 0 }), { status: 400 });

  const report = new PickingReport({
    responsableId: 'PICKER', idPicking: 'PK-TRACK', zonaPicking: 'Norte', metodoPicking: 'Por fecha',
  });
  context.mock.method(PickingReport, 'findById', async () => report);
  context.mock.method(PickingReport.prototype, 'save', async function saveReport() { return this; });

  await withApi(async request => {
    let response = await request(`/reports/${report._id}/evaluation`, 'supervisor_picking', 'PATCH', {
      estado: 'bien', estadoPicking: 'ya_cargado', observacion: 'Zona ordenada',
    });
    assert.equal(response.status, 200);
    assert.equal(report.evaluacion.estado, 'bien');
    assert.equal(report.evaluacion.evaluadoPor, 'Picker');
    assert.equal(report.estadoPicking, 'ya_cargado');
    assert.equal(report.estadoPickingActualizadoPor, 'Picker');

    response = await request(`/reports/${report._id}/missing-products`, 'supervisor_picking', 'POST', {
      producto: 'Arroz', cantidad: 2, observacion: 'Faltaron unidades en ubicacion A3',
    });
    assert.equal(response.status, 201);
    const missingProduct = report.productosFaltantes[0];
    assert.equal(report.evaluacion.estado, 'con_novedades');
    assert.equal(missingProduct.reportadoPor, 'Picker');

    response = await request(`/reports/${report._id}/evaluation`, 'supervisor_picking', 'PATCH', { estado: 'bien', estadoPicking: 'parcialmente_cargado' });
    assert.equal(response.status, 409);

    response = await request(`/reports/${report._id}/missing-products/${missingProduct._id}`, 'supervisor_picking', 'PATCH', {
      estadoSeguimiento: 'resuelto',
    });
    assert.equal(response.status, 200);
    assert.equal(missingProduct.estadoSeguimiento, 'resuelto');
    assert.equal(missingProduct.resueltoPor, 'Picker');

    response = await request(`/reports/${report._id}/evaluation`, 'supervisor_picking', 'PATCH', { estado: 'bien', estadoPicking: 'sin_hacer' });
    assert.equal(response.status, 200);
    assert.equal(report.evaluacion.estado, 'bien');
    assert.equal(report.estadoPicking, 'sin_hacer');
    assert.equal(report.estadoPickingActualizadoPor, 'Picker');

    response = await request(`/reports/${report._id}/missing-products`, 'almacenista', 'POST', {
      producto: 'Harina', cantidad: 1,
    });
    assert.equal(response.status, 403);
  });
});

test('Usuarios Admin guarda y devuelve el rol supervisor de picking', async context => {
  const User = require('../models/user.model');
  const { updateUserRoleByAdmin, approveUserByAdmin } = require('../controllers/auth.controllers');
  const user = { _id: '507f1f77bcf86cd799439011', username: 'Supervisor', role: 'almacenista', save: async () => {
    assert.ok(User.schema.path('role').enumValues.includes(user.role));
  } };
  context.mock.method(User, 'findById', async () => user);
  let status;
  let result;
  const response = { status: value => { status = value; return response; }, json: value => { result = value; } };
  await updateUserRoleByAdmin({ params: { userId: user._id }, body: { role: 'supervisor_picking' } }, response);
  assert.equal(status, 200);
  assert.equal(result.user.role, 'supervisor_picking');
  await approveUserByAdmin({ params: { userId: user._id }, body: { role: 'supervisor_picking', isApproved: true }, user: { id: 'admin', username: 'Admin' } }, response);
  assert.equal(status, 200);
  assert.equal(result.user.role, 'supervisor_picking');
});

test('Supervisor puede desasignar equipo de otro pickeador y queda registrado', async context => {
  let releaseUpdate;
  context.mock.method(Phone, 'findById', () => ({ lean: async () => ({ _id: assignmentId, userId: '507f1f77bcf86cd799439099', username: 'OtroPicker' }) }));
  context.mock.method(Phone, 'findOneAndUpdate', async (_query, update) => {
    releaseUpdate = update.$set;
    return { _id: assignmentId, ...releaseUpdate };
  });
  await withApi(async request => {
    const response = await request(`/phones/${assignmentId}/release`, 'supervisor_picking', 'PATCH');
    assert.equal(response.status, 200);
    assert.equal(releaseUpdate.active, false);
    assert.ok(releaseUpdate.releasedAt instanceof Date);
    assert.equal(releaseUpdate.releasedBy, 'Picker');
  });
});

test('El modelo admite nuevos pickings sin numero de pedido ni cajas', () => {
  const report = new PickingReport({
    idPicking: 'PK-SIN-PEDIDO',
    zonaPicking: 'Norte',
    metodoPicking: 'Por fecha',
    responsableId: 'PICKER',
  });
  assert.equal(report.validateSync(), undefined);
  assert.equal(report.numeroPedido, undefined);
  assert.equal(report.numeroCajas, undefined);
});