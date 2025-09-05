import { 
  EventRow, 
  HedgeLog, 
  SimulationState, 
  PositionChange, 
  HedgeContext 
} from './types';
import { log } from './Logger';

export class HedgeManager {
  private deviation!: number;
  private heartbeatInterval: number;
  private blockCheckInterval: number;
  private hedgeLogs: HedgeLog[] = [];
  private hedgeCostRatio: number;

  constructor(deviation: number, heartbeatInterval: number = 100, blockCheckInterval: number = 100, hedgeCostRatio: number = 0.0005) {
    this.deviation = deviation;
    this.heartbeatInterval = heartbeatInterval;
    this.blockCheckInterval = blockCheckInterval;
    this.hedgeCostRatio = hedgeCostRatio;
  }

  // ============================================================================
  // 1. HIGH-LEVEL ENTRY POINTS
  // ============================================================================

  public handleInventoryAndHedging(
    state: any, 
    pool: string, 
    token0: string, 
    token1: string, 
    block: number, 
    row: any, 
    pnlCalculator: any,
    reportPrinter: any,
    createInventorySnapshot: (pool: string, row: any, isHedgeTriggered: boolean, triggerReason: string) => void,
    rebalanceManager?: any
  ): void {
    const inv0 = state.wallet[token0] + state.lpPosition[pool][token0];
    const inv1 = state.wallet[token1] + state.lpPosition[pool][token1];

    if (!state.initialInventory[pool]) {
      state.initialInventory[pool] = { [token0]: inv0, [token1]: inv1 };
    }

    const hedge0 = state.hedgePosition[pool][token0];
    const hedge1 = state.hedgePosition[pool][token1];

    if ((Math.abs(hedge0) < 1e-10 && Math.abs(hedge1) < 1e-10) && (Math.abs(inv0) > 1e-10 || Math.abs(inv1) > 1e-10)) {
      this.initializeHedgePosition(state, pool, token0, token1, inv0, inv1, block, row.price_token0, row.price_token1);
      reportPrinter.logInitialHedgePosition(pool, block, inv0, inv1, row.price_token0, row.price_token1);
      log.hedge(`Block ${block}: Initial hedge position set: ${inv0.toFixed(6)} ${state.tokenSymbols[token0] || token0}, ${inv1.toFixed(2)} ${state.tokenSymbols[token1] || token1}`);
    } else if (Math.abs(hedge0) > 1e-10 || Math.abs(hedge1) > 1e-10) {
      const deviationInfo = this.getDeviationInfo(state, pool, token0, token1);

      if (deviationInfo.deviation0Pct >= this.deviation || deviationInfo.deviation1Pct >= this.deviation || block % this.blockCheckInterval === 0) {
        reportPrinter.logDeviationCheck(pool, block, inv0, inv1, hedge0, hedge1, deviationInfo.deviation0Pct, deviationInfo.deviation1Pct, this.deviation);
      }

      if (block % this.blockCheckInterval === 0) {
        log.hedge(`Block ${block}: Check hedge - Inv(${inv0.toFixed(2)}, ${inv1.toFixed(0)}) vs Hedge(${hedge0.toFixed(2)}, ${hedge1.toFixed(0)}) Dev: ${(deviationInfo.deviation0Pct*100).toFixed(1)}%, ${(deviationInfo.deviation1Pct*100).toFixed(1)}%`);
      }

      const hedgeResult = this.shouldTriggerHedge(state, pool, token0, token1, block);
      if (hedgeResult.shouldHedge) {
        const price0 = row.price_token0;
        const price1 = row.price_token1;
        this.executeHedge(state, pool, block, inv0 - hedge0, inv1 - hedge1, price0, price1, row, pnlCalculator, reportPrinter, createInventorySnapshot, hedgeResult.reason, rebalanceManager);
      }
    }
  }

  // ============================================================================
  // 2. HEDGE DECISION & INITIALIZATION
  // ============================================================================

