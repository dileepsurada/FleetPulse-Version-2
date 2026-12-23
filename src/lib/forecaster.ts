import { BUS_ROUTES, TIME_WINDOWS } from '../data/networkData';
import {
  BusRoute,
  DemandRecord,
  ForecastModelType,
  ForecastOutput,
  ForecastPoint,
  ModelMetrics,
  TimeWindowId,
} from '../types/transit';

function computeMetrics(
  model: ForecastModelType,
  label: string,
  actuals: number[],
  preds: number[],
  trainSamples: number
): ModelMetrics {
  const n = actuals.length;
  if (n === 0) {
    return { model, label, mae: 0, rmse: 0, mape: 0, testSamples: 0, trainSamples };
  }
  let absSum = 0;
  let sqSum = 0;
  let pctSum = 0;
  let pctCount = 0;
  for (let i = 0; i < n; i++) {
    const err = preds[i] - actuals[i];
    absSum += Math.abs(err);
    sqSum += err * err;
    if (actuals[i] > 10) {
      pctSum += Math.abs(err) / actuals[i];
      pctCount++;
    }
  }
  return {
    model,
    label,
    mae: Number((absSum / n).toFixed(1)),
    rmse: Number(Math.sqrt(sqSum / n).toFixed(1)),
    mape: Number(((pctCount > 0 ? pctSum / pctCount : 0) * 100).toFixed(1)),
    testSamples: n,
    trainSamples,
  };
}

// Solve linear system A * x = b using Gaussian elimination with partial pivoting
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row;
    }
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const diag = Math.abs(M[col][col]) < 1e-10 ? 1e-10 : M[col][col];
    for (let row = col + 1; row < n; row++) {
      const factor = M[row][col] / diag;
      for (let j = col; j <= n; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];
    for (let j = i + 1; j < n; j++) {
      sum -= M[i][j] * x[j];
    }
    const diag = Math.abs(M[i][i]) < 1e-10 ? 1e-10 : M[i][i];
    x[i] = sum / diag;
  }
  return x;
}

function fitRidge(X: number[][], y: number[], lambda = 0.8): number[] {
  const m = X.length;
  const p = X[0].length;
  const XtX: number[][] = Array.from({ length: p }, () => new Array(p).fill(0));
  const Xty: number[] = new Array(p).fill(0);
  for (let i = 0; i < m; i++) {
    const xi = X[i];
    const yi = y[i];
    for (let j = 0; j < p; j++) {
      Xty[j] += xi[j] * yi;
      for (let k = j; k < p; k++) {
        XtX[j][k] += xi[j] * xi[k];
      }
    }
  }
  for (let j = 0; j < p; j++) {
    for (let k = 0; k < j; k++) {
      XtX[j][k] = XtX[k][j];
    }
    if (j > 0) XtX[j][j] += lambda; // do not penalize intercept
  }
  return solveLinearSystem(XtX, Xty);
}

function buildGroupStats(records: DemandRecord[]): {
  groupMean: Map<string, number>;
  routeWinMean: Map<string, number>;
  globalMean: number;
} {
  const sums = new Map<string, { sum: number; count: number }>();
  const rwSums = new Map<string, { sum: number; count: number }>();
  let totalSum = 0;
  for (const r of records) {
    const k = `${r.routeId}|${r.timeWindow}|${r.isWeekend ? 'WE' : 'WD'}`;
    const cur = sums.get(k) ?? { sum: 0, count: 0 };
    cur.sum += r.passengerCount;
    cur.count += 1;
    sums.set(k, cur);

    const rw = `${r.routeId}|${r.timeWindow}`;
    const curRw = rwSums.get(rw) ?? { sum: 0, count: 0 };
    curRw.sum += r.passengerCount;
    curRw.count += 1;
    rwSums.set(rw, curRw);

    totalSum += r.passengerCount;
  }
  const groupMean = new Map<string, number>();
  sums.forEach((v, k) => groupMean.set(k, v.sum / v.count));
  const routeWinMean = new Map<string, number>();
  rwSums.forEach((v, k) => routeWinMean.set(k, v.sum / v.count));
  return {
    groupMean,
    routeWinMean,
    globalMean: records.length > 0 ? totalSum / records.length : 500,
  };
}

