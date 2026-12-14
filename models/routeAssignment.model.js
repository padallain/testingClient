const mongoose = require('mongoose');

const routeStopSchema = new mongoose.Schema(
  {
    order: { type: Number, required: true },
    clientId: { type: String, required: true, trim: true },
    sucursal: { type: String, default: '', trim: true },
    nombre: { type: String, required: true, trim: true },
    weight: { type: Number, default: 0, min: 0 },
    location: {
      latitude: { type: Number, required: true },
      longitude: { type: Number, required: true },
    },
    googleMapsLink: { type: String, required: true },
    dispatched: { type: Boolean, default: false },
    dispatchedAt: { type: Date, default: null },
    receivedAt: { type: Date, default: null },
    receivedBy: { type: String, default: '', trim: true },
  },
  { _id: false },
);

const missingClientSchema = new mongoose.Schema(
  {
    clientId: { type: String, required: true, trim: true },
    weight: { type: Number, default: 0, min: 0 },
    resolved: { type: Boolean, default: false },
    resolvedAt: { type: Date, default: null },
  },
  { _id: false },
);

const routeAssignmentSchema = new mongoose.Schema(
  {
    driverId: { type: String, required: true, trim: true, index: true },
    driverName: { type: String, default: '', trim: true },
    routeLabel: { type: String, required: true, trim: true },
    routeComment: { type: String, default: '', trim: true },
    loadGuide: { type: mongoose.Schema.Types.Mixed, default: null },
    routeType: { type: String, default: 'closest', trim: true },
    routeTypeLabel: { type: String, default: 'Mas cercana', trim: true },
    anchorClientId: { type: String, default: '', trim: true },
    anchorSucursal: { type: String, default: '', trim: true },
    anchorStopKey: { type: String, default: '', trim: true },
    anchorReason: { type: String, enum: ['priority', 'weight'], default: 'priority' },
    uniqueClientCount: { type: Number, required: true, min: 0 },
    totalWeight: { type: Number, required: true, min: 0 },
    totalDistanceKm: { type: Number, default: 0, min: 0 },
    duplicateClientIds: { type: [String], default: [] },
    googleMapsRouteLinks: { type: [String], default: [] },
    openRouteLink: { type: String, default: '' },
    originalTotalDistanceKm: { type: Number, default: 0, min: 0 },
    originalGoogleMapsRouteLinks: { type: [String], default: [] },
    originalOpenRouteLink: { type: String, default: '' },
    status: {
      type: String,
      enum: ['active', 'completed'],
      default: 'active',
      index: true,
    },
    stops: { type: [routeStopSchema], default: [] },
    originalStops: { type: [routeStopSchema], default: [] },
    missingClients: { type: [missingClientSchema], default: [] },
    wasDriverModified: { type: Boolean, default: false },
    driverModifiedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
  },
);

routeAssignmentSchema.index(
  { 'loadGuide.subGuides.companyId': 1, 'loadGuide.subGuides.numberKey': 1 },
  { unique: true, partialFilterExpression: { 'loadGuide.subGuides.companyId': { $type: 'string' }, 'loadGuide.subGuides.numberKey': { $type: 'string' } } },
);

module.exports = mongoose.model('RouteAssignment', routeAssignmentSchema);