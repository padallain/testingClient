const test = require("node:test");
const assert = require("node:assert/strict");
const { buildDriverMarkingDeclines } = require("./driverMarkingTrend.service");

test("reports drivers whose marked-client rate fell and includes current unmarked stops", () => {
  const declines = buildDriverMarkingDeclines(
    [{ driverId: "D1", driverName: "Ana", stops: [{ dispatched: true }, { dispatched: true }] }],
    [{ driverId: "D1", driverName: "Ana", routeLabel: "Centro", stops: [
      { clientId: "C1", nombre: "Cliente 1", dispatched: true },
      { clientId: "C2", nombre: "Cliente 2", dispatched: false },
    ] }],
  );

  assert.equal(declines.length, 1);
  assert.equal(declines[0].previousMarkedRate, 100);
  assert.equal(declines[0].currentMarkedRate, 50);
  assert.equal(declines[0].changePoints, -50);
  assert.equal(declines[0].unmarkedStops[0].clientName, "Cliente 2");
});

test("includes a driver who stopped marking all assigned clients", () => {
  const declines = buildDriverMarkingDeclines(
    [{ driverId: "D1", stops: [{ dispatched: true }] }],
    [{ driverId: "D1", stops: [{ dispatched: false }] }],
  );

  assert.equal(declines[0].currentMarkedRate, 0);
  assert.equal(declines[0].changePoints, -100);
});

test("does not report unchanged rates or drivers without assignments in both months", () => {
  const declines = buildDriverMarkingDeclines(
    [
      { driverId: "same", stops: [{ dispatched: true }] },
      { driverId: "no-current-route", stops: [{ dispatched: true }] },
      { driverId: "no-previous-route", stops: [{ dispatched: false }] },
    ],
    [
      { driverId: "same", stops: [{ dispatched: true }] },
      { driverId: "no-previous-route", stops: [{ dispatched: false }] },
    ],
  );

  assert.deepEqual(declines, []);
});