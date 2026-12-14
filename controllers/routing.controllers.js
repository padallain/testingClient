const Client = require("../models/client.model");
const RouteAssignment = require("../models/routeAssignment.model");
const TransportTrip = require("../models/transportTrip.model");
const { normalizeLoadGuide } = require("../services/loadGuideService");
const { loadDispatchCompanies } = require("../services/dispatchCompany.service");
const { routeStopIdentity, normalizeRouteStops, normalizeDriverRoute } = require('../services/routeStopIdentity.service');
const { canAccessDriverRoute } = require('../services/driverRouteAccess.service');
const DispatchIssueReport = require("../models/dispatchIssueReport.model");
const {
  buildMissingClients,
  buildOptimizedRoute,
  buildRouteOptions,
  buildRouteArtifacts,
  buildRouteLabel,
  calculateRouteDistance,
  normalizeRequestedStops,
  normalizeWeight,
} = require("../services/routePlanning.service");
const {
  hasInvalidDispatchIssueItems,
  normalizeDispatchIssueItems,
} = require("../services/dispatchIssue.service");
const {
  buildRouteDispatchStatusSummary,
  buildRouteDispatchTotals,
  calculateRouteStatus,
} = require("../services/routeStatus.service");
const { buildDriverMarkingDeclines } = require("../services/driverMarkingTrend.service");

const routeStopKey = routeStopIdentity;
const resolveRouteStopKey = (stops, rawStop) => {
  if (rawStop.stopKey && stops.has(rawStop.stopKey)) return rawStop.stopKey;
  const matches = [...stops].filter(([, stop]) => stop.clientId === rawStop.clientId
    && (!Object.prototype.hasOwnProperty.call(rawStop, 'sucursal') || (stop.sucursal || '') === (rawStop.sucursal || '')));
  return matches.length === 1 ? matches[0][0] : null;
};

const mapStopsForArtifacts = (stops) => (Array.isArray(stops)
  ? stops.map((stop) => ({
      id: stop.clientId,
      sucursal: stop.sucursal || '',
      nombre: stop.nombre,
      weight: stop.weight,
      location: stop.location,
    }))
  : []);

const buildAssignmentStops = (routeStops) => routeStops.map((client, index) => ({
  order: index + 1,
  clientId: client.id,
  sucursal: client.sucursal || '',
  nombre: client.nombre,
  weight: Number(client.weight) || 0,
  location: client.location,
  googleMapsLink: client.googleMapsLink,
  dispatched: false,
  dispatchedAt: null,
  receivedAt: null,
  receivedBy: '',
}));

async function orderStopsFromPriority(stops, priority, recalculate = false) {
  if (!priority) return stops;
  const byKey = new Map(stops.map(stop => [routeStopKey(stop), stop]));
  const key = resolveRouteStopKey(byKey, priority);
  const anchor = byKey.get(key);
  if (!anchor) { const error = new Error('La sede prioritaria no pertenece a la ruta.'); error.statusCode = 400; throw error; }
  if (!recalculate && routeStopKey(stops[0]) === key) return stops;
  const orderedFromAnchor = [anchor, ...stops.filter(stop => routeStopKey(stop) !== key)];
  const options = await buildRouteOptions(mapStopsForArtifacts(orderedFromAnchor), {
    anchorClientId: anchor.clientId, anchorSucursal: anchor.sucursal || '',
    anchorStopKey: anchor.sucursal ? `${anchor.clientId}|${anchor.sucursal}` : anchor.clientId,
  });
  const option = options.find(item => item.type === 'closest') || options[0];
  if (!option || option.route.length !== stops.length) { const error = new Error('No se pudo organizar toda la ruta desde la prioridad.'); error.statusCode = 400; throw error; }
  return option.route.map((stop, index) => ({ ...byKey.get(routeStopKey(stop)), order: index + 1 }));
}

const mergeStopProgress = (stops, progressSourceStops) => {
  const progressByClientId = new Map(
    (Array.isArray(progressSourceStops) ? progressSourceStops : []).map((stop) => [
      routeStopKey(stop),
      {
        dispatched: Boolean(stop?.dispatched),
        dispatchedAt: stop?.dispatchedAt || null,
      },
    ]),
  );

  return stops.map((stop, index) => {
    const progress = progressByClientId.get(routeStopKey(stop));

    return {
      ...stop,
      order: index + 1,
      dispatched: progress ? progress.dispatched : Boolean(stop?.dispatched),
      dispatchedAt: progress ? progress.dispatchedAt : stop?.dispatchedAt || null,
      receivedAt: progress ? progress.receivedAt : stop?.receivedAt || null,
      receivedBy: progress ? progress.receivedBy : stop?.receivedBy || '',
    };
  });
};

const buildRecommendedStopsFromAssignment = async (assignment) => {
  const currentStops = normalizeRouteStops(assignment?.stops, assignment?.loadGuide?.orders);

  if (currentStops.length === 0) {
    return [];
  }

  const optimizedRoute = await buildOptimizedRoute(currentStops.map((stop) => ({
    id: stop.clientId,
    sucursal: stop.sucursal || '',
    nombre: stop.nombre,
    weight: stop.weight,
    location: stop.location,
  })));

  if (optimizedRoute.length === 0) {
    return [];
  }

  const stopsByClientId = new Map(currentStops.map((stop) => [routeStopKey(stop), stop]));

  return optimizedRoute.map((client, index) => {
    const existingStop = stopsByClientId.get(routeStopKey(client));

    return {
      ...existingStop,
      order: index + 1,
      clientId: client.id,
      nombre: client.nombre,
      weight: Number(client.weight) || 0,
      location: client.location,
      googleMapsLink: existingStop?.googleMapsLink
        || `https://www.google.com/maps?q=${client.location.latitude},${client.location.longitude}`,
    };
  });
};

const applyRouteArtifactsToAssignment = async (assignment, stops) => {
  stops = normalizeRouteStops(stops, assignment.loadGuide?.orders);
  const normalizedStops = mapStopsForArtifacts(stops);
  const { googleMapsRouteLinks, openRouteLink } = buildRouteArtifacts(normalizedStops);
  const totalDistanceKm = await calculateRouteDistance(normalizedStops);

  assignment.stops = stops.map((stop, index) => ({
    ...stop,
    order: index + 1,
  }));
  assignment.googleMapsRouteLinks = googleMapsRouteLinks;
  assignment.openRouteLink = openRouteLink;
  assignment.totalDistanceKm = totalDistanceKm;
};

const MONTH_QUERY_PATTERN = /^\d{4}-\d{2}$/;
const HIGH_NOVELTY_RATE_THRESHOLD = Number(process.env.HIGH_NOVELTY_RATE_THRESHOLD || 20);

const sumDispatchIssueItemsQuantity = (items) => (Array.isArray(items)
  ? items.reduce((total, item) => total + (Number(item?.quantity) || 0), 0)
  : 0);

const buildIssueSummaryByDriver = (issueReports) => {
  const summary = new Map();

  (Array.isArray(issueReports) ? issueReports : []).forEach((report) => {
    const driverId = String(report?.driverId || "SIN_CHOFER").trim() || "SIN_CHOFER";
    const driverName = String(report?.driverName || "").trim();
    const clientId = String(report?.clientId || "").trim();
    const itemCount = sumDispatchIssueItemsQuantity(report?.items);
    const currentDriver = summary.get(driverId) || {
      driverId,
      driverName: driverName || driverId,
      reportCount: 0,
      itemCount: 0,
      clientIds: new Set(),
      clientReportCounts: new Map(),
    };

    currentDriver.reportCount += 1;
    currentDriver.itemCount += itemCount;

    if (clientId) {
      currentDriver.clientIds.add(clientId);
      currentDriver.clientReportCounts.set(clientId, (currentDriver.clientReportCounts.get(clientId) || 0) + 1);
    }

    if (!currentDriver.driverName && driverName) {
      currentDriver.driverName = driverName;
    }

    summary.set(driverId, currentDriver);
  });

  return summary;
};

