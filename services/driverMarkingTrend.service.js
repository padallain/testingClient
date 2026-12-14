function summarizeDriverMarking(routes) {
  const drivers = new Map();

  routes.forEach((route) => {
    const driverId = String(route?.driverId || "SIN_CHOFER").trim() || "SIN_CHOFER";
    const driverName = String(route?.driverName || "").trim();
    const stops = Array.isArray(route?.stops) ? route.stops : [];
    const driver = drivers.get(driverId) || {
      driverId,
      driverName: driverName || driverId,
      assignedCount: 0,
      markedCount: 0,
      unmarkedStops: [],
    };

    driver.assignedCount += stops.length;
    driver.markedCount += stops.filter((stop) => stop?.dispatched).length;
    driver.unmarkedStops.push(...stops.filter((stop) => !stop?.dispatched).map((stop) => ({
      routeLabel: String(route?.routeLabel || "Ruta sin nombre"),
      clientId: String(stop?.clientId || ""),
      clientName: String(stop?.nombre || stop?.clientId || "Cliente sin nombre"),
    })));

    if (!driver.driverName && driverName) {
      driver.driverName = driverName;
    }

    drivers.set(driverId, driver);
  });

  return drivers;
}

function buildDriverMarkingDeclines(previousRoutes, currentRoutes) {
  const previousDrivers = summarizeDriverMarking(previousRoutes);
  const currentDrivers = summarizeDriverMarking(currentRoutes);

  return [...currentDrivers.values()]
    .map((current) => {
      const previous = previousDrivers.get(current.driverId);

      if (!previous || previous.assignedCount === 0 || current.assignedCount === 0) {
        return null;
      }

      const previousMarkedRate = Math.round((previous.markedCount / previous.assignedCount) * 100);
      const currentMarkedRate = Math.round((current.markedCount / current.assignedCount) * 100);
      const changePoints = currentMarkedRate - previousMarkedRate;

      if (changePoints >= 0) {
        return null;
      }

      return {
        driverId: current.driverId,
        driverName: current.driverName,
        previousAssignedCount: previous.assignedCount,
        previousMarkedCount: previous.markedCount,
        previousMarkedRate,
        currentAssignedCount: current.assignedCount,
        currentMarkedCount: current.markedCount,
        currentMarkedRate,
        changePoints,
        unmarkedStops: current.unmarkedStops.slice(0, 8),
      };
    })
    .filter(Boolean)
    .sort((left, right) => left.changePoints - right.changePoints
      || left.currentMarkedRate - right.currentMarkedRate
      || left.driverName.localeCompare(right.driverName));
}

module.exports = { buildDriverMarkingDeclines };