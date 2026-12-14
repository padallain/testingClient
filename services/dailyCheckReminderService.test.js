const test = require("node:test");
const assert = require("node:assert/strict");
const { buildDailyCheckReportContent, buildDailyDriverPerformanceContent, formatLocalDateKey, getDateReferenceForLocalDate, getTodayDayRange, getZonedDateParts } = require("./dailyCheckReminderService");

test("El reporte usa las 10:00 y el dia calendario de Caracas aunque el servidor este en UTC", () => {
  const reportTime = new Date("2026-10-26T14:00:00.000Z");
  const range = getTodayDayRange(reportTime);

  assert.equal(getZonedDateParts(reportTime).hour, 10);
  assert.equal(formatLocalDateKey(reportTime), "2026-10-26");
  assert.equal(range.start.toISOString(), "2026-10-26T04:00:00.000Z");
  assert.equal(range.end.toISOString(), "2026-10-27T03:59:59.999Z");
});

test("El rango diario admite una zona horaria explicita", () => {
  const reportTime = new Date("2026-10-26T14:00:00.000Z");
  const range = getTodayDayRange(reportTime, "UTC");

  assert.equal(formatLocalDateKey(reportTime, "UTC"), "2026-10-26");
  assert.equal(range.start.toISOString(), "2026-10-26T00:00:00.000Z");
  assert.equal(range.end.toISOString(), "2026-10-26T23:59:59.999Z");
});

test("La fecha historica del CLI se interpreta como dia local de Caracas", () => {
  const referenceDate = getDateReferenceForLocalDate("2026-11-13");

  assert.equal(formatLocalDateKey(referenceDate), "2026-11-13");
  assert.throws(() => getDateReferenceForLocalDate("2026-02-30"), /no existe/);
  assert.throws(() => getDateReferenceForLocalDate("viernes 13"), /YYYY-MM-DD/);
});

test("El reporte incluye vehiculo, personal y choferes pendientes escapados para HTML", () => {
  const content = buildDailyCheckReportContent([
    { displayName: "Ana <chofer>", status: "reporte ok", reports: [{ placa: "ABC123", modelo: "Camion", anio: 2020, personalTrabajo: "Jose & Luis", destino: "Centro" }] },
    { displayName: "Chofer pendiente", status: "pendiente", reports: [] },
  ]);

  assert.match(content.text, /Vehiculo: ABC123 - Camion 2020/);
  assert.match(content.text, /Personal\/ayudante: Jose & Luis/);
  assert.match(content.text, /Sin chequeo registrado para este dia/);
  assert.match(content.html, /Ana &lt;chofer&gt;/);
  assert.match(content.html, /Jose &amp; Luis/);
});

test("El reporte de rendimiento del chofer incluye los datos correctos", () => {
  const content = buildDailyCheckReportContent([
    { displayName: "Rendimiento OK", status: "reporte ok", reports: [{ placa: "ABC123", modelo: "Camion", anio: 2020, personalTrabajo: "Jose & Luis", destino: "Centro", rendimiento: "10km/l" }] },
    { displayName: "Chofer sin rendimiento", status: "pendiente", reports: [] },
  ]);

  assert.match(content.text, /Vehiculo: ABC123 - Camion 2020/);
  assert.match(content.text, /Personal\/ayudante: Jose & Luis/);
  assert.match(content.text, /Sin chequeo registrado para este dia/);
  assert.match(content.html, /Rendimiento OK/);
});

test("El rendimiento diario incluye rutas, clientes, marcacion y kilos por chofer", () => {
  const performance = buildDailyDriverPerformanceContent([
    { displayName: "Ana <Perez>", assignedRoutes: 2, completedRoutes: 1, assignedStops: 10, markedStops: 8, markedRate: 80, totalKg: 1250.5 },
  ]);

  assert.match(performance.text, /Rutas asignadas: 2/);
  assert.match(performance.text, /Rutas completadas: 1/);
  assert.match(performance.text, /Clientes marcados: 8/);
  assert.match(performance.text, /Marcacion: 80%/);
  assert.match(performance.text, /1250\.5 kg/);
  assert.match(performance.html, /Ana &lt;Perez&gt;/);
  assert.match(performance.html, /80%/);
});