const buildDispatchIssueInsightsForStatuses = (routeStatuses, issueReports) => {
  const routeSummaryById = new Map(
    (Array.isArray(routeStatuses) ? routeStatuses : []).map((route) => [String(route?.routeId || ""), route]),
  );
  const routeIssueMap = new Map();
  const clientIssueMap = new Map();
  const driverIssueMap = new Map();

  (Array.isArray(issueReports) ? issueReports : []).forEach((report) => {
    const routeId = String(report?.routeId || "");
    const driverId = String(report?.driverId || "SIN_CHOFER").trim() || "SIN_CHOFER";
    const driverName = String(report?.driverName || "").trim();
    const clientId = String(report?.clientId || "").trim();
    const clientName = String(report?.clientName || "").trim();
    const itemCount = sumDispatchIssueItemsQuantity(report?.items);

    const currentRouteIssue = routeIssueMap.get(routeId) || {
      issueReportCount: 0,
      issueItemCount: 0,
      clientsWithIssues: new Set(),
      lastIssueAt: null,
    };

    currentRouteIssue.issueReportCount += 1;
    currentRouteIssue.issueItemCount += itemCount;

    if (clientId) {
      currentRouteIssue.clientsWithIssues.add(clientId);
    }

    const reportDate = report?.createdAt || null;
    if (!currentRouteIssue.lastIssueAt || new Date(reportDate) > new Date(currentRouteIssue.lastIssueAt)) {
      currentRouteIssue.lastIssueAt = reportDate;
    }

    routeIssueMap.set(routeId, currentRouteIssue);

    const currentClientIssue = clientIssueMap.get(clientId) || {
      clientId,
      clientName: clientName || clientId,
      reportCount: 0,
      itemCount: 0,
      drivers: new Set(),
      lastIssueAt: null,
    };

    currentClientIssue.reportCount += 1;
    currentClientIssue.itemCount += itemCount;
    currentClientIssue.drivers.add(driverId);

    if (!currentClientIssue.lastIssueAt || new Date(reportDate) > new Date(currentClientIssue.lastIssueAt)) {
      currentClientIssue.lastIssueAt = reportDate;
    }

    clientIssueMap.set(clientId, currentClientIssue);

    const currentDriverIssue = driverIssueMap.get(driverId) || {
      driverId,
      driverName: driverName || driverId,
      reportCount: 0,
      itemCount: 0,
      clients: new Set(),
      routeIds: new Set(),
      clientIssueCounts: new Map(),
    };

    currentDriverIssue.reportCount += 1;
    currentDriverIssue.itemCount += itemCount;

    if (clientId) {
      currentDriverIssue.clients.add(clientId);
      currentDriverIssue.clientIssueCounts.set(clientId, (currentDriverIssue.clientIssueCounts.get(clientId) || 0) + 1);
    }

    if (routeId) {
      currentDriverIssue.routeIds.add(routeId);
    }

    if (!currentDriverIssue.driverName && driverName) {
      currentDriverIssue.driverName = driverName;
    }

    driverIssueMap.set(driverId, currentDriverIssue);
  });

  const topClients = Array.from(clientIssueMap.values())
    .map((client) => ({
      clientId: client.clientId,
      clientName: client.clientName,
      reportCount: client.reportCount,
      itemCount: client.itemCount,
      affectedDriversCount: client.drivers.size,
      lastIssueAt: client.lastIssueAt,
    }))
    .sort((leftClient, rightClient) => {
      if (rightClient.reportCount !== leftClient.reportCount) {
        return rightClient.reportCount - leftClient.reportCount;
      }

      return rightClient.itemCount - leftClient.itemCount;
    })
    .slice(0, 12);

  const topDrivers = Array.from(driverIssueMap.values())
    .map((driver) => {
      const assignedClients = Array.from(driver.routeIds).reduce((total, routeId) => {
        const routeSummary = routeSummaryById.get(routeId);
        return total + (Number(routeSummary?.totalClients) || 0);
      }, 0);
      const repeatIssueClientsCount = Array.from(driver.clientIssueCounts.values())
        .filter((count) => count >= 2)
        .length;
      const issueRatePer100Clients = assignedClients > 0
        ? Number(((driver.reportCount / assignedClients) * 100).toFixed(1))
        : 0;
      const highNoveltyIndicator = issueRatePer100Clients >= HIGH_NOVELTY_RATE_THRESHOLD || repeatIssueClientsCount >= 2;

      return {
        driverId: driver.driverId,
        driverName: driver.driverName,
        reportCount: driver.reportCount,
        itemCount: driver.itemCount,
        clientsWithIssuesCount: driver.clients.size,
        repeatIssueClientsCount,
        assignedClients,
        issueRatePer100Clients,
        highNoveltyIndicator,
      };
    })
    .sort((leftDriver, rightDriver) => {
      if (rightDriver.issueRatePer100Clients !== leftDriver.issueRatePer100Clients) {
        return rightDriver.issueRatePer100Clients - leftDriver.issueRatePer100Clients;
      }

      return rightDriver.reportCount - leftDriver.reportCount;
    });

  const overview = {
    totalIssueReports: topDrivers.reduce((total, driver) => total + driver.reportCount, 0),
    totalIssueItems: topDrivers.reduce((total, driver) => total + driver.itemCount, 0),
    driversWithHighNoveltyIndicator: topDrivers.filter((driver) => driver.highNoveltyIndicator).length,
    topClientsCount: topClients.length,
    thresholdPer100Clients: HIGH_NOVELTY_RATE_THRESHOLD,
  };

  const routeIssueStats = new Map(Array.from(routeIssueMap.entries()).map(([routeId, issue]) => [
    routeId,
    {
      issueReportCount: issue.issueReportCount,
      issueItemCount: issue.issueItemCount,
      clientsWithIssuesCount: issue.clientsWithIssues.size,
      lastIssueAt: issue.lastIssueAt,
    },
  ]));

  return {
    routeIssueStats,
    overview,
    topClients,
    topDrivers,
  };
};

const createMonthDateRange = (monthQuery) => {
  const selectedDate = typeof monthQuery === "string" && MONTH_QUERY_PATTERN.test(monthQuery)
    ? new Date(`${monthQuery}-01T00:00:00`)
    : new Date();

  const rangeStart = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
  const rangeEnd = new Date(selectedDate.getFullYear(), selectedDate.getMonth() + 1, 1);

  return {
    selectedMonth: `${rangeStart.getFullYear()}-${String(rangeStart.getMonth() + 1).padStart(2, "0")}`,
    rangeStart,
    rangeEnd,
  };
};

const buildAnalyticsMonthLabel = (date) => date.toLocaleDateString("es-MX", {
  month: "short",
  year: "numeric",
});

const summarizeDriverAnalytics = (routes, issueSummaryByDriver = new Map()) => {
  const driversMap = new Map();

  routes.forEach((route) => {
    const driverId = String(route?.driverId || "SIN_CHOFER").trim() || "SIN_CHOFER";
    const driverName = String(route?.driverName || "").trim();
    const stops = Array.isArray(route?.stops) ? route.stops : [];
    const missingClients = Array.isArray(route?.missingClients) ? route.missingClients : [];
    const unmarkedStops = stops.filter((stop) => !stop?.dispatched);
    const unresolvedMissingClients = missingClients.filter((item) => !item?.resolved);
    const dispatchedCount = stops.filter((stop) => stop?.dispatched).length;
    const resolvedMissingCount = missingClients.filter((item) => item?.resolved).length;
    const assignedUnits = stops.length + missingClients.length;
    const completedUnits = dispatchedCount + resolvedMissingCount;
    const pendingUnits = Math.max(assignedUnits - completedUnits, 0);
    const routeStatus = route?.status || calculateRouteStatus(route);
    const currentDriver = driversMap.get(driverId) || {
      driverId,
      driverName: driverName || driverId,
      routeCount: 0,
      completedRoutes: 0,
      activeRoutes: 0,
      totalKg: 0,
      totalClients: 0,
      dispatchedCount: 0,
      resolvedMissingCount: 0,
      pendingCount: 0,
      totalDistanceKm: 0,
      assignedUnits: 0,
      completedUnits: 0,
      unmarkedStopsCount: 0,
      unresolvedMissingClientsCount: 0,
      unmarkedStops: [],
      unresolvedMissingClients: [],
      lastRouteAt: null,
    };

    currentDriver.routeCount += 1;
    currentDriver.completedRoutes += routeStatus === "completed" ? 1 : 0;
    currentDriver.activeRoutes += routeStatus === "active" ? 1 : 0;
    currentDriver.totalKg += Number(route?.totalWeight) || 0;
    currentDriver.totalClients += Number(route?.uniqueClientCount) || 0;
    currentDriver.dispatchedCount += dispatchedCount;
    currentDriver.resolvedMissingCount += resolvedMissingCount;
    currentDriver.pendingCount += pendingUnits;
    currentDriver.totalDistanceKm += Number(route?.totalDistanceKm) || 0;
    currentDriver.assignedUnits += assignedUnits;
    currentDriver.completedUnits += completedUnits;
    currentDriver.unmarkedStopsCount += unmarkedStops.length;
    currentDriver.unresolvedMissingClientsCount += unresolvedMissingClients.length;
    currentDriver.unmarkedStops.push(...unmarkedStops.map((stop) => ({
      routeId: String(route?._id || ""),
      routeLabel: String(route?.routeLabel || "Ruta sin nombre"),
      clientId: String(stop?.clientId || ""),
      clientName: String(stop?.nombre || stop?.clientId || ""),
    })));
    currentDriver.unresolvedMissingClients.push(...unresolvedMissingClients.map((client) => ({
      routeId: String(route?._id || ""),
      routeLabel: String(route?.routeLabel || "Ruta sin nombre"),
      clientId: String(client?.clientId || ""),
      weight: Number(client?.weight) || 0,
    })));

    const routeDate = route?.updatedAt || route?.createdAt || null;

    if (!currentDriver.lastRouteAt || new Date(routeDate) > new Date(currentDriver.lastRouteAt)) {
      currentDriver.lastRouteAt = routeDate;
    }

    if (!currentDriver.driverName && driverName) {
      currentDriver.driverName = driverName;
    }

    driversMap.set(driverId, currentDriver);
  });

  return [...driversMap.values()]
    .map((driver) => {
      const issueSummary = issueSummaryByDriver.get(driver.driverId) || null;
      const issueReportCount = issueSummary?.reportCount || 0;
      const issueItemCount = issueSummary?.itemCount || 0;
      const clientsWithIssuesCount = issueSummary?.clientIds?.size || 0;
      const repeatIssueClientsCount = issueSummary
        ? Array.from(issueSummary.clientReportCounts.values()).filter((count) => count >= 2).length
        : 0;
      const issueRatePer100Clients = driver.totalClients > 0
        ? Number(((issueReportCount / driver.totalClients) * 100).toFixed(1))
        : 0;
      const repeatIssueClientRate = clientsWithIssuesCount > 0
        ? Math.round((repeatIssueClientsCount / clientsWithIssuesCount) * 100)
        : 0;
      const highNoveltyIndicator = issueRatePer100Clients >= HIGH_NOVELTY_RATE_THRESHOLD || repeatIssueClientsCount >= 2;

      return {
        ...driver,
        totalKg: Number(driver.totalKg.toFixed(2)),
        totalDistanceKm: Number(driver.totalDistanceKm.toFixed(2)),
        clientsNotMarkedCount: driver.unmarkedStopsCount + driver.unresolvedMissingClientsCount,
        assignedRouteClientsCount: driver.dispatchedCount + driver.unmarkedStopsCount,
        markedRouteClientsCount: driver.dispatchedCount,
        markedClientRate: (driver.dispatchedCount + driver.unmarkedStopsCount) > 0
          ? Math.round((driver.dispatchedCount / (driver.dispatchedCount + driver.unmarkedStopsCount)) * 100)
          : 100,
        missingClientsAssignedCount: driver.resolvedMissingCount + driver.unresolvedMissingClientsCount,
        clientSaveRate: (driver.resolvedMissingCount + driver.unresolvedMissingClientsCount) > 0
          ? Math.round((driver.resolvedMissingCount / (driver.resolvedMissingCount + driver.unresolvedMissingClientsCount)) * 100)
          : 100,
        completionRate: driver.routeCount > 0
          ? Math.round((driver.completedRoutes / driver.routeCount) * 100)
          : 0,
        dispatchRate: driver.assignedUnits > 0
          ? Math.round((driver.completedUnits / driver.assignedUnits) * 100)
          : 0,
        avgKgPerRoute: driver.routeCount > 0
          ? Number((driver.totalKg / driver.routeCount).toFixed(2))
          : 0,
        avgClientsPerRoute: driver.routeCount > 0
          ? Number((driver.totalClients / driver.routeCount).toFixed(1))
          : 0,
        avgDistancePerRoute: driver.routeCount > 0
          ? Number((driver.totalDistanceKm / driver.routeCount).toFixed(2))
          : 0,
        issueReportCount,
        issueItemCount,
        clientsWithIssuesCount,
        repeatIssueClientsCount,
        issueRatePer100Clients,
        repeatIssueClientRate,
        highNoveltyIndicator,
        unmarkedStops: driver.unmarkedStops
          .sort((leftStop, rightStop) => String(leftStop.routeLabel).localeCompare(String(rightStop.routeLabel)))
          .slice(0, 8),
        unresolvedMissingClients: driver.unresolvedMissingClients
          .sort((leftClient, rightClient) => String(leftClient.routeLabel).localeCompare(String(rightClient.routeLabel)))
          .slice(0, 8),
      };
    })
    .sort((currentDriver, nextDriver) => {
      if (nextDriver.completedRoutes !== currentDriver.completedRoutes) {
        return nextDriver.completedRoutes - currentDriver.completedRoutes;
      }

      if (nextDriver.totalKg !== currentDriver.totalKg) {
        return nextDriver.totalKg - currentDriver.totalKg;
      }

      return nextDriver.totalClients - currentDriver.totalClients;
    });
};

