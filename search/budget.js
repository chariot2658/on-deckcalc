// Candidate limits for Worker searches. Keep one source for calculation, UI and tests.
// A wider pool only reduces the risk of omitting a strong candidate. It is not a proof of optimality.
(function (root) {
  "use strict";

  const budgets = {
    fast: {
      id: "fast", label: "快速",
      scoreSongs: 3, scoreFloor: 0.99, scoreChartMargin: 0.02, recordPool: 1,
      replayPool: 6, songPool: 2, chartMargin: 0.03, rewardSeeds: 30, scoreSeeds: 16,
      savedPool: 3, savedFloor: 0.98, rankRuns: 5, showRuns: 5,
    },
    standard: {
      id: "standard", label: "標準",
      scoreSongs: 10, scoreFloor: 0.97, scoreChartMargin: 0.05, recordPool: 3,
      replayPool: 15, songPool: 4, chartMargin: 0.10, rewardSeeds: 120, scoreSeeds: 64,
      savedPool: 8, savedFloor: 0.95, rankRuns: 5, showRuns: 10,
    },
    precise: {
      id: "precise", label: "精確",
      scoreSongs: Infinity, scoreFloor: 0, scoreChartMargin: 1, recordPool: 6,
      replayPool: 25, songPool: 8, chartMargin: 0.20, rewardSeeds: 240, scoreSeeds: 128,
      savedPool: 12, savedFloor: 0.90, rankRuns: 15, showRuns: 30,
    },
  };
  for (const b of Object.values(budgets)) Object.freeze(b);

  function searchBudget(mode) {
    return typeof mode === "string" && Object.hasOwn(budgets, mode) ? budgets[mode] : budgets.standard;
  }

  if (typeof module !== "undefined" && module.exports) module.exports = searchBudget;
  else root.deckSearchBudget = searchBudget;
})(typeof self !== "undefined" ? self : this);