  public shouldTriggerHedge(
    state: SimulationState,
    pool: string,
    token0: string,
    token1: string,
    block: number
  ): { shouldHedge: boolean; reason: string } {
    const inv0 = state.wallet[token0] + state.lpPosition[pool][token0];
    const inv1 = state.wallet[token1] + state.lpPosition[pool][token1];
    const hedge0 = state.hedgePosition[pool][token0];
    const hedge1 = state.hedgePosition[pool][token1];

    if (Math.abs(hedge0) < 1e-10 && Math.abs(hedge1) < 1e-10) {
      return { shouldHedge: false, reason: 'No hedge position' };
    }

    // HEARTBEAT CHECK: Based on blocks since last hedge operation
    const lastHedgeBlock = state.lastHedgeBlock[pool] || 0;
    const blocksSinceLastHedge = block - lastHedgeBlock;
    const heartbeatTriggered = lastHedgeBlock > 0 && blocksSinceLastHedge >= this.heartbeatInterval;

    // INDEPENDENT DEVIATION CHECK: Based on current inventory vs hedge position
    const delta0Pct = this.computeDeltaPercentage(inv0, hedge0);
    const delta1Pct = this.computeDeltaPercentage(inv1, hedge1);
    const deviationTriggered = delta0Pct >= this.deviation || delta1Pct >= this.deviation;


    // Return detailed trigger reason with specific information
    if (heartbeatTriggered && deviationTriggered) {
      return { 
        shouldHedge: true, 
        reason: `HEARTBEAT + DEVIATION - Heartbeat (${blocksSinceLastHedge}/${this.heartbeatInterval} blocks since last hedge) + Deviation (Token0: ${(delta0Pct * 100).toFixed(2)}%, Token1: ${(delta1Pct * 100).toFixed(2)}%)`
      };
    } else if (heartbeatTriggered) {
      return { 
        shouldHedge: true, 
        reason: `HEARTBEAT - Interval reached: ${blocksSinceLastHedge}/${this.heartbeatInterval} blocks since last hedge (Block ${lastHedgeBlock})`
      };
    } else if (deviationTriggered) {
      return { 
        shouldHedge: true, 
        reason: `DEVIATION - Threshold exceeded (${(this.deviation * 100).toFixed(1)}%) - Token0: ${(delta0Pct * 100).toFixed(2)}%, Token1: ${(delta1Pct * 100).toFixed(2)}%`
      };
    } else {
      return { shouldHedge: false, reason: 'No trigger condition met' };
    }
  }

  public initializeHedgePosition(
    state: SimulationState,
    pool: string,
    token0: string,
    token1: string,
    inv0: number,
    inv1: number,
    block: number,
    price0?: number,
    price1?: number
  ): void {
    state.hedgePosition[pool][token0] = inv0;
    state.hedgePosition[pool][token1] = inv1;
    state.lastHedgeTokenAmount[pool] = { token0: inv0, token1: inv1 };
    state.lastHedgeBlock[pool] = block;
    state.initialHedgeBlock[pool] = block;
    
    // Set initial hedge position for ratio calculations in rebalance strategy
    if (!state.initialHedgePosition) {
      state.initialHedgePosition = {};
    }
    state.initialHedgePosition[token0] = inv0;
    state.initialHedgePosition[token1] = inv1;
    
    // Initialize lastHedgeValue to 0 for the first hedge - this will cause the first hedge to show full portfolio value as change
    if (!state.lastHedgeValue) {
      state.lastHedgeValue = {};
    }
    state.lastHedgeValue[pool] = 0;
    
    // Set initial hedge prices for proper floating PnL calculation
    if (!state.lastHedgePrice) {
      state.lastHedgePrice = {};
    }
    if (!state.lastHedgePrice[pool]) {
      state.lastHedgePrice[pool] = {};
    }
    // Set initial hedge prices to enable proper floating PnL calculation from the first hedge
    if (price0 !== undefined && price1 !== undefined) {
      state.lastHedgePrice[pool][token0] = price0;
      state.lastHedgePrice[pool][token1] = price1;
    }
    
    // Also store initial hedge prices separately for reference
    if (!state.initialHedgePrice) {
      state.initialHedgePrice = {};
    }
    if (!state.initialHedgePrice[pool]) {
      state.initialHedgePrice[pool] = {};
    }
    if (price0 !== undefined && price1 !== undefined) {
      state.initialHedgePrice[pool][token0] = price0;
      state.initialHedgePrice[pool][token1] = price1;
    }
  }