const buildAnalyticsOverview = (driverAnalytics, totalRoutes) => {
  const totals = driverAnalytics.reduce((accumulator, driver) => ({
    totalKg: accumulator.totalKg + driver.totalKg,
    totalClients: accumulator.totalClients + driver.totalClients,
    completedRoutes: accumulator.completedRoutes + driver.completedRoutes,
    activeRoutes: accumulator.activeRoutes + driver.activeRoutes,
    pendingCount: accumulator.pendingCount + driver.pendingCount,
    assignedUnits: accumulator.assignedUnits + driver.assignedUnits,
    completedUnits: accumulator.completedUnits + driver.completedUnits,
    unmarkedStopsCount: accumulator.unmarkedStopsCount + (driver.unmarkedStopsCount || 0),
    unresolvedMissingClientsCount: accumulator.unresolvedMissingClientsCount + (driver.unresolvedMissingClientsCount || 0),
    totalIssueReports: accumulator.totalIssueReports + (driver.issueReportCount || 0),
    totalIssueItems: accumulator.totalIssueItems + (driver.issueItemCount || 0),
    issueRatePer100Clients: accumulator.issueRatePer100Clients + (driver.issueRatePer100Clients || 0),
    repeatIssueClientsCount: accumulator.repeatIssueClientsCount + (driver.repeatIssueClientsCount || 0),
    clientsWithIssuesCount: accumulator.clientsWithIssuesCount + (driver.clientsWithIssuesCount || 0),
    highNoveltyDrivers: accumulator.highNoveltyDrivers + (driver.highNoveltyIndicator ? 1 : 0),
    driversWithUnmarkedClients: accumulator.driversWithUnmarkedClients + ((driver.unmarkedStopsCount || 0) > 0 ? 1 : 0),
    driversWithUnresolvedMissingClients: accumulator.driversWithUnresolvedMissingClients + ((driver.unresolvedMissingClientsCount || 0) > 0 ? 1 : 0),
  }), {
    totalKg: 0,
    totalClients: 0,
    completedRoutes: 0,
    activeRoutes: 0,
    pendingCount: 0,
    assignedUnits: 0,
    completedUnits: 0,
    unmarkedStopsCount: 0,
    unresolvedMissingClientsCount: 0,
    totalIssueReports: 0,
    totalIssueItems: 0,
    issueRatePer100Clients: 0,
    repeatIssueClientsCount: 0,
    clientsWithIssuesCount: 0,
    highNoveltyDrivers: 0,
    driversWithUnmarkedClients: 0,
    driversWithUnresolvedMissingClients: 0,
  });

  const driversWithAssignedStops = driverAnalytics.filter((driver) => (driver.assignedRouteClientsCount || 0) > 0);
  const lowestMarkedDriver = driversWithAssignedStops.length > 0
    ? [...driversWithAssignedStops].sort((leftDriver, rightDriver) => {
        if ((leftDriver.markedClientRate || 0) !== (rightDriver.markedClientRate || 0)) {
          return (leftDriver.markedClientRate || 0) - (rightDriver.markedClientRate || 0);
        }

        if ((rightDriver.unmarkedStopsCount || 0) !== (leftDriver.unmarkedStopsCount || 0)) {
          return (rightDriver.unmarkedStopsCount || 0) - (leftDriver.unmarkedStopsCount || 0);
        }

        if ((leftDriver.markedRouteClientsCount || 0) !== (rightDriver.markedRouteClientsCount || 0)) {
          return (leftDriver.markedRouteClientsCount || 0) - (rightDriver.markedRouteClientsCount || 0);
        }

        return String(leftDriver.driverName || leftDriver.driverId).localeCompare(String(rightDriver.driverName || rightDriver.driverId));
      })[0]
    : null;

  return {
    drivers: driverAnalytics.length,
    routes: totalRoutes,
    totalKg: Number(totals.totalKg.toFixed(2)),
    totalClients: totals.totalClients,
    completedRoutes: totals.completedRoutes,
    activeRoutes: totals.activeRoutes,
    completionRate: totalRoutes > 0
      ? Math.round((totals.completedRoutes / totalRoutes) * 100)
      : 0,
    dispatchRate: totals.assignedUnits > 0
      ? Math.round((totals.completedUnits / totals.assignedUnits) * 100)
      : 0,
    pendingCount: totals.pendingCount,
    unmarkedStopsCount: totals.unmarkedStopsCount,
    unresolvedMissingClientsCount: totals.unresolvedMissingClientsCount,
    driversWithUnmarkedClients: totals.driversWithUnmarkedClients,
    driversWithUnresolvedMissingClients: totals.driversWithUnresolvedMissingClients,
    lowestMarkedDriver: lowestMarkedDriver
      ? {
          driverId: lowestMarkedDriver.driverId,
          driverName: lowestMarkedDriver.driverName,
          markedRouteClientsCount: lowestMarkedDriver.markedRouteClientsCount,
          unmarkedStopsCount: lowestMarkedDriver.unmarkedStopsCount,
          assignedRouteClientsCount: lowestMarkedDriver.assignedRouteClientsCount,
          markedClientRate: lowestMarkedDriver.markedClientRate,
        }
      : null,
    avgKgPerDriver: driverAnalytics.length > 0
      ? Number((totals.totalKg / driverAnalytics.length).toFixed(2))
      : 0,
    avgClientsPerDriver: driverAnalytics.length > 0
      ? Number((totals.totalClients / driverAnalytics.length).toFixed(1))
      : 0,
    totalIssueReports: totals.totalIssueReports,
    totalIssueItems: totals.totalIssueItems,
    highNoveltyDrivers: totals.highNoveltyDrivers,
    avgIssueRatePer100Clients: driverAnalytics.length > 0
      ? Number((totals.issueRatePer100Clients / driverAnalytics.length).toFixed(1))
      : 0,
    repeatIssueClientRate: totals.clientsWithIssuesCount > 0
      ? Math.round((totals.repeatIssueClientsCount / totals.clientsWithIssuesCount) * 100)
      : 0,
    noveltyThreshold: HIGH_NOVELTY_RATE_THRESHOLD,
  };
};

const buildMonthlyAnalyticsHistory = (routes, selectedMonthStart) => {
  const historyMonths = Array.from({ length: 6 }, (_, index) => {
    const monthDate = new Date(selectedMonthStart.getFullYear(), selectedMonthStart.getMonth() - (5 - index), 1);

    return {
      key: `${monthDate.getFullYear()}-${String(monthDate.getMonth() + 1).padStart(2, "0")}`,
      label: buildAnalyticsMonthLabel(monthDate),
      date: monthDate,
      routes: 0,
      completedRoutes: 0,
      totalKg: 0,
      totalClients: 0,
      activeDrivers: new Set(),
    };
  });

  const historyByMonth = new Map(historyMonths.map((month) => [month.key, month]));

  routes.forEach((route) => {
    const routeDate = route?.createdAt ? new Date(route.createdAt) : null;

    if (!routeDate || Number.isNaN(routeDate.getTime())) {
      return;
    }

    const monthKey = `${routeDate.getFullYear()}-${String(routeDate.getMonth() + 1).padStart(2, "0")}`;
    const monthBucket = historyByMonth.get(monthKey);

    if (!monthBucket) {
      return;
    }

    monthBucket.routes += 1;
    monthBucket.completedRoutes += route?.status === "completed" ? 1 : 0;
    monthBucket.totalKg += Number(route?.totalWeight) || 0;
    monthBucket.totalClients += Number(route?.uniqueClientCount) || 0;
    monthBucket.activeDrivers.add(String(route?.driverId || "SIN_CHOFER"));
  });

  return historyMonths.map((month) => ({
    month: month.key,
    label: month.label,
    routes: month.routes,
    completedRoutes: month.completedRoutes,
    totalKg: Number(month.totalKg.toFixed(2)),
    totalClients: month.totalClients,
    activeDrivers: month.activeDrivers.size,
    completionRate: month.routes > 0
      ? Math.round((month.completedRoutes / month.routes) * 100)
      : 0,
  }));
};