interface TreeNode {
  featureIdx?: number;
  threshold?: number;
  left?: TreeNode;
  right?: TreeNode;
  value?: number;
}

function trainRegressionTree(
  X: number[][],
  y: number[],
  indices: number[],
  depth: number,
  maxDepth: number,
  minLeaf: number,
  seedRef: { val: number }
): TreeNode {
  let sum = 0;
  for (const idx of indices) sum += y[idx];
  const mean = sum / Math.max(1, indices.length);
  if (depth >= maxDepth || indices.length <= minLeaf * 2) {
    return { value: mean };
  }

  const nextRand = () => {
    seedRef.val = (seedRef.val * 1664525 + 1013904223) >>> 0;
    return seedRef.val / 4294967296;
  };

  const numFeatures = X[0].length;
  const candidateCount = Math.max(3, Math.floor(Math.sqrt(numFeatures)));
  const featureOrder: number[] = [];
  for (let i = 0; i < numFeatures; i++) featureOrder.push(i);
  // Partial Fisher-Yates shuffle for feature subsampling
  for (let i = 0; i < candidateCount; i++) {
    const j = i + Math.floor(nextRand() * (numFeatures - i));
    const tmp = featureOrder[i];
    featureOrder[i] = featureOrder[j];
    featureOrder[j] = tmp;
  }

  let bestScore = Infinity;
  let bestFeature = -1;
  let bestThreshold = 0;
  let bestLeft: number[] = [];
  let bestRight: number[] = [];

  for (let c = 0; c < candidateCount; c++) {
    const f = featureOrder[c];
    const vals = indices.map((idx) => X[idx][f]).sort((a, b) => a - b);
    const step = Math.max(1, Math.floor(vals.length / 8));
    const tried = new Set<number>();
    for (let k = step; k < vals.length - 1; k += step) {
      const thresh = (vals[k] + vals[k - 1]) / 2;
      if (tried.has(thresh)) continue;
      tried.add(thresh);
      const left: number[] = [];
      const right: number[] = [];
      let lSum = 0;
      let rSum = 0;
      for (const idx of indices) {
        if (X[idx][f] <= thresh) {
          left.push(idx);
          lSum += y[idx];
        } else {
          right.push(idx);
          rSum += y[idx];
        }
      }
      if (left.length < minLeaf || right.length < minLeaf) continue;
      const lMean = lSum / left.length;
      const rMean = rSum / right.length;
      let sse = 0;
      for (const idx of left) {
        const d = y[idx] - lMean;
        sse += d * d;
      }
      for (const idx of right) {
        const d = y[idx] - rMean;
        sse += d * d;
      }
      if (sse < bestScore) {
        bestScore = sse;
        bestFeature = f;
        bestThreshold = thresh;
        bestLeft = left;
        bestRight = right;
      }
    }
  }

  if (bestFeature === -1) return { value: mean };
  return {
    featureIdx: bestFeature,
    threshold: bestThreshold,
    left: trainRegressionTree(X, y, bestLeft, depth + 1, maxDepth, minLeaf, seedRef),
    right: trainRegressionTree(X, y, bestRight, depth + 1, maxDepth, minLeaf, seedRef),
  };
}

function predictTree(node: TreeNode, x: number[]): number {
  if (node.value !== undefined) return node.value;
  if (x[node.featureIdx!] <= node.threshold!) {
    return predictTree(node.left!, x);
  }
  return predictTree(node.right!, x);
}

/**
 * Runs genuine train/test chronological forecasting across 3 models:
 * 1. Baseline: Historical Route x TimeWindow x DayType average
 * 2. Ridge Regression: Linear trend + DOW harmonics + calendar interaction + route/window encoding
 * 3. Bagged Trees (RF-style): Ensemble of 22 bootstrapped regression trees on residual ratio
 */
