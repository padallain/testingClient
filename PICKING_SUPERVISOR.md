# Supervisor de picking y telefonos

- En Usuarios Admin, crear la cuenta "Supervisor de picking" o cambiar una cuenta existente al rol `supervisor_picking`. El administrador define el correo y la clave; no se crean credenciales predeterminadas.
- El supervisor entra directamente a `/picking-supervision`: puede buscar todos los pickings por ID, zona, metodo, responsable, equipo o fechas, con paginacion de 50 registros.
- En la asignacion, seleccionar un almacenista y el equipo 1, 2, 3, 4 o 5. Los equipos ocupados no se pueden seleccionar. Una persona y un equipo solo pueden tener una custodia activa.
- El pickeador ve su telefono en Registro de Picking y confirma su devolucion al soltarlo. El supervisor tambien puede confirmar la devolucion. Se conservan titular, fechas y responsables.
- No se puede iniciar ni registrar picking sin telefono asignado activo: formulario bloqueado y validacion en el servidor. El numero guardado se toma de la custodia, no del formulario.
- Los nuevos registros requieren ID del picking, zona y metodo (por pedido, zona, lote, ola o fecha), sin pedir numero de pedido ni cajas. Los registros antiguos siguen disponibles sin inventar datos faltantes.
- El ID de picking es el identificador operativo y no se puede repetir.
- En Pickings realizados, el supervisor evalua cada registro como Bien o Con novedades, establece el estado operativo (Ya cargado, Parcialmente cargado o Sin hacer), deja observacion y registra productos faltantes. Se conserva quien evaluo y cuando; cada faltante mantiene responsable y fechas de resolucion. No se puede evaluar como Bien mientras haya faltantes pendientes.
- El resumen por pickeador muestra evaluaciones, estados operativos y faltantes abiertos para facilitar el seguimiento de calidad y cumplimiento.
- Los telefonos se identifican por equipo (1 a 5), no por numero de linea ni telefono personal. Se conserva el campo tecnico `numeroTelefono` para no romper el historial existente. La devolucion registra una confirmacion, no una deteccion fisica del dispositivo.
- El historial de telefonos muestra las 500 custodias mas recientes y el historial propio las 50 mas recientes; los registros se conservan en MongoDB.

Pruebas: `node --test services/pickingPhone.service.test.js` desde `src`. Cubren bloqueo sin telefono, copia del equipo asignado, permisos, conflictos, devoluciones y busqueda paginada.