const makeRoute = async (req, res) => {
  try {
    const updatingExistingRoute = Boolean(req.params?.routeId);
    let updatingId = req.params?.routeId;
    let existingAssignment = null;
    if (updatingId) {
      if (!require('mongoose').isValidObjectId(updatingId)) return res.status(400).json({ message: 'Folio de guia invalido.' });
      existingAssignment = await RouteAssignment.findById(updatingId).lean();
      if (!existingAssignment) return res.status(404).json({ message: 'Guia no encontrada.' });
      const trip = await TransportTrip.findOne({ routeId: updatingId }).lean();
      if (existingAssignment.status === 'completed' || trip?.status === 'closed') return res.status(409).json({ message: 'No se puede editar una guia terminada o liquidada.' });
      if (!req.body.updatedAt || new Date(req.body.updatedAt).getTime() !== new Date(existingAssignment.updatedAt).getTime()) {
        return res.status(409).json({ message: 'La guia cambio. Recarga sus datos antes de actualizar.' });
      }
    }
    const { ids, stops, driverId, driverName, routeLabel, routeType, routeComment } = req.body;
    const routeWeight = normalizeWeight(req.body?.routeWeight);
    const anchorClientId = typeof req.body?.anchorClientId === "string" ? req.body.anchorClientId.trim() : null;
    const anchorSucursal = typeof req.body?.anchorSucursal === "string" ? req.body.anchorSucursal.trim() : null;
    const anchorStopKey = typeof req.body?.anchorStopKey === "string" ? req.body.anchorStopKey.trim() : null;
    const { normalizedStops, uniqueStops, duplicateClientIds } = normalizeRequestedStops({ ids, stops });
    const preserveRouteOrder = Boolean(req.body?.preserveRouteOrder) && !anchorClientId && !anchorStopKey;

    if (!Array.isArray(normalizedStops)) {
      return res
        .status(400)
        .json({ message: "Invalid input, expected an array of stops" });
    }

    if (uniqueStops.length === 0) {
      return res.status(400).json({ message: "At least one valid client ID is required" });
    }

    const companyCatalog = req.body.loadGuide ? await loadDispatchCompanies() : {};
    let loadGuide = null;
    try {
      loadGuide = normalizeLoadGuide(req.body.loadGuide, uniqueStops, { ...companyCatalog, requireCompany: true, requireGuideIdentity: true });
    } catch (error) {
      return res.status(400).json({ message: error.message });
    }
    if (loadGuide && !String(driverId || '').trim()) {
      return res.status(400).json({ message: "Ingresa el ID del chofer para guardar la ruta y sus pedidos." });
    }
    if (loadGuide) {
      const matches = new Map();
      for (const guide of loadGuide.subGuides) {
        const match = await RouteAssignment.findOne({ $or: [
          { 'loadGuide.subGuides': { $elemMatch: { companyId: guide.companyId, numberKey: guide.numberKey } } },
          { 'loadGuide.companyId': guide.companyId, 'loadGuide.numberKey': guide.numberKey },
        ] }).lean();
        if (match) matches.set(String(match._id), match);
      }
      if (updatingId && [...matches.keys()].some(id => id !== String(updatingId))) {
        return res.status(409).json({ message: 'Una guia con esa empresa y numero ya pertenece a otra ruta.' });
      }
      if (!updatingId && matches.size > 1) {
        return res.status(409).json({ message: 'Las guias indicadas ya pertenecen a rutas distintas. Edita cada ruta por separado.' });
      }
      if (!updatingId && matches.size === 1) {
        existingAssignment = [...matches.values()][0];
        updatingId = String(existingAssignment._id);
        const trip = await TransportTrip.findOne({ routeId: updatingId }).lean();
        if (existingAssignment.status === 'completed' || trip?.status === 'closed') {
          return res.status(409).json({ message: 'Esta guia ya existe y esta terminada o liquidada; no se puede actualizar.' });
        }
        if (!updatingExistingRoute && Array.isArray(existingAssignment.loadGuide?.subGuides)) {
          const incomingCompanies = new Set(loadGuide.subGuides.map(guide => guide.companyId));
          const preservedGuides = existingAssignment.loadGuide.subGuides.filter(guide => !incomingCompanies.has(guide.companyId));
          if (preservedGuides.length) {
            const mergedGuides = [...preservedGuides, ...loadGuide.subGuides];
            const stopKeys = new Set(uniqueStops.map(stop => JSON.stringify([String(stop.clientId), String(stop.sucursal || '')])));
            for (const stop of existingAssignment.stops || []) {
              const key = JSON.stringify([String(stop.clientId), String(stop.sucursal || '')]);
              if (!stopKeys.has(key)) { uniqueStops.push({ clientId: stop.clientId, sucursal: stop.sucursal || '' }); stopKeys.add(key); }
            }
            try {
              loadGuide = normalizeLoadGuide({ subGuides: mergedGuides }, uniqueStops,
                { ...companyCatalog, requireCompany: true, requireGuideIdentity: true });
            } catch (error) {
              return res.status(409).json({ message: `No se pudo combinar la guia con las listas existentes: ${error.message}` });
            }
          }
        }
      }
    }
    if (updatingId && !loadGuide) return res.status(400).json({ message: 'Incluye los pedidos de la guia que quieres actualizar.' });

    // Query each stop individually so branch clients fetch only the selected sede
    const clientQueryConditions = uniqueStops.map((stop) =>
      stop.sucursal
        ? { id: stop.clientId, sucursal: stop.sucursal }
        : { id: stop.clientId },
    );
    const clients = await Client.find({ $or: clientQueryConditions }).lean();
    if (anchorClientId || anchorStopKey) {
      const priority = clients.find(client => anchorStopKey
        ? (client.sucursal ? `${client.id}|${client.sucursal}` : String(client.id)) === anchorStopKey
        : String(client.id) === anchorClientId && (!anchorSucursal || String(client.sucursal || '') === anchorSucursal));
      if (!priority || !Number.isFinite(Number(priority.location?.latitude)) || !Number.isFinite(Number(priority.location?.longitude))) {
        return res.status(400).json({ message: 'La parada prioritaria no pertenece a la ruta o no tiene coordenadas validas.' });
      }
    }

    // Detect missing stops using (id + sucursal) as the compound key
    const foundStopKeys = new Set(
      clients.map((c) => (c.sucursal ? `${c.id}|${c.sucursal}` : c.id)),
    );
    const notFoundClients = uniqueStops
      .filter((stop) => {
        const key = stop.sucursal ? `${stop.clientId}|${stop.sucursal}` : stop.clientId;
        return !foundStopKeys.has(key);
      })
      .map((stop) => ({
        clientId: stop.sucursal ? `${stop.clientId} (${stop.sucursal})` : stop.clientId,
        resolved: false,
        resolvedAt: null,
      }));
    const notFoundIds = notFoundClients.map((c) => c.clientId);

    // Los clientes inexistentes no se agregan al recorrido ni a la guia.
    const foundUniqueStops = uniqueStops.filter((stop) => {
      const key = stop.sucursal ? `${stop.clientId}|${stop.sucursal}` : stop.clientId;
      return foundStopKeys.has(key);
    });
    uniqueStops.length = 0;
    uniqueStops.push(...foundUniqueStops);

    if (loadGuide) {
      const enrichOrder = order => {
        const client = clients.find((current) => String(current.id) === order.clientId
          && (!order.sucursal || String(current.sucursal || '') === order.sucursal));
        if (!client) return null;
        return { ...order, clientName: client.sucursal ? `${client.nombre} - ${client.sucursal}` : client.nombre };
      };
      loadGuide.orders = loadGuide.orders.map(enrichOrder).filter(Boolean);
      loadGuide.subGuides = loadGuide.subGuides
        .map(guide => ({ ...guide, orders: guide.orders.map(enrichOrder).filter(Boolean) }))
        .filter(guide => guide.orders.length);
      loadGuide.totalAmount = loadGuide.orders.reduce((sum, order) => sum + Math.round(order.total * 100), 0) / 100;
    }
    const uniqueIds = uniqueStops.map((stop) => stop.clientId);
    const explicitRouteOrder = preserveRoute
      ? uniqueStops.map(({ clientId, sucursal }) => {
        const match = clients.find((client) =>
          String(client.id) === String(clientId)
          && (!sucursal || String(client.sucursal || "") === String(sucursal)));

        return match || null;
      }).filter(Boolean)
      : [];
    const routeOptions = await buildRouteOptions(clients, {
      anchorClientId: anchorClientId || undefined,
      anchorSucursal: anchorSucursal || undefined,
      anchorStopKey: anchorStopKey || undefined,
    });

    if (routeOptions.length < 1) {
      return res
        .status(400)
        .json({
          message: "At least one client with valid coordinates is required",
          notFoundIds,
          notFoundClients,
        });
    }

    const normalizedRouteType = String(routeType || "").trim().toLowerCase();
    const recommendedRouteOption = routeOptions[0];
    const baseSelectedRouteOption = routeOptions.find((option) => option.type === normalizedRouteType) || recommendedRouteOption;
    const selectedRouteOption = preserveRouteOrder && explicitRouteOrder.length === uniqueStops.length
      ? {
        ...baseSelectedRouteOption,
        type: normalizedRouteType || baseSelectedRouteOption.type,
        label: baseSelectedRouteOption.label,
        description: baseSelectedRouteOption.description,
        estimatedDistanceKm: baseSelectedRouteOption.estimatedDistanceKm,
        route: explicitRouteOrder.map((client) => ({
          id: client.id,
          nombre: client.nombre,
          weight: Number(client.weight) || 0,
          location: client.location,
          sucursal: client.sucursal || "",
        })),
      }
      : baseSelectedRouteOption;
    const { response, googleMapsRouteLinks, openRouteLink } = buildRouteArtifacts(selectedRouteOption.route);
    const responseRouteOptions = routeOptions.map((option) => {
      const optionArtifacts = buildRouteArtifacts(option.route);

      return {
        type: option.type,
        label: option.label,
        description: option.description,
        estimatedDistanceKm: option.estimatedDistanceKm,
        route: optionArtifacts.response,
        routeNames: optionArtifacts.response.map((client) => client.nombre),
        googleMapsRouteLinks: optionArtifacts.googleMapsRouteLinks,
        openRouteLink: optionArtifacts.openRouteLink,
      };
    });
    const totalWeight = routeWeight;
    const totalDistanceKm = selectedRouteOption.estimatedDistanceKm;
    const uniqueClientCount = uniqueStops.length;
    const normalizedDriverId = String(driverId || "").trim();

    let savedRoute = null;

    if (normalizedDriverId && !req.previewOnly) {
      const assignmentStops = existingAssignment ? mergeStopProgress(buildAssignmentStops(response), existingAssignment.stops) : buildAssignmentStops(response);
      const recommendedArtifacts = buildRouteArtifacts(recommendedRouteOption.route);
      const recommendedAssignmentStops = buildAssignmentStops(recommendedArtifacts.response);
      let assignment = new RouteAssignment({
        ...(existingAssignment ? { _id: existingAssignment._id } : {}),
        driverId: normalizedDriverId,
        driverName: typeof driverName === "string" ? driverName.trim() : "",
        routeLabel: buildRouteLabel({ driverId: normalizedDriverId, requestedLabel: routeLabel }),
        routeComment: typeof routeComment === "string" ? routeComment.trim() : "",
        loadGuide,
        routeType: selectedRouteOption.type,
        routeTypeLabel: selectedRouteOption.label,
        anchorClientId: anchorClientId || '',
        anchorSucursal: anchorSucursal || '',
        anchorStopKey: anchorStopKey || '',
        anchorReason: req.body.anchorReason === 'weight' ? 'weight' : 'priority',
        uniqueClientCount,
        totalWeight,
        totalDistanceKm,
        duplicateClientIds: [...new Set(duplicateClientIds)],
        googleMapsRouteLinks,
        openRouteLink,
        originalTotalDistanceKm: recommendedRouteOption.estimatedDistanceKm,
        originalGoogleMapsRouteLinks: recommendedArtifacts.googleMapsRouteLinks,
        originalOpenRouteLink: recommendedArtifacts.openRouteLink,
        status: notFoundClients.length === 0 && response.every((stop) => stop.dispatched)
          ? "completed"
          : "active",
        stops: assignmentStops,
        originalStops: recommendedAssignmentStops,
        missingClients: notFoundClients,
      });

      assignment.routeLabel = buildRouteLabel({
        routeId: assignment._id,
        driverId: normalizedDriverId,
        requestedLabel: routeLabel,
      });
      if (existingAssignment) assignment.routeLabel = existingAssignment.routeLabel;

      if (loadGuide) {
        assignment.loadGuide = { ...loadGuide, number: loadGuide.number || existingAssignment?.loadGuide?.number || assignment.routeLabel,
          date: existingAssignment?.loadGuide?.date || new Date().toISOString().slice(0, 10) };
      }

      try {
        if (existingAssignment) {
          const updated = assignment.toObject();
          for (const field of ['_id', '__v', 'createdAt', 'updatedAt', 'wasDriverModified', 'driverModifiedAt']) delete updated[field];
          assignment = await RouteAssignment.findOneAndUpdate({ _id: updatingId, status: 'active', updatedAt: existingAssignment.updatedAt },
            { $set: updated }, { new: true, runValidators: true }).lean();
          if (!assignment) return res.status(409).json({ message: 'La guia fue modificada por otra solicitud. Recarga antes de guardar.' });
        } else await assignment.save();
      } catch (error) {
        if (error?.code === 11000) return res.status(409).json({ message: 'Ya existe una guia con ese numero para una de las empresas seleccionadas.' });
        throw error;
      }

      savedRoute = {
        routeId: assignment._id,
        driverId: assignment.driverId,
        driverName: assignment.driverName,
        routeLabel: assignment.routeLabel,
        routeComment: assignment.routeComment,
        loadGuide: assignment.loadGuide,
        routeType: selectedRouteOption.type,
        routeTypeLabel: selectedRouteOption.label,
        totalWeight: assignment.totalWeight,
        totalDistanceKm: assignment.totalDistanceKm,
        status: assignment.status,
        updatedAt: assignment.updatedAt,
        updated: Boolean(existingAssignment),
        anchorClientId: assignment.anchorClientId,
        anchorSucursal: assignment.anchorSucursal,
        anchorStopKey: assignment.anchorStopKey,
        anchorReason: assignment.anchorReason,
      };
    }

    res.status(200).json({
      updated: Boolean(existingAssignment),
      previewOnly: Boolean(req.previewOnly),
      route: response,
      routeNames: response.map((client) => client.nombre),
      routeType: selectedRouteOption.type,
      routeTypeLabel: selectedRouteOption.label,
      routeOptions: responseRouteOptions,
      googleMapsRouteLinks,
      openRouteLink,
      notFoundIds,
      notFoundClients,
      duplicateClientIds: [...new Set(duplicateClientIds)],
      uniqueClientCount,
      totalWeight,
      totalDistanceKm,
      savedRoute,
    });
  } catch (err) {
    console.log("Error al calcular la ruta logística:", err);
    res.status(500).json({ message: "Error calculating route" });
  }
};

