# Supervisor de picking y telefonos

- En Usuarios Admin, crear la cuenta "Supervisor de picking" o cambiar una cuenta existente al rol `supervisor_picking`. El administrador define el correo y la clave; no se crean credenciales predeterminadas.
- El supervisor entra directamente a `/picking-supervision`: puede buscar todos los pickings por ID, pedido, zona, metodo, responsable, telefono o fechas, con paginacion de 50 registros.
- En Custodia de telefonos, seleccionar un almacenista y registrar el numero del telefono entregado. Una persona y un telefono solo pueden tener una custodia activa.
- El pickeador ve su telefono en Registro de Picking y confirma su devolucion al soltarlo. El supervisor tambien puede confirmar la devolucion. Se conservan titular, fechas y responsables.
- No se puede iniciar ni registrar picking sin telefono asignado activo: formulario bloqueado y validacion en el servidor. El numero guardado se toma de la custodia, no del formulario.
- Los nuevos registros requieren ID del picking, zona y metodo (por pedido, zona, lote u ola). Los registros antiguos siguen disponibles sin inventar sus datos faltantes.
- El ID de picking es un identificador operativo; se mantiene la regla existente de no repetir numero de pedido.
- Se interpreta numero de telefono como la linea del dispositivo asignado, no el telefono personal. La devolucion registra una confirmacion, no una deteccion fisica del dispositivo.
- El historial de telefonos muestra las 500 custodias mas recientes y el historial propio las 50 mas recientes; los registros se conservan en MongoDB.

Pruebas: `node --test services/pickingPhone.service.test.js` desde `src`. Cubren bloqueo sin telefono, copia del equipo asignado, permisos, conflictos, devoluciones y busqueda paginada.