  // ============================================================================
  // 3. HEDGE EXECUTION FLOW
  // ============================================================================

  public executeHedge(
    state: any, 
    pool: string, 
    block: number, 
    delta0: number, 
    delta1: number, 
    price0: number, 
    price1: number, 
    row: any, 
    pnlCalculator: any,
    reportPrinter: any,
    createInventorySnapshot: (pool: string, row: any, isHedgeTriggered: boolean, triggerReason: string) => void,
    triggerReason: string,
    rebalanceManager?: any
  ): void {
    this.executeHedgeFlow(
      state,
      pool,
      block,
      delta0,
      delta1,
      price0,
      price1,
      row,
      pnlCalculator,
      reportPrinter,
      triggerReason,
      rebalanceManager
    );

    const hedgeLogs = this.getHedgeLogs();
    const latestLog = hedgeLogs[hedgeLogs.length - 1];
    createInventorySnapshot(pool, row, true, latestLog.trigger_reason);
  }

  public executeHedgeFlow(
    state: SimulationState,
    pool: string,
    block: number,
    delta0: number,
    delta1: number,
    price0: number,
    price1: number,
    row: EventRow,
    pnlCalculator: any,
    reportPrinter: any,
    triggerReason: string,
    rebalanceManager?: any
  ): void {
    const { token0, token1 } = state.poolTokenMap[pool];
    
    const beforeHedge0 = state.hedgePosition[pool][token0];
    const beforeHedge1 = state.hedgePosition[pool][token1];
    // Include intermediate token amounts in total calculation
    const intermediateToken0 = typeof row.intermediate_token0_out === 'number' ? row.intermediate_token0_out : parseFloat(row.intermediate_token0_out || '0');
    const intermediateToken1 = typeof row.intermediate_token1_out === 'number' ? row.intermediate_token1_out : parseFloat(row.intermediate_token1_out || '0');
    
    const currentTotal0 = state.wallet[token0] + state.lpPosition[pool][token0] + intermediateToken0;
    const currentTotal1 = state.wallet[token1] + state.lpPosition[pool][token1] + intermediateToken1;
    
    const deviationInfo = this.getDeviationInfo(state, pool, token0, token1);
    
    const context: HedgeContext = {
      pool,
      block,
      delta0,
      delta1,
      price0,
      price1,
      row,
      currentTotal0,
      currentTotal1,
      beforeHedge0,
      beforeHedge1,
      deviation0Pct: deviationInfo.deviation0Pct,
      deviation1Pct: deviationInfo.deviation1Pct,
      state, // Add state to the context to fix TypeScript error
      triggerReason // Add trigger reason to context
    };

    const positionChange = this.computePositionChange(state, pool, token0, token1);
    
    // Calculate current hedge cost BEFORE computing PnL
    const currentHedgeCost = this.estimateHedgeCost(delta0, delta1, price0, price1, context);
    
    // Get rebalance logs from rebalanceManager if available
    const rebalanceLogs = rebalanceManager ? rebalanceManager.getRebalanceLogs() : [];
    const intermediateTokenOutflowLogs = rebalanceManager ? rebalanceManager.getIntermediateTokenOutflowLogs() : [];
    
    // IMPORTANT: Save the previous hedge block BEFORE updating it in performHedge
    const previousHedgeBlock = state.lastHedgeBlock[pool] || 0;
    
    const pnl = pnlCalculator.computePnlValue(
      state, 
      pool, 
      positionChange, 
      row, 
      this.hedgeLogs, 
      rebalanceLogs, // Use actual rebalance logs
      currentHedgeCost, // Pass current hedge cost
      intermediateTokenOutflowLogs // Pass intermediate token outflow logs
    );
    
    const pnlBreakdown = pnlCalculator.getPnlBreakdown(
      state, 
      pool, 
      positionChange, 
      row, 
      this.hedgeLogs, 
      rebalanceLogs, // Use actual rebalance logs
      currentHedgeCost, // Pass current hedge cost
      previousHedgeBlock, // Pass the previous hedge block for cumulative intermediate token calculation
      intermediateTokenOutflowLogs // Pass intermediate token outflow logs
    );
    
    // Calculate weighted average prices for display
    const avgPrice0 = pnlCalculator.calculateWeightedAveragePrice(state, pool, token0, row.block_number);
    const avgPrice1 = pnlCalculator.calculateWeightedAveragePrice(state, pool, token1, row.block_number);
    
    // Get detailed calculation breakdown for display
    // Create a historical state provider that uses stored snapshots
    const historicalStateProvider = (blockNumber: number) => {
      // Use historical snapshots if available
      if (state.historicalSnapshots && state.historicalSnapshots[blockNumber] && state.historicalSnapshots[blockNumber][pool]) {
        return state.historicalSnapshots[blockNumber][pool];
      }
      
      // Fallback: try to find the closest available snapshot
      if (state.historicalSnapshots) {
        const availableBlocks = Object.keys(state.historicalSnapshots)
          .map(b => parseInt(b))
          .filter(b => b <= blockNumber)
          .sort((a, b) => b - a); // Sort descending to get closest block
        
        for (const availableBlock of availableBlocks) {
          if (state.historicalSnapshots[availableBlock] && state.historicalSnapshots[availableBlock][pool]) {
            return state.historicalSnapshots[availableBlock][pool];
          }
        }
      }
      
      return null;
    };
    
    const avgPrice0Breakdown = pnlCalculator.getWeightedAveragePriceBreakdown(state, pool, token0, row.block_number, historicalStateProvider);
    const avgPrice1Breakdown = pnlCalculator.getWeightedAveragePriceBreakdown(state, pool, token1, row.block_number, historicalStateProvider);
    
    reportPrinter.logHedgeTrigger(context, pnlBreakdown);
    
    // IMPORTANT: Get detailed transaction lists BEFORE updating cumulative tracking
    const detailedTxFees = pnlCalculator.getDetailedTxFeesSinceLastHedge(pool, block, state);
    const detailedAeroRewards = pnlCalculator.getDetailedAeroSinceLastHedge(pool, block, state);
    
    // Save last hedge prices and positions before they get updated in performHedge
    const prevHedgePrice0 = state.lastHedgePrice[pool]?.[token0] || price0;
    const prevHedgePrice1 = state.lastHedgePrice[pool]?.[token1] || price1;
    const prevHedgePosition0 = state.lastHedgeTokenAmount[pool]?.token0 || 0;
    const prevHedgePosition1 = state.lastHedgeTokenAmount[pool]?.token1 || 0;
    
    // Calculate current hedge cost BEFORE performing hedge (for proper logging)
    const currentHedgeCostForLogging = this.estimateHedgeCost(delta0, delta1, price0, price1, context);
    
    // Create detailed breakdown BEFORE calling performHedge to preserve previousHedgeBlock
    const detailedBreakdown = {
      // Final results
      pnl: pnl,
      cost: currentHedgeCostForLogging,
      
      // Position deltas
      delta0: delta0,
      delta1: delta1,
      price0: price0,
      price1: price1,
      
      // PnL components
      positionChangePnl: pnlBreakdown.positionChangePnl || 0,
      totalValueChange: pnlBreakdown.totalValueChange || 0,
      aeroRewards: pnlBreakdown.aeroRewards || 0,
      txFeeCosts: pnlBreakdown.txFeeCosts || 0,
      hedgeCosts: pnlBreakdown.hedgeCosts,
      rebalanceCosts: pnlBreakdown.rebalanceCosts,
      
      // Detailed calculation parameters
      aeroAmount: pnlBreakdown.aeroAmount || 0,
      txFeeAmount: pnlBreakdown.txFeeAmount || 0,
      aeroPrice: row.aero_price,
      wethPrice: row.weth_price, // Use WETH price from event row instead of token0 price
      
      // Position change details
      positionChange: {
        delta0: pnlBreakdown.positionChange?.delta0 || 0,
        delta1: pnlBreakdown.positionChange?.delta1 || 0
      },
      
      // Weighted average prices for display
      avgPrice0: avgPrice0,
      avgPrice1: avgPrice1,
      
      // Detailed calculation breakdown for weighted average prices
      avgPrice0Breakdown: avgPrice0Breakdown,
      avgPrice1Breakdown: avgPrice1Breakdown,
      
      // Current block and pool info
      block: block,
      pool: pool,
      
      // Value calculations - ensure initialValue is calculated correctly
      finalValue: pnlBreakdown.finalValue || 0,
      initialValue: pnlBreakdown.initialValue || 0,
      
      // NEW: Detailed transaction lists
      detailedTxFees: detailedTxFees,
      detailedAeroRewards: detailedAeroRewards,
      
      // Hedge floating PnL fields
      hedgeFloatingPnl: pnlBreakdown.hedgeFloatingPnl || 0,
      floatingPnl0: pnlBreakdown.floatingPnl0 || 0,
      floatingPnl1: pnlBreakdown.floatingPnl1 || 0,
      
      // Previous hedge prices and positions for correct floating PnL display
      prevHedgePrice0: prevHedgePrice0,
      prevHedgePrice1: prevHedgePrice1,
      prevHedgePosition0: prevHedgePosition0,
      prevHedgePosition1: prevHedgePosition1,
      
      // Rebalance logs for intermediate token calculations
      rebalanceLogs: rebalanceLogs,
      
      // Intermediate token outflow logs for cumulative tracking
      intermediateTokenOutflowLogs: intermediateTokenOutflowLogs,
      
      // Previous hedge block for cumulative intermediate token calculation
      previousHedgeBlock: previousHedgeBlock
    };
    
    // NOW call performHedge AFTER creating detailedBreakdown
    this.performHedge(state, context, pnl, triggerReason);
    
    pnlCalculator.updateCumulativeTracking(state, pool, block);
    
    const latestLog = this.hedgeLogs[this.hedgeLogs.length - 1];
    
    // Calculate floating PnL directly here using the same logic as ReportPrinter
    const calculatedFloatingPnl0 = -(detailedBreakdown.price0 - prevHedgePrice0) * prevHedgePosition0;
    const calculatedFloatingPnl1 = -(detailedBreakdown.price1 - prevHedgePrice1) * prevHedgePosition1;
    const calculatedTotalFloatingPnl = calculatedFloatingPnl0 + calculatedFloatingPnl1;
    
    // Calculate the correct Net PnL using EXACTLY the same logic as ReportPrinter.ts recalculatedNetPnl
    // Get cumulative intermediate tokens (same as ReportPrinter.ts lines 293-294)
    const lastHedgeBlock = detailedBreakdown?.previousHedgeBlock !== undefined ? detailedBreakdown.previousHedgeBlock : (state.lastHedgeBlock[pool] || 0);
    const cumulativeIntermediate0 = reportPrinter.getCumulativeIntermediateTokenOut(pool, token0, lastHedgeBlock, block, state, detailedBreakdown?.rebalanceLogs, detailedBreakdown?.intermediateTokenOutflowLogs);
    const cumulativeIntermediate1 = reportPrinter.getCumulativeIntermediateTokenOut(pool, token1, lastHedgeBlock, block, state, detailedBreakdown?.rebalanceLogs, detailedBreakdown?.intermediateTokenOutflowLogs);
    
    // Calculate final value including cumulative intermediate tokens (same as ReportPrinter.ts lines 298-301)
    const wallet0 = state.wallet[token0] || 0;
    const wallet1 = state.wallet[token1] || 0;
    const lp0 = state.lpPosition[pool][token0] || 0;
    const lp1 = state.lpPosition[pool][token1] || 0;
    const total0 = wallet0 + lp0;
    const total1 = wallet1 + lp1;
    const adjustedTotal0 = total0 + cumulativeIntermediate0;
    const adjustedTotal1 = total1 + cumulativeIntermediate1;
    const calculatedFinalValue = adjustedTotal0 * price0 + adjustedTotal1 * price1;
    
    // Calculate the correct initial value using previous hedge data (same as ReportPrinter.ts lines 319-323)
    const lastHedgePos0 = detailedBreakdown.prevHedgePosition0 || (state.initialHedgePosition?.[token0] || 0);
    const lastHedgePos1 = detailedBreakdown.prevHedgePosition1 || (state.initialHedgePosition?.[token1] || 0);
    const correctHedgePrice0 = detailedBreakdown.prevHedgePrice0 || (state.lastHedgePrice?.[pool]?.[token0] || 0);
    const correctHedgePrice1 = detailedBreakdown.prevHedgePrice1 || (state.lastHedgePrice?.[pool]?.[token1] || 0);
    const correctInitialValue = lastHedgePos0 * correctHedgePrice0 + lastHedgePos1 * correctHedgePrice1;
    
    // Calculate the correct Net PnL using EXACTLY the same formula as ReportPrinter.ts line 327
    const correctValueChange = calculatedFinalValue - correctInitialValue;
    const correctNetPnl = correctValueChange + calculatedTotalFloatingPnl + detailedBreakdown.aeroRewards - detailedBreakdown.txFeeCosts - detailedBreakdown.hedgeCosts - detailedBreakdown.rebalanceCosts;
    
    reportPrinter.logStateSnapshot(state, block, pool, 'HEDGE', this.deviation, `PnL: $${correctNetPnl.toFixed(6)}, Cost: $${pnlBreakdown.totalCost.toFixed(6)}`, detailedBreakdown);
    reportPrinter.addPnlResult(block, triggerReason, correctNetPnl);

    log.hedge(`Block ${block}: HEDGE TRIGGERED - ${latestLog.trigger_reason}`);
    log.hedge(`  Delta: ${delta0.toFixed(6)} ${token0}, ${delta1.toFixed(2)} ${token1}`);
    log.hedge(`  Prices: ${price0.toFixed(2)} / ${price1.toFixed(2)}`);
    log.hedge(`  Cost: $${latestLog.cost_usd_equiv.toFixed(2)}, PnL since last: $${pnl.toFixed(2)}`);

  }