const authorizeDriverId = (req, res, next) => {
  if (!req.user) return res.status(401).json({ message: 'Authentication required' });
  if (!canAccessDriverRoute(req.user, req.params.driverId)) {
    return res.status(403).json({ message: 'Solo puedes consultar las rutas asignadas a tu usuario.' });
  }
  return next();
};

const authorizeDriverRoute = async (req, res, next) => {
  if (!req.user) return res.status(401).json({ message: 'Authentication required' });
  if (String(req.user.role || '').trim().toLowerCase() === 'admin') return next();
  if (String(req.user.role || '').trim().toLowerCase() !== 'chofer') {
    return res.status(403).json({ message: 'Solo el chofer asignado puede acceder a esta ruta.' });
  }

  try {
    const assignment = await RouteAssignment.findById(req.params.routeId).select('driverId').lean();
    if (!assignment || !canAccessDriverRoute(req.user, assignment.driverId)) {
      return res.status(404).json({ message: 'Ruta no encontrada.' });
    }
    return next();
  } catch (error) {
    console.error('[driver-route-access] Error validating route ownership:', error);
    return res.status(500).json({ message: 'No se pudo validar el acceso a la ruta.' });
  }
};

const getDriverCurrentRoute = async (req, res) => {
  try {
    const { driverId } = req.params;

    if (!driverId) {
      return res.status(400).json({ message: "Driver ID is required" });
    }

    const normalizedDriverId = String(driverId).trim();
    const activeRoutes = await RouteAssignment.find({ driverId: normalizedDriverId, status: "active" })
      .sort({ createdAt: -1 })
      .lean();

    const latestRoute = activeRoutes[0] || await RouteAssignment.findOne({ driverId: normalizedDriverId })
      .sort({ createdAt: -1 })
      .lean();

    if (!latestRoute) {
      return res.status(404).json({ message: "No route found for this driver" });
    }

    res.status(200).json({
      route: normalizeDriverRoute(latestRoute),
      routes: (activeRoutes.length > 0 ? activeRoutes : [latestRoute]).map(normalizeDriverRoute),
    });
  } catch (err) {
    console.log("Error obteniendo ruta del chofer:", err);
    res.status(500).json({ message: "Error getting driver route" });
  }
};

const getDriverRouteById = async (req, res) => {
  try {
    const { routeId } = req.params;

    if (!routeId) {
      return res.status(400).json({ message: "Route ID is required" });
    }

    const selectedRoute = await RouteAssignment.findById(routeId).lean();

    if (!selectedRoute) {
      return res.status(404).json({ message: "Route not found" });
    }

    const normalizedDriverId = String(selectedRoute.driverId || "").trim();
    const activeRoutes = normalizedDriverId
      ? await RouteAssignment.find({ driverId: normalizedDriverId, status: "active" })
        .sort({ createdAt: -1 })
        .lean()
      : [];

    const hasSelectedRoute = activeRoutes.some((route) => String(route?._id) === String(selectedRoute._id));
    const routes = hasSelectedRoute
      ? activeRoutes
      : [selectedRoute, ...activeRoutes];

    res.status(200).json({
      route: normalizeDriverRoute(selectedRoute),
      routes: routes.map(normalizeDriverRoute),
    });
  } catch (err) {
    console.log("Error obteniendo ruta por ID:", err);
    res.status(500).json({ message: "Error getting route by ID" });
  }
};

const listRouteAssignments = async (_req, res) => {
  try {
    const routes = await RouteAssignment.find()
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json({ routes });
  } catch (err) {
    console.log("Error obteniendo rutas guardadas:", err);
    res.status(500).json({ message: "Error getting saved routes" });
  }
};

const listRouteDispatchStatuses = async (_req, res) => {
  try {
    const routes = await RouteAssignment.find()
      .sort({ status: 1, createdAt: -1 })
      .lean();

    const routeStatuses = routes.map((route) => buildRouteDispatchStatusSummary(route));
    const routeIds = routes.map((route) => route._id);
    const issueReports = routeIds.length > 0
      ? await DispatchIssueReport.find({ routeId: { $in: routeIds } }).lean()
      : [];
    const issueInsights = buildDispatchIssueInsightsForStatuses(routeStatuses, issueReports);
    const enrichedRouteStatuses = routeStatuses.map((route) => {
      const novelty = issueInsights.routeIssueStats.get(String(route.routeId || ""));

      return {
        ...route,
        issueReportCount: novelty?.issueReportCount || 0,
        issueItemCount: novelty?.issueItemCount || 0,
        clientsWithIssuesCount: novelty?.clientsWithIssuesCount || 0,
        lastIssueAt: novelty?.lastIssueAt || null,
      };
    });
    const totals = {
      ...buildRouteDispatchTotals(enrichedRouteStatuses),
      totalIssueReports: issueInsights.overview.totalIssueReports,
      totalIssueItems: issueInsights.overview.totalIssueItems,
      driversWithHighNoveltyIndicator: issueInsights.overview.driversWithHighNoveltyIndicator,
    };

    res.status(200).json({
      routes: enrichedRouteStatuses,
      totals,
      issueInsights: {
        overview: issueInsights.overview,
        topClients: issueInsights.topClients,
        topDrivers: issueInsights.topDrivers,
      },
    });
  } catch (err) {
    console.log("Error obteniendo estatus de despachos:", err);
    res.status(500).json({ message: "Error getting route dispatch statuses" });
  }
};

const getRouteDispatchStatusDetail = async (req, res) => {
  try {
    const { routeId } = req.params;

    if (!routeId) {
      return res.status(400).json({ message: "Route ID is required" });
    }

    const assignment = await RouteAssignment.findById(routeId).lean();

    if (!assignment) {
      return res.status(404).json({ message: "Route not found" });
    }

    const routeSummary = buildRouteDispatchStatusSummary(assignment);
    const issueReports = await DispatchIssueReport.find({ routeId: assignment._id })
      .sort({ createdAt: -1 })
      .lean();
    const issueInsights = buildDispatchIssueInsightsForStatuses([routeSummary], issueReports);
    const routeIssueStats = issueInsights.routeIssueStats.get(String(assignment._id)) || {
      issueReportCount: 0,
      issueItemCount: 0,
      clientsWithIssuesCount: 0,
      lastIssueAt: null,
    };

    res.status(200).json({
      route: {
        ...routeSummary,
        routeType: assignment.routeType || "closest",
        routeTypeLabel: assignment.routeTypeLabel || "Mas cercana",
        totalWeight: Number(assignment.totalWeight) || 0,
        totalDistanceKm: Number(assignment.totalDistanceKm) || 0,
        openRouteLink: assignment.openRouteLink || "",
        googleMapsRouteLinks: Array.isArray(assignment.googleMapsRouteLinks) ? assignment.googleMapsRouteLinks : [],
        wasDriverModified: Boolean(assignment.wasDriverModified),
        driverModifiedAt: assignment.driverModifiedAt || null,
        stops: (Array.isArray(assignment.stops) ? assignment.stops : [])
          .map((stop) => ({
            order: Number(stop?.order) || 0,
            clientId: String(stop?.clientId || ""),
            nombre: String(stop?.nombre || ""),
            weight: Number(stop?.weight) || 0,
            dispatched: Boolean(stop?.dispatched),
            dispatchedAt: stop?.dispatchedAt || null,
            googleMapsLink: String(stop?.googleMapsLink || ""),
          }))
          .sort((currentStop, nextStop) => currentStop.order - nextStop.order),
        missingClients: (Array.isArray(assignment.missingClients) ? assignment.missingClients : []).map((client) => ({
          clientId: String(client?.clientId || ""),
          weight: Number(client?.weight) || 0,
          resolved: Boolean(client?.resolved),
          resolvedAt: client?.resolvedAt || null,
        })),
        issueReportCount: routeIssueStats.issueReportCount,
        issueItemCount: routeIssueStats.issueItemCount,
        clientsWithIssuesCount: routeIssueStats.clientsWithIssuesCount,
        lastIssueAt: routeIssueStats.lastIssueAt,
      },
      reports: issueReports,
    });
  } catch (err) {
    console.log("Error obteniendo detalle de estatus de ruta:", err);
    res.status(500).json({ message: "Error getting route dispatch status detail" });
  }
};