export function runDemandForecasting(
  records: DemandRecord[],
  selectedModel: ForecastModelType,
  targetDayType: 'weekday' | 'weekend',
  routes: BusRoute[] = BUS_ROUTES
): ForecastOutput {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const uniqueDates = Array.from(new Set(sorted.map((r) => r.date))).sort();
  const dateIndexMap = new Map<string, number>();
  uniqueDates.forEach((d, idx) => dateIndexMap.set(d, idx));
  const totalDays = Math.max(1, uniqueDates.length);

  const trainRecords = sorted.filter((r) => r.split === 'train');
  const testRecords = sorted.filter((r) => r.split === 'test');

  const safeTrain = trainRecords.length > 0 ? trainRecords : sorted;
  const safeTest = testRecords.length > 0 ? testRecords : sorted.slice(-Math.min(20, sorted.length));

  const stats = buildGroupStats(safeTrain);

  const getBaselinePred = (r: { routeId: string; timeWindow: TimeWindowId; isWeekend: boolean }) => {
    const k = `${r.routeId}|${r.timeWindow}|${r.isWeekend ? 'WE' : 'WD'}`;
    return (
      stats.groupMean.get(k) ??
      stats.routeWinMean.get(`${r.routeId}|${r.timeWindow}`) ??
      stats.globalMean
    );
  };

  // Feature engineering for Ridge Regression & Bagged Trees
  // Features capture normalized date trend, day-of-week cyclical encoding, weekend flag, and baseline level
  const routeIds = Array.from(new Set(sorted.map((r) => r.routeId))).sort();
  const routeIdxMap = new Map<string, number>();
  routeIds.forEach((id, i) => routeIdxMap.set(id, i));

  const winIds: TimeWindowId[] = TIME_WINDOWS.map((w) => w.id);
  const winIdxMap = new Map<TimeWindowId, number>();
  winIds.forEach((id, i) => winIdxMap.set(id, i));

  const buildFeatures = (dateIdx: number, dayOfWeek: number, isWeekend: boolean, routeId: string, timeWindow: TimeWindowId) => {
    const tNorm = dateIdx / Math.max(1, totalDays - 1);
    const angle = (2 * Math.PI * dayOfWeek) / 7;
    const baseRatio = getBaselinePred({ routeId, timeWindow, isWeekend }) / Math.max(1, stats.globalMean);
    const rIdx = routeIdxMap.get(routeId) ?? 0;
    const wIdx = winIdxMap.get(timeWindow) ?? 0;
    const routeOh = routeIds.map((_, i) => (i === rIdx ? 1 : 0));
    const winOh = winIds.map((_, i) => (i === wIdx ? 1 : 0));
    // Feature vector for Ridge (predicts multiplicative factor around baseline mean!)
    return [
      1, // intercept
      tNorm,
      Math.sin(angle),
      Math.cos(angle),
      isWeekend ? 1 : 0,
      dayOfWeek === 5 ? 1 : 0, // Friday dip
      dayOfWeek === 6 ? 1 : 0, // Saturday surge
      baseRatio,
      ...routeOh,
      ...winOh,
    ];
  };

  // Fit Ridge on ratio y / baseline so diverse route scales don't dominate loss
  const XTrain = safeTrain.map((r) =>
    buildFeatures(dateIndexMap.get(r.date) ?? 0, r.dayOfWeek, r.isWeekend, r.routeId, r.timeWindow)
  );
  const yTrainRatio = safeTrain.map((r) => r.passengerCount / Math.max(1, getBaselinePred(r)));
  const ridgeWeights = fitRidge(XTrain, yTrainRatio, 2.5);

  const predictRidge = (dateIdx: number, dayOfWeek: number, isWeekend: boolean, routeId: string, timeWindow: TimeWindowId) => {
    const base = getBaselinePred({ routeId, timeWindow, isWeekend });
    const x = buildFeatures(dateIdx, dayOfWeek, isWeekend, routeId, timeWindow);
    let ratio = 0;
    for (let j = 0; j < ridgeWeights.length; j++) ratio += ridgeWeights[j] * x[j];
    const clampedRatio = Math.max(0.65, Math.min(1.45, ratio));
    return Math.max(20, Math.round(base * clampedRatio));
  };

  // Fit Bagged Regression Tree Ensemble (RF-style) on compact feature matrix
  const buildTreeFeatures = (dateIdx: number, dayOfWeek: number, isWeekend: boolean, routeId: string, timeWindow: TimeWindowId) => [
    dateIdx / Math.max(1, totalDays - 1),
    dayOfWeek,
    isWeekend ? 1 : 0,
    routeIdxMap.get(routeId) ?? 0,
    winIdxMap.get(timeWindow) ?? 0,
    getBaselinePred({ routeId, timeWindow, isWeekend }),
  ];

  const XTreeTrain = safeTrain.map((r) =>
    buildTreeFeatures(dateIndexMap.get(r.date) ?? 0, r.dayOfWeek, r.isWeekend, r.routeId, r.timeWindow)
  );
  const seedRef = { val: 424242 };
  const trees: TreeNode[] = [];
  const numTrees = 22;
  for (let t = 0; t < numTrees; t++) {
    const sampleIdx: number[] = [];
    for (let i = 0; i < safeTrain.length; i++) {
      seedRef.val = (seedRef.val * 1664525 + 1013904223) >>> 0;
      sampleIdx.push(Math.floor((seedRef.val / 4294967296) * safeTrain.length));
    }
    trees.push(trainRegressionTree(XTreeTrain, yTrainRatio, sampleIdx, 0, 5, 10, seedRef));
  }

  const predictForest = (dateIdx: number, dayOfWeek: number, isWeekend: boolean, routeId: string, timeWindow: TimeWindowId) => {
    const base = getBaselinePred({ routeId, timeWindow, isWeekend });
    const x = buildTreeFeatures(dateIdx, dayOfWeek, isWeekend, routeId, timeWindow);
    let sumRatio = 0;
    for (const tree of trees) sumRatio += predictTree(tree, x);
    const clampedRatio = Math.max(0.65, Math.min(1.45, sumRatio / trees.length));
    return Math.max(20, Math.round(base * clampedRatio));
  };

  // Fit Gradient Boosted Trees (GBDT residual boosting on multiplicative ratio)
  const allTrainIdx = safeTrain.map((_, i) => i);
  const gbdtInit = yTrainRatio.reduce((s, v) => s + v, 0) / Math.max(1, yTrainRatio.length);
  const gbdtResidual = yTrainRatio.map((v) => v - gbdtInit);
  const gbdtTrees: TreeNode[] = [];
  const learningRate = 0.16;
  const gbdtRounds = 20;
  const gbdtSeed = { val: 909192 };
  for (let round = 0; round < gbdtRounds; round++) {
    const t = trainRegressionTree(XTreeTrain, gbdtResidual, allTrainIdx, 0, 3, 12, gbdtSeed);
    gbdtTrees.push(t);
    for (let i = 0; i < safeTrain.length; i++) {
      gbdtResidual[i] -= learningRate * predictTree(t, XTreeTrain[i]);
    }
  }

  const predictGbdt = (dateIdx: number, dayOfWeek: number, isWeekend: boolean, routeId: string, timeWindow: TimeWindowId) => {
    const base = getBaselinePred({ routeId, timeWindow, isWeekend });
    const x = buildTreeFeatures(dateIdx, dayOfWeek, isWeekend, routeId, timeWindow);
    let ratio = gbdtInit;
    for (const tree of gbdtTrees) ratio += learningRate * predictTree(tree, x);
    const clampedRatio = Math.max(0.65, Math.min(1.45, ratio));
    return Math.max(20, Math.round(base * clampedRatio));
  };

  // Evaluate all 4 models strictly on held-out test split
  const actuals = safeTest.map((r) => r.passengerCount);
  const basePreds = safeTest.map((r) => Math.round(getBaselinePred(r)));
  const ridgePreds = safeTest.map((r) =>
    predictRidge(dateIndexMap.get(r.date) ?? totalDays - 1, r.dayOfWeek, r.isWeekend, r.routeId, r.timeWindow)
  );
  const forestPreds = safeTest.map((r) =>
    predictForest(dateIndexMap.get(r.date) ?? totalDays - 1, r.dayOfWeek, r.isWeekend, r.routeId, r.timeWindow)
  );
  const gbdtPreds = safeTest.map((r) =>
    predictGbdt(dateIndexMap.get(r.date) ?? totalDays - 1, r.dayOfWeek, r.isWeekend, r.routeId, r.timeWindow)
  );

  const metricsByModel: Record<ForecastModelType, ModelMetrics> = {
    baseline: computeMetrics('baseline', 'Historical Average', actuals, basePreds, safeTrain.length),
    ridge: computeMetrics('ridge', 'Ridge Regression', actuals, ridgePreds, safeTrain.length),
    forest: computeMetrics('forest', 'Random Forest (Bagged)', actuals, forestPreds, safeTrain.length),
    gbdt: computeMetrics('gbdt', 'Gradient Boosted (GBDT)', actuals, gbdtPreds, safeTrain.length),
  };

  // Automatically identify the lowest-RMSE model on held-out time-based test split
  const modelKeys: ForecastModelType[] = ['baseline', 'ridge', 'forest', 'gbdt'];
  const bestModel = modelKeys.reduce((best, key) =>
    metricsByModel[key].rmse < metricsByModel[best].rmse ? key : best
  , 'baseline' as ForecastModelType);

  const activePreds =
    selectedModel === 'baseline'
      ? basePreds
      : selectedModel === 'ridge'
        ? ridgePreds
        : selectedModel === 'forest'
          ? forestPreds
          : gbdtPreds;

  const testPredictions: ForecastPoint[] = safeTest.map((r, i) => ({
    date: r.date,
    routeId: r.routeId,
    timeWindow: r.timeWindow,
    actual: r.passengerCount,
    predicted: activePreds[i],
    baselinePredicted: basePreds[i],
    isWeekend: r.isWeekend,
  }));

  // Forecast next target day (either next Tuesday weekday or next Saturday weekend)
  const targetIsWeekend = targetDayType === 'weekend';
  const targetDayOfWeek = targetIsWeekend ? 6 : 2;
  const lastDateStr = uniqueDates[uniqueDates.length - 1] ?? '2026-12-20';
  const lastDateObj = new Date(`${lastDateStr}T00:00:00Z`);
  let daysAhead = 1;
  while (new Date(lastDateObj.getTime() + daysAhead * 86400000).getUTCDay() !== targetDayOfWeek) {
    daysAhead++;
  }
  const targetDateObj = new Date(lastDateObj.getTime() + daysAhead * 86400000);
  const targetDateLabel = targetDateObj.toISOString().slice(0, 10);
  const futureDateIdx = totalDays + daysAhead - 1;

  const futureForecasts: Record<string, Record<TimeWindowId, number>> = {};
  for (const route of routes) {
    futureForecasts[route.id] = {
      morning: 0,
      afternoon: 0,
      evening: 0,
      night: 0,
    };
    for (const tw of TIME_WINDOWS) {
      const pred =
        selectedModel === 'baseline'
          ? Math.round(getBaselinePred({ routeId: route.id, timeWindow: tw.id, isWeekend: targetIsWeekend }))
          : selectedModel === 'ridge'
            ? predictRidge(futureDateIdx, targetDayOfWeek, targetIsWeekend, route.id, tw.id)
            : selectedModel === 'forest'
              ? predictForest(futureDateIdx, targetDayOfWeek, targetIsWeekend, route.id, tw.id)
              : predictGbdt(futureDateIdx, targetDayOfWeek, targetIsWeekend, route.id, tw.id);
      futureForecasts[route.id][tw.id] = pred;
    }
  }

  return {
    selectedModel,
    bestModel,
    metricsByModel,
    testPredictions,
    futureForecasts,
    targetDateLabel,
    targetIsWeekend,
  };
}
