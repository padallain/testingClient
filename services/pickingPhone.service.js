const PICKING_METHODS = ['Por pedido', 'Por zona', 'Por lote', 'Por ola', 'Por fecha'];
const SUPERVISOR_ROLE = 'supervisor_picking';

function canSupervise(user) {
  return ['admin', SUPERVISOR_ROLE].includes(user?.role);
}

function validatePickingDetails(body) {
  const idPicking = String(body.idPicking || '').trim().toUpperCase();
  const zonaPicking = String(body.zonaPicking || '').trim();
  const metodoPicking = String(body.metodoPicking || '').trim();
  if (!idPicking || !zonaPicking || !PICKING_METHODS.includes(metodoPicking)) {
    throw Object.assign(new Error('Indica ID del picking, zona y un metodo valido.'), { status: 400 });
  }
  return { idPicking, zonaPicking, metodoPicking };
}

function canReleasePhone(user, assignment) {
  return canSupervise(user) || String(user?.id || user?._id) === String(assignment.userId);
}

module.exports = { PICKING_METHODS, SUPERVISOR_ROLE, canSupervise, validatePickingDetails, canReleasePhone };