const getDriverPerformanceAnalytics = async (req, res) => {
  try {
    const { selectedMonth, rangeStart, rangeEnd } = createMonthDateRange(req.query?.month);
    const previousMonthStart = new Date(rangeStart.getFullYear(), rangeStart.getMonth() - 1, 1);
    const historyRangeStart = new Date(rangeStart.getFullYear(), rangeStart.getMonth() - 6, 1);

    const routes = await RouteAssignment.find({
      createdAt: {
        $gte: historyRangeStart,
        $lt: rangeEnd,
      },
    })
      .sort({ createdAt: -1 })
      .lean();

    const currentMonthRoutes = routes.filter((route) => {
      const routeDate = route?.createdAt ? new Date(route.createdAt) : null;

      return routeDate && routeDate >= rangeStart && routeDate < rangeEnd;
    });
    const previousMonthRoutes = routes.filter((route) => {
      const routeDate = route?.createdAt ? new Date(route.createdAt) : null;

      return routeDate && routeDate >= previousMonthStart && routeDate < rangeStart;
    });

    const issueReports = await DispatchIssueReport.find({
      createdAt: {
        $gte: rangeStart,
        $lt: rangeEnd,
      },
    }).lean();
    const issueSummaryByDriver = buildIssueSummaryByDriver(issueReports);
    const drivers = summarizeDriverAnalytics(currentMonthRoutes, issueSummaryByDriver);
    const markingDeclines = buildDriverMarkingDeclines(previousMonthRoutes, currentMonthRoutes);
    const overview = buildAnalyticsOverview(drivers, currentMonthRoutes.length);
    const monthlyHistory = buildMonthlyAnalyticsHistory(routes, rangeStart);

    res.status(200).json({
      month: selectedMonth,
      period: {
        start: rangeStart,
        end: rangeEnd,
        label: buildAnalyticsMonthLabel(rangeStart),
      },
      overview,
      drivers,
      markingComparison: {
        previousPeriodLabel: buildAnalyticsMonthLabel(previousMonthStart),
        currentPeriodLabel: buildAnalyticsMonthLabel(rangeStart),
      },
      markingDeclines,
      monthlyHistory,
      topDriver: drivers[0] || null,
    });
  } catch (err) {
    console.log("Error obteniendo analitica de choferes:", err);
    res.status(500).json({ message: "Error getting driver performance analytics" });
  }
};

const updateRouteAssignment = async (req, res) => {
  try {
    const { routeId } = req.params;
    const { driverId, driverName, routeLabel, totalWeight, status } = req.body;

    if (!routeId) {
      return res.status(400).json({ message: "Route ID is required" });
    }

    const assignment = await RouteAssignment.findById(routeId);

    if (!assignment) {
      return res.status(404).json({ message: "Route not found" });
    }

    const normalizedDriverId = String(driverId || "").trim();
    const normalizedDriverName = String(driverName || "").trim();
    const normalizedRouteLabel = String(routeLabel || "").trim();
    const normalizedTotalWeight = normalizeWeight(totalWeight);
    const normalizedStatus = String(status || "").trim().toLowerCase();

    if (!normalizedDriverId || !normalizedRouteLabel) {
      return res.status(400).json({ message: "Driver ID and route label are required" });
    }

    if (!["active", "completed"].includes(normalizedStatus)) {
      return res.status(400).json({ message: "Status must be active or completed" });
    }

    assignment.driverId = normalizedDriverId;
    assignment.driverName = normalizedDriverName;
    assignment.routeLabel = normalizedRouteLabel;
    assignment.totalWeight = normalizedTotalWeight;
    assignment.status = normalizedStatus;

    await assignment.save();

    await DispatchIssueReport.updateMany(
      { routeId: assignment._id },
      {
        $set: {
          routeLabel: assignment.routeLabel,
          driverId: assignment.driverId,
          driverName: assignment.driverName,
        },
      },
    );

    res.status(200).json({
      message: "Route updated successfully",
      route: assignment,
    });
  } catch (err) {
    console.log("Error actualizando ruta guardada:", err);
    res.status(500).json({ message: "Error updating saved route" });
  }
};

const deleteRouteAssignment = async (req, res) => {
  try {
    const { routeId } = req.params;

    if (!routeId) {
      return res.status(400).json({ message: "Route ID is required" });
    }

    const deletedRoute = await RouteAssignment.findByIdAndDelete(routeId);

    if (!deletedRoute) {
      return res.status(404).json({ message: "Route not found" });
    }

    await DispatchIssueReport.deleteMany({ routeId: deletedRoute._id });

    res.status(200).json({
      message: "Route deleted successfully",
      route: deletedRoute,
    });
  } catch (err) {
    console.log("Error eliminando ruta guardada:", err);
    res.status(500).json({ message: "Error deleting saved route" });
  }
};

