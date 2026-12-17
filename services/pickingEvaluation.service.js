const EVALUATION_STATES = ['bien', 'con_novedades'];
const PICKING_STATES = ['ya_cargado', 'parcialmente_cargado', 'sin_hacer'];

function normalizeEvaluation(body = {}) {
  const estado = String(body.estado || '').trim();
  const estadoPicking = String(body.estadoPicking || '').trim();
  const observacion = String(body.observacion || '').trim();
  if (!EVALUATION_STATES.includes(estado)) {
    throw Object.assign(new Error('Selecciona si el picking esta bien o tiene novedades.'), { status: 400 });
  }
  if (!PICKING_STATES.includes(estadoPicking)) {
    throw Object.assign(new Error('Selecciona el estado operativo del picking.'), { status: 400 });
  }
  if (observacion.length > 1000) {
    throw Object.assign(new Error('La observacion no puede superar 1000 caracteres.'), { status: 400 });
  }
  return { estado, estadoPicking, observacion };
}

function normalizeMissingProduct(body = {}) {
  const producto = String(body.producto || '').trim();
  const cantidad = Number(body.cantidad);
  const observacion = String(body.observacion || '').trim();
  if (!producto || producto.length > 160) {
    throw Object.assign(new Error('Indica el producto faltante (maximo 160 caracteres).'), { status: 400 });
  }
  if (!Number.isInteger(cantidad) || cantidad < 1) {
    throw Object.assign(new Error('La cantidad faltante debe ser un entero mayor que cero.'), { status: 400 });
  }
  if (observacion.length > 1000) {
    throw Object.assign(new Error('La observacion no puede superar 1000 caracteres.'), { status: 400 });
  }
  return { producto, cantidad, observacion };
}

module.exports = { EVALUATION_STATES, PICKING_STATES, normalizeEvaluation, normalizeMissingProduct };