  // Note: handleIntermediateTokenOutflows method has been moved to RebalanceManager.ts
  // to centralize all rebalance-related logic in one place

  public performHedge(
    state: SimulationState,
    context: HedgeContext,
    pnl: number,
    triggerReason: string
  ): void {
    const { pool, block, delta0, delta1, price0, price1 } = context;
    const { token0, token1 } = state.poolTokenMap[pool];

    const cost = this.estimateHedgeCost(delta0, delta1, price0, price1, context);

    // Update hedge positions to current inventory levels
    // Note: intermediate token outflows are handled separately by handleIntermediateTokenOutflows
    state.hedgePosition[pool][token0] = state.wallet[token0] + state.lpPosition[pool][token0];
    state.hedgePosition[pool][token1] = state.wallet[token1] + state.lpPosition[pool][token1];

    // Update hedge tracking data
    state.lastHedgeBlock[pool] = block;
    state.lastHedgePrice[pool][token0] = price0;
    state.lastHedgePrice[pool][token1] = price1;

    // Store current TOTAL position (wallet + LP) for next position change calculation
    const currentTotalToken0 = state.wallet[token0] + state.lpPosition[pool][token0];
    const currentTotalToken1 = state.wallet[token1] + state.lpPosition[pool][token1];
    state.lastHedgeTokenAmount[pool] = {
      token0: currentTotalToken0,
      token1: currentTotalToken1
    };
    
    // Update last hedge value for correct totalValueChange calculation
    const currentHedgeValue = currentTotalToken0 * price0 + currentTotalToken1 * price1;
    state.lastHedgeValue[pool] = currentHedgeValue;

    const deviation0Pct = this.computeDeltaPercentage(
      state.wallet[token0] + state.lpPosition[pool][token0], 
      state.hedgePosition[pool][token0] - delta0
    );
    const deviation1Pct = this.computeDeltaPercentage(
      state.wallet[token1] + state.lpPosition[pool][token1], 
      state.hedgePosition[pool][token1] - delta1
    );


    this.hedgeLogs.push({
      block,
      pool,
      delta_token0: delta0,
      delta_token1: delta1,
      cost_usd_equiv: cost,
      hedge_pnl_usd_since_last: pnl,
      deviation_token0_pct: deviation0Pct,
      deviation_token1_pct: deviation1Pct,
      trigger_reason: triggerReason
    });
  }

