"""Pydantic schemas for FleetPulse API requests and responses."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field, ConfigDict

TimeWindowId = Literal["morning", "afternoon", "evening", "night"]
ForecastModelType = Literal["baseline", "ridge", "forest", "gbdt"]


class StopOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    lat: float
    lng: float
    zone: str
    stopType: str = "stop"
    isHub: bool = False


class RouteOut(BaseModel):
    id: str
    code: str
    name: str
    corridor: str
    color: str
    stopIds: List[str]
    distanceKm: float
    travelDurationMin: int
    roundTripDurationMin: int
    minBuses: int
    maxBuses: int
    baselineBuses: int
    importance: Literal["High", "Medium", "Standard"]
    repositioningMin: int
    description: str
    isActive: bool = True


class BusOut(BaseModel):
    id: str
    registrationNo: str
    capacity: int
    status: str
    depotStopId: Optional[str] = None
    currentRouteId: Optional[str] = None
    currentStopId: Optional[str] = None
    fuelType: str
    isAvailable: bool


class RouteWriteRequest(BaseModel):
    id: Optional[str] = None
    code: str = Field(..., min_length=1, max_length=32)
    name: str = Field(..., min_length=1, max_length=180)
    corridor: Optional[str] = None
    color: str = "#2563EB"
    stopIds: List[str] = Field(..., min_length=2)
    distanceKm: float = Field(..., gt=0)
    travelDurationMin: int = Field(..., ge=1)
    roundTripDurationMin: int = Field(..., ge=2)
    minBuses: int = Field(..., ge=0, le=50)
    maxBuses: int = Field(12, ge=1, le=50)
    baselineBuses: int = Field(..., ge=0, le=50)
    importance: Literal["High", "Medium", "Standard"] = "Medium"
    repositioningMin: int = Field(12, ge=0, le=180)
    description: str = ""


class StopWriteRequest(BaseModel):
    id: Optional[str] = None
    name: str = Field(..., min_length=1, max_length=160)
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)
    zone: str = Field(..., min_length=1, max_length=100)
    stopType: str = "stop"
    isHub: bool = False


class ScenarioConfigIn(BaseModel):
    name: str = "Standard Operations Baseline"
    fleetSize: int = Field(20, ge=0, le=100)
    busCapacity: int = Field(55, ge=15, le=150)
    demandMultiplier: float = Field(1.0, ge=0.1, le=3.0)
    routeDemandMultipliers: Dict[str, float] = Field(default_factory=dict)
    peakSurgeMode: bool = False
    targetDayType: Literal["weekday", "weekend"] = "weekday"
    disabledRouteIds: List[str] = Field(default_factory=list)
    breakdownBusIds: List[str] = Field(default_factory=list)
    closedStopPairs: List[List[str]] = Field(default_factory=list)
    travelTimeIncreasePct: float = Field(0.0, ge=0.0, le=200.0)
    costPerKm: float = Field(48.0, ge=1.0, le=500.0)
    maxRepositionPenalty: float = Field(0.45, ge=0.0, le=5.0)
    modelKey: Optional[ForecastModelType] = None


class SimulationRunRequest(BaseModel):
    scenario: ScenarioConfigIn
    demandIncreasePct: float = Field(0.0, ge=0.0, le=100.0)
    fleetSizeDelta: int = Field(0, ge=-20, le=30)
    breakdownBusIds: List[str] = Field(default_factory=list)
    roadClosureRouteIds: List[str] = Field(default_factory=list)
    travelTimeIncreasePct: float = Field(0.0, ge=0.0, le=200.0)
    selectedRouteDemandMultipliers: Dict[str, float] = Field(default_factory=dict)
    saveScenario: bool = False


class ForecastTrainRequest(BaseModel):
    forceRetrain: bool = True
    targetDayType: Literal["weekday", "weekend"] = "weekday"


class ForecastPredictRequest(BaseModel):
    modelKey: Optional[ForecastModelType] = None
    targetDayType: Literal["weekday", "weekend"] = "weekday"
    routeIds: Optional[List[str]] = None


class PulseGuardAnalyzeRequest(BaseModel):
    scenario: Optional[ScenarioConfigIn] = None
    timeWindow: Optional[TimeWindowId] = None
    routeDemandOverridePct: Dict[str, float] = Field(default_factory=dict)


class CustomEvalRequest(BaseModel):
    scenario: ScenarioConfigIn
    timeWindow: TimeWindowId
    busCounts: Dict[str, int]


class DatasetSourceOut(BaseModel):
    id: int
    key: str
    name: str
    category: str
    sourceName: str
    sourceUrl: Optional[str] = None
    license: str
    isRealData: bool
    isDownloaded: bool
    isActive: bool
    cityScope: str
    recordCount: int
    routeCount: int
    dateRangeStart: Optional[str] = None
    dateRangeEnd: Optional[str] = None
    columns: List[str]
    hasPassengerDemand: bool
    limitations: str
    verificationStatus: str


class ApiHealthOut(BaseModel):
    status: str
    databaseBackend: str
    databaseConnected: bool
    routesCount: int
    stopsCount: int
    busesCount: int
    demandRecordsCount: int
    trainedModelsCount: int
    osrmLiveEnabled: bool
    solverEngine: str
    networkEngine: str
    dataClassification: str
    timestamp: str


class ErrorResponse(BaseModel):
    detail: str
    code: Optional[str] = None
    meta: Optional[Dict[str, Any]] = None