const updateStopDispatchStatus = async (req, res) => {
  try {
    const { routeId, clientId } = req.params;
    const dispatched = Boolean(req.body?.dispatched);
    const received = req.body?.received;

    const assignment = await RouteAssignment.findById(routeId);

    if (!assignment) {
      return res.status(404).json({ message: "Route not found" });
    }

    assignment.stops = normalizeRouteStops(assignment.stops, assignment.loadGuide?.orders);
    const matches = assignment.stops.filter(item => item.clientId === clientId
      && (!req.body.stopKey || routeStopKey(item) === req.body.stopKey)
      && (!Object.prototype.hasOwnProperty.call(req.body || {}, 'sucursal') || (item.sucursal || '') === String(req.body.sucursal || '').trim()));
    if (matches.length > 1) return res.status(409).json({ message: 'Selecciona la sede del cliente que quieres marcar.' });
    const stop = matches[0];

    if (!stop) {
      return res.status(404).json({ message: "Stop not found in route" });
    }

    stop.dispatched = dispatched;
    stop.dispatchedAt = dispatched ? (stop.dispatchedAt || new Date()) : null;
    if (typeof received === 'boolean') {
      stop.receivedAt = received ? (stop.receivedAt || new Date()) : null;
      stop.receivedBy = received ? String(req.user?.username || '').trim() : '';
    }
    assignment.status = calculateRouteStatus(assignment);
    await assignment.save();

    if (dispatched) {
      const dispatchedAt = stop.dispatchedAt || new Date();
      stop.dispatchedAt = dispatchedAt;
      const dispatchDay = dispatchedAt.toISOString().slice(0, 10);
      await require('../models/isolaInvoice.model').updateMany(
        { routeId: assignment._id, customerRif: { $regex: `^${String(clientId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } },
        { $set: { dispatchedAt, dispatchDay } }
      );
    } else {
      await require('../models/isolaInvoice.model').updateMany(
        { routeId: assignment._id, customerRif: { $regex: `^${String(clientId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } },
        { $set: { dispatchedAt: null, dispatchDay: '' } }
      );
    }

    res.status(200).json({
      message: "Stop updated successfully",
      route: assignment,
    });
  } catch (err) {
    console.log("Error actualizando despacho del cliente:", err);
    res.status(500).json({ message: "Error updating stop dispatch status" });
  }
};

const addStopToDriverRoute = async (req, res) => {
  try {
    const { routeId } = req.params;
    const normalizedClientId = String(req.body?.clientId || req.body?.id || "").trim();
    const hasSucursalField = Object.prototype.hasOwnProperty.call(req.body || {}, "sucursal");
    const normalizedSucursal = hasSucursalField && typeof req.body?.sucursal === "string"
      ? req.body.sucursal.trim()
      : "";
    const requestedPosition = Number(req.body?.position);

    if (!routeId) {
      return res.status(400).json({ message: "Route ID is required" });
    }

    if (!normalizedClientId) {
      return res.status(400).json({ message: "Client ID is required" });
    }

    const assignment = await RouteAssignment.findById(routeId);

    if (!assignment) {
      return res.status(404).json({ message: "Route not found" });
    }

    const currentStops = normalizeRouteStops(assignment.stops, assignment.loadGuide?.orders);

    const clientQuery = hasSucursalField
      ? { id: normalizedClientId, sucursal: normalizedSucursal }
      : { id: normalizedClientId };
    const matchedClients = await Client.find(clientQuery).lean();

    if (matchedClients.length === 0) {
      return res.status(404).json({
        message: `El cliente ${normalizedClientId} no esta en la base de datos.`,
        code: "CLIENT_NOT_FOUND",
      });
    }

    if (!hasSucursalField && matchedClients.length > 1) {
      const branches = matchedClients.map((client) => {
        const branchName = String(client?.sucursal || "").trim();
        const latitude = Number(client?.location?.latitude);
        const longitude = Number(client?.location?.longitude);
        const hasValidCoordinates = Number.isFinite(latitude) && Number.isFinite(longitude);

        return {
          sucursal: branchName,
          label: branchName || "Principal",
          nombre: String(client?.nombre || normalizedClientId).trim(),
          hasValidCoordinates,
        };
      });

      return res.status(409).json({
        message: "This client has multiple branches. Pick one before adding.",
        requiresBranchSelection: true,
        branches,
      });
    }

    const selectedClient = matchedClients[0];
    const selectedKey = routeStopKey({ clientId: normalizedClientId, sucursal: selectedClient.sucursal || '',
      nombre: selectedClient.nombre, location: selectedClient.location });
    const branchOptions = [...new Set((assignment.loadGuide?.orders || []).filter(order => order.clientId === normalizedClientId).map(order => String(order.sucursal || '')))];
    if (branchOptions.length === 1 && currentStops.filter(stop => stop.clientId === normalizedClientId).length === 1) {
      const oldStop = currentStops.find(stop => stop.clientId === normalizedClientId);
      if (!oldStop.sucursal) oldStop.sucursal = branchOptions[0];
    }
    if (currentStops.some(stop => {
      const branch = stop.sucursal || (branchOptions.length === 1 && currentStops.filter(item => item.clientId === normalizedClientId).length === 1 ? branchOptions[0] : '');
      return branch && branch === String(selectedClient.sucursal || '') && stop.clientId === normalizedClientId
        || routeStopKey({ ...stop, sucursal: branch }) === selectedKey;
    })) return res.status(409).json({ message: 'El cliente y esta sede ya estan incluidos en la ruta.' });
    const hasValidCoordinates = Number.isFinite(Number(selectedClient?.location?.latitude))
      && Number.isFinite(Number(selectedClient?.location?.longitude));

    if (!hasValidCoordinates) {
      return res.status(400).json({ message: "The selected client does not have valid coordinates" });
    }

    const displayName = String(selectedClient?.nombre || normalizedClientId).trim();
    const branchSuffix = String(selectedClient?.sucursal || "").trim();
    const nextStop = {
      order: currentStops.length + 1,
      clientId: normalizedClientId,
      sucursal: selectedClient.sucursal || '',
      nombre: branchSuffix ? `${displayName} (${branchSuffix})` : displayName,
      weight: Number(selectedClient?.weight) || 0,
      location: {
        latitude: Number(selectedClient.location.latitude),
        longitude: Number(selectedClient.location.longitude),
      },
      googleMapsLink: `https://www.google.com/maps?q=${selectedClient.location.latitude},${selectedClient.location.longitude}`,
      dispatched: false,
      dispatchedAt: null,
      receivedAt: null,
      receivedBy: '',
    };

    const nextStops = [...currentStops];

    if (Number.isFinite(requestedPosition) && requestedPosition > 0) {
      const clampedPosition = Math.max(1, Math.min(nextStops.length + 1, Math.round(requestedPosition)));
      nextStops.splice(clampedPosition - 1, 0, nextStop);
    } else {
      nextStops.push(nextStop);
    }

    await applyRouteArtifactsToAssignment(assignment, nextStops);
    assignment.uniqueClientCount = assignment.stops.length;
    assignment.wasDriverModified = true;
    assignment.driverModifiedAt = new Date();
    assignment.status = calculateRouteStatus(assignment);
    await assignment.save();

    return res.status(200).json({
      message: "Client added to route successfully",
      route: assignment,
    });
  } catch (err) {
    console.log("Error agregando cliente a ruta del chofer:", err);
    return res.status(500).json({ message: "Error adding client to driver route" });
  }
};

const removeStopFromDriverRoute = async (req, res) => {
  try {
    const { routeId, clientId } = req.params;
    const normalizedClientId = String(clientId || "").trim();

    if (!routeId) {
      return res.status(400).json({ message: "Route ID is required" });
    }

    if (!normalizedClientId) {
      return res.status(400).json({ message: "Client ID is required" });
    }

    const assignment = await RouteAssignment.findById(routeId);

    if (!assignment) {
      return res.status(404).json({ message: "Route not found" });
    }

    const currentStops = normalizeRouteStops(assignment.stops, assignment.loadGuide?.orders);

    if (currentStops.length <= 1) {
      return res.status(400).json({ message: "The route must keep at least one client" });
    }

    const matches = currentStops.filter(stop => String(stop.clientId || '') === normalizedClientId
      && (!req.query?.stopKey || routeStopKey(stop) === req.query.stopKey)
      && (!Object.prototype.hasOwnProperty.call(req.query || {}, 'sucursal') || (stop.sucursal || '') === String(req.query.sucursal || '').trim()));
    if (matches.length > 1) return res.status(409).json({ message: 'Selecciona la sede del cliente que quieres quitar.' });
    const stopExists = matches.length === 1;

    if (!stopExists) {
      return res.status(404).json({ message: "Stop not found in route" });
    }

    const nextStops = currentStops.filter(stop => routeStopKey(stop) !== routeStopKey(matches[0]));

    await applyRouteArtifactsToAssignment(assignment, nextStops);
    assignment.uniqueClientCount = assignment.stops.length;
    assignment.wasDriverModified = true;
    assignment.driverModifiedAt = new Date();
    assignment.status = calculateRouteStatus(assignment);
    await assignment.save();

    return res.status(200).json({
      message: "Client removed from route successfully",
      route: assignment,
    });
  } catch (err) {
    console.log("Error eliminando cliente de ruta del chofer:", err);
    return res.status(500).json({ message: "Error removing client from driver route" });
  }
};

const customizeDriverRoute = async (req, res) => {
  try {
    const { routeId } = req.params;
    const submittedStops = Array.isArray(req.body?.stops) ? req.body.stops : [];

    if (!routeId) {
      return res.status(400).json({ message: "Route ID is required" });
    }

    if (submittedStops.length === 0) {
      return res.status(400).json({ message: "At least one stop is required to update the route" });
    }

    const assignment = await RouteAssignment.findById(routeId);

    if (!assignment) {
      return res.status(404).json({ message: "Route not found" });
    }

    const currentStopsById = new Map(
      normalizeRouteStops(assignment.stops, assignment.loadGuide?.orders).map(stop => [routeStopKey(stop), stop]),
    );
    const nextStops = [];

    for (const rawStop of submittedStops) {
      const clientId = String(rawStop?.clientId || "").trim();
      const key = resolveRouteStopKey(currentStopsById, { ...rawStop, clientId });

      if (!clientId || !currentStopsById.has(key)) {
        return res.status(400).json({ message: `Stop ${clientId || "unknown"} is not part of the assigned route` });
      }

      nextStops.push(currentStopsById.get(key));
      currentStopsById.delete(key);
    }

    if (currentStopsById.size > 0) {
      return res.status(400).json({ message: "The customized route must include all assigned stops" });
    }

    const priorityStops = await orderStopsFromPriority(nextStops, req.body.priorityStop);
    await applyRouteArtifactsToAssignment(assignment, priorityStops);
    if (Object.prototype.hasOwnProperty.call(req.body, 'priorityStop')) {
      const anchor = req.body.priorityStop ? priorityStops[0] : null;
      assignment.anchorClientId = anchor?.clientId || '';
      assignment.anchorSucursal = anchor?.sucursal || '';
      assignment.anchorStopKey = anchor ? (anchor.sucursal ? `${anchor.clientId}|${anchor.sucursal}` : anchor.clientId) : '';
      assignment.anchorReason = 'priority';
    }
    assignment.wasDriverModified = true;
    assignment.driverModifiedAt = new Date();
    assignment.status = calculateRouteStatus(assignment);
    await assignment.save();

    res.status(200).json({
      message: "Route customized successfully",
      route: assignment,
    });
  } catch (err) {
    console.log("Error personalizando ruta del chofer:", err);
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Error customizing driver route' });
  }
};

const reoptimizeDriverRoute = async (req, res) => {
  try {
    const { routeId } = req.params;

    if (!routeId) {
      return res.status(400).json({ message: "Route ID is required" });
    }

    const assignment = await RouteAssignment.findById(routeId);

    if (!assignment) {
      return res.status(404).json({ message: "Route not found" });
    }

    const currentStops = Array.isArray(assignment.stops)
      ? assignment.stops.map((stop) => (stop?.toObject ? stop.toObject() : stop))
      : [];

    if (currentStops.length < 2) {
      return res.status(200).json({
        message: "Route is already optimal for current number of stops",
        route: assignment,
      });
    }

    const optimizedRoute = await buildOptimizedRoute(currentStops.map((stop) => ({
      id: stop.clientId,
      nombre: stop.nombre,
      weight: stop.weight,
      location: stop.location,
    })));

    if (!Array.isArray(optimizedRoute) || optimizedRoute.length !== currentStops.length) {
      return res.status(400).json({
        message: "Could not recalculate an optimized route with the current stops",
      });
    }

    const stopsByClientId = new Map(currentStops.map((stop) => [String(stop.clientId), stop]));
    const optimizedStops = optimizedRoute.map((client, index) => {
      const existingStop = stopsByClientId.get(String(client.id));

      return {
        ...existingStop,
        order: index + 1,
        clientId: String(client.id),
        nombre: existingStop?.nombre || client.nombre,
        weight: Number(existingStop?.weight ?? client.weight) || 0,
        location: existingStop?.location || client.location,
        googleMapsLink: existingStop?.googleMapsLink
          || `https://www.google.com/maps?q=${client.location.latitude},${client.location.longitude}`,
      };
    });

    await applyRouteArtifactsToAssignment(assignment, optimizedStops);
    assignment.uniqueClientCount = assignment.stops.length;
    assignment.routeType = "closest";
    assignment.routeTypeLabel = "Mas cercana";
    assignment.wasDriverModified = true;
    assignment.driverModifiedAt = new Date();
    assignment.originalStops = assignment.stops.map((stop) => (stop?.toObject ? stop.toObject() : stop));
    assignment.originalGoogleMapsRouteLinks = [...assignment.googleMapsRouteLinks];
    assignment.originalOpenRouteLink = assignment.openRouteLink;
    assignment.originalTotalDistanceKm = assignment.totalDistanceKm;
    assignment.status = calculateRouteStatus(assignment);
    await assignment.save();

    return res.status(200).json({
      message: "Route re-optimized successfully",
      route: assignment,
    });
   } catch (err) {
    console.log("Error recalculando ruta optima del chofer:", err);
    return res.status(500).json({ message: "Error re-optimizing driver route" });
  }
};

const previewDriverRouteCustomization = async (req, res) => {
  try {
       const { routeId } = req.params;
    const submittedStops = Array.isArray(req.body?.stops) ? req.body.stops : [];

    if (!routeId) {
      return res.status(400).json({ message: "Route ID is required" });
    }

    if (submittedStops.length === 0) {
      return res.status(400).json({ message: "At least one stop is required to preview the route" });
    }

    const assignment = await RouteAssignment.findById(routeId);

    if (!assignment) {
      return res.status(404).json({ message: "Route not found" });
    }

    const currentStopsById = new Map(
      normalizeRouteStops(assignment.stops, assignment.loadGuide?.orders).map(stop => [routeStopKey(stop), stop]),
    );
    const nextStops = [];

    for (const rawStop of submittedStops) {
      const clientId = String(rawStop?.clientId || "").trim();
      const key = resolveRouteStopKey(currentStopsById, { ...rawStop, clientId });

      if (!clientId || !currentStopsById.has(key)) {
        return res.status(400).json({ message: `Stop ${clientId || "unknown"} is not part of the assigned route` });
      }



      nextStops.push(currentStopsById.get(key));
      currentStopsById.delete(key);
    }

    if (currentStopsById.size > 0) {
      return res.status(400).json({ message: "The customized route must include all assigned stops" });
    }

    const priorityStops = req.body.recalculatePriority === true
      ? await orderStopsFromPriority(nextStops, req.body.priorityStop, true)
      : nextStops;
    const normalizedStops = mapStopsForArtifacts(priorityStops);
    const { googleMapsRouteLinks, openRouteLink } = buildRouteArtifacts(normalizedStops);
    const totalDistanceKm = await calculateRouteDistance(normalizedStops);

    return res.status(200).json({
      message: "Route preview calculated successfully",
      preview: {
        route: priorityStops,
        totalDistanceKm,
        googleMapsRouteLinks,
        openRouteLink,
      },
    });
  } catch (err) {
    console.log("Error previsualizando ruta del chofer:", err);
    return res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Error previewing driver route customization' });
  }
};

const resetDriverRoute = async (req, res) => {
  try {
    const { routeId } = req.params;

    if (!routeId) {
      return res.status(400).json({ message: "Route ID is required" });
    }

    const assignment = await RouteAssignment.findById(routeId);

    if (!assignment) {
      return res.status(404).json({ message: "Route not found" });
    }

    let originalStops = Array.isArray(assignment.originalStops)
      ? assignment.originalStops.map((stop) => (stop.toObject ? stop.toObject() : stop))
      : [];

    if (originalStops.length === 0) {
      originalStops = await buildRecommendedStopsFromAssignment(assignment);

      if (originalStops.length === 0) {
        return res.status(400).json({ message: "This route does not have a recommended version to restore" });
      }

      assignment.originalStops = originalStops;
      assignment.originalGoogleMapsRouteLinks = [];
      assignment.originalOpenRouteLink = "";
      assignment.originalTotalDistanceKm = await calculateRouteDistance(mapStopsForArtifacts(originalStops));
    }

    const restoredStops = mergeStopProgress(originalStops, assignment.stops);
    await applyRouteArtifactsToAssignment(assignment, restoredStops);
    assignment.originalGoogleMapsRouteLinks = assignment.googleMapsRouteLinks;
    assignment.originalOpenRouteLink = assignment.openRouteLink;
    assignment.originalTotalDistanceKm = assignment.totalDistanceKm;
    assignment.routeType = "closest";
    assignment.routeTypeLabel = "Mas cercana";
    assignment.wasDriverModified = false;
    assignment.driverModifiedAt = null;
    assignment.status = calculateRouteStatus(assignment);
    await assignment.save();

    res.status(200).json({
      message: "Route restored successfully",
      route: assignment,
    });
  } catch (err) {
    console.log("Error restaurando ruta del chofer:", err);
    res.status(500).json({ message: "Error restoring driver route" });
  }
};

const updateMissingClientResolution = async (req, res) => {
  try {
    const { routeId, clientId } = req.params;
    const resolved = Boolean(req.body?.resolved);

    const assignment = await RouteAssignment.findById(routeId);

    if (!assignment) {
      return res.status(404).json({ message: "Route not found" });
    }

    const missingClient = assignment.missingClients.find((item) => item.clientId === clientId);

    if (!missingClient) {
      return res.status(404).json({ message: "Missing client not found in route" });
    }

    missingClient.resolved = resolved;
    missingClient.resolvedAt = resolved ? new Date() : null;
    assignment.status = calculateRouteStatus(assignment);
    await assignment.save();

    res.status(200).json({
      message: "Missing client updated successfully",
      route: assignment,
    });
  } catch (err) {
    console.log("Error actualizando cliente no encontrado:", err);
    res.status(500).json({ message: "Error updating missing client" });
  }
};

const createDispatchIssueReport = async (req, res) => {
  try {
    const { routeId, clientId } = req.params;
    const { orderNumber, items, productId, novelty, presentationType, quantity } = req.body;

    const normalizedOrderNumber = String(orderNumber || "").trim();
    const normalizedItems = normalizeDispatchIssueItems(items, { productId, novelty, presentationType, quantity });

    if (!routeId || !clientId || !normalizedOrderNumber || normalizedItems.length === 0) {
      return res.status(400).json({
        message: "Route ID, client ID, order number and at least one product issue are required",
      });
    }

    const hasInvalidItem = hasInvalidDispatchIssueItems(normalizedItems);

    if (hasInvalidItem) {
      return res.status(400).json({
        message: "Each product issue must include product ID, novelty, presentation type caja|unidad and a quantity of at least 1",
      });
    }

    const assignment = await RouteAssignment.findById(routeId);

    if (!assignment) {
      return res.status(404).json({ message: "Route not found" });
    }

    const stop = assignment.stops.find((item) => item.clientId === clientId);

    if (!stop) {
      return res.status(404).json({ message: "Stop not found in route" });
    }

    const report = new DispatchIssueReport({
      routeId: assignment._id,
      routeLabel: assignment.routeLabel,
      driverId: assignment.driverId,
      driverName: assignment.driverName,
      clientId: stop.clientId,
      clientName: stop.nombre,
      stopOrder: stop.order,
      orderNumber: normalizedOrderNumber,
      items: normalizedItems,
    });

    await report.save();

    res.status(201).json({
      message: "Dispatch issue report registered successfully",
      reportId: report._id,
      report,
    });
  } catch (err) {
    console.log("Error registrando novedad de despacho:", err);
    res.status(500).json({ message: "Error registering dispatch issue report" });
  }
};

const updateDispatchIssueReport = async (req, res) => {
  try {
    const { reportId } = req.params;
    const { orderNumber, items, productId, novelty, presentationType, quantity } = req.body;

    if (!reportId) {
      return res.status(400).json({ message: "Report ID is required" });
    }

    const normalizedOrderNumber = String(orderNumber || "").trim();
    const normalizedItems = normalizeDispatchIssueItems(items, { productId, novelty, presentationType, quantity });

    if (!normalizedOrderNumber || normalizedItems.length === 0) {
      return res.status(400).json({
        message: "Order number and at least one product issue are required",
      });
    }

    if (hasInvalidDispatchIssueItems(normalizedItems)) {
      return res.status(400).json({
        message: "Each product issue must include product ID, novelty, presentation type caja|unidad and a quantity of at least 1",
      });
    }

    const report = await DispatchIssueReport.findById(reportId);

    if (!report) {
      return res.status(404).json({ message: "Dispatch issue report not found" });
    }

    report.orderNumber = normalizedOrderNumber;
    report.items = normalizedItems;

    await report.save();

    res.status(200).json({
      message: "Dispatch issue report updated successfully",
      report,
    });
  } catch (err) {
    console.log("Error actualizando novedad de despacho:", err);
    res.status(500).json({ message: "Error updating dispatch issue report" });
  }
};

const deleteDispatchIssueReport = async (req, res) => {
  try {
    const { reportId } = req.params;

    if (!reportId) {
      return res.status(400).json({ message: "Report ID is required" });
    }

    const deletedReport = await DispatchIssueReport.findByIdAndDelete(reportId);

    if (!deletedReport) {
      return res.status(404).json({ message: "Dispatch issue report not found" });
    }

    res.status(200).json({
      message: "Dispatch issue report deleted successfully",
      report: deletedReport,
    });
  } catch (err) {
    console.log("Error eliminando novedad de despacho:", err);
    res.status(500).json({ message: "Error deleting dispatch issue report" });
  }
};

const listDispatchIssueReports = async (_req, res) => {
  try {
    const reports = await DispatchIssueReport.find()
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json({ reports });
  } catch (err) {
    console.log("Error obteniendo novedades de despacho:", err);
    res.status(500).json({ message: "Error getting dispatch issue reports" });
  }
};

const getRouteDispatchIssueSummary = async (req, res) => {
  try {
    const { routeId } = req.params;

    if (!routeId) {
      return res.status(400).json({ message: "Route ID is required" });
    }

    const assignment = await RouteAssignment.findById(routeId).lean();

    if (!assignment) {
      return res.status(404).json({ message: "Route not found" });
    }

    const reports = await DispatchIssueReport.find({ routeId: assignment._id })
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json({
      route: {
        routeId: assignment._id,
        routeLabel: assignment.routeLabel,
        driverId: assignment.driverId,
        driverName: assignment.driverName,
        status: assignment.status,
        uniqueClientCount: assignment.uniqueClientCount,
        totalWeight: assignment.totalWeight,
      },
      reports,
    });
  } catch (err) {
    console.log("Error obteniendo resumen de novedades por ruta:", err);
    res.status(500).json({ message: "Error getting route dispatch issue summary" });
  }
};

const escapeXml = (value) => String(value || "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/\"/g, "&quot;")
  .replace(/'/g, "&apos;");

const exportRouteAsGpx = async (req, res) => {
  try {
    const { routeId } = req.params;

    if (!routeId) {
      return res.status(400).json({ message: "Route ID is required" });
    }

    const route = await RouteAssignment.findById(routeId).lean();

    if (!route) {
      return res.status(404).json({ message: "Route not found" });
    }

    const orderedStops = (Array.isArray(route.stops) ? route.stops : [])
      .filter((stop) => Number.isFinite(Number(stop?.location?.latitude)) && Number.isFinite(Number(stop?.location?.longitude)))
      .sort((leftStop, rightStop) => (Number(leftStop?.order) || 0) - (Number(rightStop?.order) || 0));

    if (orderedStops.length === 0) {
      return res.status(400).json({ message: "Route has no valid georeferenced stops" });
    }

    const routeName = route.routeLabel || `RUTA-${String(route._id)}`;
    const routeDescription = `Ruta oficial backend de ${route.driverName || route.driverId || "chofer"}`;
    const waypointPoints = orderedStops
      .map((stop) => `\n  <wpt lat="${Number(stop.location.latitude).toFixed(6)}" lon="${Number(stop.location.longitude).toFixed(6)}"><name>${escapeXml(`${stop.order}. ${stop.nombre || stop.clientId}`)}</name></wpt>`)
      .join("");
    const routePoints = orderedStops
      .map((stop) => `\n      <rtept lat="${Number(stop.location.latitude).toFixed(6)}" lon="${Number(stop.location.longitude).toFixed(6)}"><name>${escapeXml(`${stop.order}. ${stop.nombre || stop.clientId}`)}</name></rtept>`)
      .join("");

    const gpxContent = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="makeroute-backend" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escapeXml(routeName)}</name>
    <desc>${escapeXml(routeDescription)}</desc>
    <time>${new Date().toISOString()}</time>
  </metadata>${waypointPoints}
  <rte>
    <name>${escapeXml(routeName)}</name>
    <desc>${escapeXml(routeDescription)}</desc>${routePoints}
  </rte>
</gpx>`;

    const fileName = `${String(routeName).replace(/[^a-zA-Z0-9-_]/g, "_") || "ruta"}.gpx`;

    res.setHeader("Content-Type", "application/gpx+xml; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    res.status(200).send(gpxContent);
  } catch (err) {
    console.log("Error exportando ruta GPX:", err);
    res.status(500).json({ message: "Error exporting route as GPX" });
  }
};

module.exports = {
  makeRoute,
  authorizeDriverId,
  authorizeDriverRoute,
  getDriverCurrentRoute,
  getDriverRouteById,
  listRouteAssignments,
  listRouteDispatchStatuses,
  getRouteDispatchStatusDetail,
  getDriverPerformanceAnalytics,
  updateRouteAssignment,
  deleteRouteAssignment,
  updateStopDispatchStatus,
  addStopToDriverRoute,
  removeStopFromDriverRoute,
  reoptimizeDriverRoute,
  previewDriverRouteCustomization,
  customizeDriverRoute,
  resetDriverRoute,
  updateMissingClientResolution,
  createDispatchIssueReport,
  updateDispatchIssueReport,
  deleteDispatchIssueReport,
  listDispatchIssueReports,
  getRouteDispatchIssueSummary,
  exportRouteAsGpx,
};