  // ============================================================================
  // 4. CALCULATION UTILITIES
  // ============================================================================

  public computePositionChange(
    state: SimulationState,
    pool: string,
    token0: string,
    token1: string
  ): PositionChange {
    const currentToken0 = state.wallet[token0] + state.lpPosition[pool][token0];
    const currentToken1 = state.wallet[token1] + state.lpPosition[pool][token1];

    if (!state.lastHedgeTokenAmount[pool]) {
      return { delta0: 0, delta1: 0 };
    }

    const lastToken0 = state.lastHedgeTokenAmount[pool].token0;
    const lastToken1 = state.lastHedgeTokenAmount[pool].token1;
    const deltaToken0 = currentToken0 - lastToken0;
    const deltaToken1 = currentToken1 - lastToken1;


    return { delta0: deltaToken0, delta1: deltaToken1 };
  }

  public computeDeltaPercentage(current: number, hedge: number): number {
    if (Math.abs(hedge) < 1e-10) {
      return Math.abs(current) > 1e-10 ? 1 : 0;
    }
    return Math.abs(current - hedge) / Math.abs(hedge);
  }

  public estimateHedgeCost(delta0: number, delta1: number, price0: number, price1: number, context?: HedgeContext): number {
    // If no context or state is provided, use the original calculation method
    if (!context || !context.state) {
      return Math.abs(delta0) * price0 * this.hedgeCostRatio + Math.abs(delta1) * price1 * this.hedgeCostRatio;
    }
    
    const { pool } = context;
    const { token0, token1 } = context.state.poolTokenMap[pool];
    const token0Symbol = context.state.tokenSymbols[token0] || '';
    const token1Symbol = context.state.tokenSymbols[token1] || '';
    
    // Check if tokens are stablecoins (USDC or USDT)
    const isToken0Stablecoin = token0Symbol.includes('USDC') || token0Symbol.includes('USDT');
    const isToken1Stablecoin = token1Symbol.includes('USDC') || token1Symbol.includes('USDT');
    
    // Calculate cost, ignoring the hedging cost for stablecoins
    const token0Cost = isToken0Stablecoin ? 0 : Math.abs(delta0) * price0 * this.hedgeCostRatio;
    const token1Cost = isToken1Stablecoin ? 0 : Math.abs(delta1) * price1 * this.hedgeCostRatio;
    
    return token0Cost + token1Cost;
  }

  public getDeviationInfo(
    state: SimulationState,
    pool: string,
    token0: string,
    token1: string
  ): { deviation0Pct: number; deviation1Pct: number; willTrigger: boolean } {
    const inv0 = state.wallet[token0] + state.lpPosition[pool][token0];
    const inv1 = state.wallet[token1] + state.lpPosition[pool][token1];
    const hedge0 = state.hedgePosition[pool][token0];
    const hedge1 = state.hedgePosition[pool][token1];

    const deviation0Pct = this.computeDeltaPercentage(inv0, hedge0);
    const deviation1Pct = this.computeDeltaPercentage(inv1, hedge1);
    const willTrigger = deviation0Pct >= this.deviation || deviation1Pct >= this.deviation;

    return { deviation0Pct, deviation1Pct, willTrigger };
  }

  // ============================================================================
  // 5. DATA ACCESS
  // ============================================================================

  public getHedgeLogs(): HedgeLog[] {
    return this.hedgeLogs;
  }
}