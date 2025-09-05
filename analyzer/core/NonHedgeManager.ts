import { SimulationState, EventRow } from './types';
import { PnlCalculator } from './PnlCalculator';
import { ReportPrinter } from './ReportPrinter';
import { RebalanceManager } from './RebalanceManager';

/**
 * NonHedgeManager handles PnL calculations and logging for bots that do not use simulated hedge
 * This is for bots that perform their own on-chain hedging/rebalancing via swaps
 */
export class NonHedgeManager {
  private finalPnlCalculated: Set<string> = new Set();
  private positionChangeHistory: Array<{
    block: number;
    pool: string;
    token0: string;
    token1: string;
    price0: number;
    price1: number;
    positionChange0: number;
    positionChange1: number;
    previousTotal0: number;
    previousTotal1: number;
    currentTotal0: number;
    currentTotal1: number;
  }> = [];
  private lastKnownPosition: { [pool: string]: { token0: number; token1: number } } = {};

  constructor() {
    // No configuration needed for non-hedge mode
  }

  /**
   * Handle inventory tracking and PnL calculation for non-hedge mode
   * This method is called for each event to track positions and calculate PnL when needed
   */
  public handleInventoryAndPnl(
    state: SimulationState,
    pool: string,
    token0: string,
    token1: string,
    block: number,
    row: EventRow,
    pnlCalculator: PnlCalculator,
    reportPrinter: ReportPrinter,
    rebalanceManager?: RebalanceManager
  ): void {
    const inv0 = (state.wallet[token0] || 0) + (state.lpPosition[pool]?.[token0] || 0);
    const inv1 = (state.wallet[token1] || 0) + (state.lpPosition[pool]?.[token1] || 0);
    const hedge0 = state.hedgePosition[pool]?.[token0] || 0;
    const hedge1 = state.hedgePosition[pool]?.[token1] || 0;

    // Initialize hedge position if not exists (for floating PnL calculation)
    if (Math.abs(hedge0) < 1e-10 && Math.abs(hedge1) < 1e-10) {
      this.initializeHedgePosition(state, pool, token0, token1, inv0, inv1, block, row, reportPrinter);
      // Initialize last known position
      this.lastKnownPosition[pool] = { token0: inv0, token1: inv1 };
    } else {
      // Track position changes for weighted average calculation
      this.trackPositionChange(state, pool, token0, token1, block, row, inv0, inv1);
    }

    // NonHedge mode: No periodic PnL calculation needed
    // PnL will only be calculated at simulation end
  }

  /**
   * Get position change history for weighted average calculation
   */
  public getPositionChangeHistory(pool: string, tokenAddress: string): Array<{
    block: number;
    price: number;
    positionChange: number;
    contribution: number;
  }> {
    return this.positionChangeHistory
      .filter(entry => entry.pool === pool)
      .map(entry => {
        const isToken0 = tokenAddress === entry.token0;
        const positionChange = isToken0 ? entry.positionChange0 : entry.positionChange1;
        const price = isToken0 ? entry.price0 : entry.price1;
        return {
          block: entry.block,
          price,
          positionChange,
          contribution: price * positionChange
        };
      });
  }

  /**
   * Calculate and log final PnL for non-hedge mode
   * This should be called at the end of simulation to ensure final PnL is calculated
   */
  public calculateFinalPnl(
    state: SimulationState,
    pool: string,
    token0: string,
    token1: string,
    finalBlock: number,
    finalRow: EventRow,
    pnlCalculator: PnlCalculator,
    reportPrinter: ReportPrinter,
    rebalanceManager?: RebalanceManager
  ): void {
    const poolKey = `${pool}_${finalBlock}`;
    
    // Avoid duplicate final PnL calculation
    if (this.finalPnlCalculated.has(poolKey)) {
      return;
    }

    // In non-hedge mode, check if we have any position change history to calculate PnL
    const hasPositionHistory = this.positionChangeHistory.some(entry => entry.pool === pool);
    const currentTotal0 = (state.wallet[token0] || 0) + (state.lpPosition[pool]?.[token0] || 0);
    const currentTotal1 = (state.wallet[token1] || 0) + (state.lpPosition[pool]?.[token1] || 0);

    if (hasPositionHistory || Math.abs(currentTotal0) > 1e-10 || Math.abs(currentTotal1) > 1e-10) {
      console.log(`\n📊 FINAL NON-HEDGE PnL CALCULATION for Pool: ${pool}`);
      this.calculateAndLogPnl(state, pool, token0, token1, finalBlock, finalRow, pnlCalculator, reportPrinter, rebalanceManager, true);
      this.finalPnlCalculated.add(poolKey);
    }
  }

  /**
   * Get last valid (non-zero) price for a token from position change history
   */
  private getLastValidPrice(pool: string, tokenAddress: string): number {
    // Search backwards through position change history for last valid price
    for (let i = this.positionChangeHistory.length - 1; i >= 0; i--) {
      const entry = this.positionChangeHistory[i];
      if (entry.pool === pool) {
        const price = tokenAddress === entry.token0 ? entry.price0 : entry.price1;
        if (price > 0) {
          return price;
        }
      }
    }
    // Fallback to 1.0 if no valid price found (should not happen in practice)
    return 1.0;
  }

  /**
   * Get current valid prices for both tokens (fallback to last valid price if current is 0)
   */
  public getCurrentValidPrices(pool: string, token0: string, token1: string, row: EventRow): { price0: number; price1: number } {
    const price0 = row.price_token0 > 0 ? row.price_token0 : this.getLastValidPrice(pool, token0);
    const price1 = row.price_token1 > 0 ? row.price_token1 : this.getLastValidPrice(pool, token1);
    return { price0, price1 };
  }

  /**
   * Track position changes during simulation for weighted average calculation
   */
  public trackPositionChange(
    state: SimulationState,
    pool: string,
    token0: string,
    token1: string,
    block: number,
    row: EventRow,
    currentTotal0: number,
    currentTotal1: number
  ): void {
    const lastPosition = this.lastKnownPosition[pool];
    if (!lastPosition) {
      // Initialize if not exists
      this.lastKnownPosition[pool] = { token0: currentTotal0, token1: currentTotal1 };
      return;
    }

    // Calculate position changes
    const positionChange0 = currentTotal0 - lastPosition.token0;
    const positionChange1 = currentTotal1 - lastPosition.token1;

    // Only record if there's a meaningful change
    if (Math.abs(positionChange0) > 1e-10 || Math.abs(positionChange1) > 1e-10) {
      // Get valid prices (fallback to previous non-zero price if current is 0)
      const validPrice0 = row.price_token0 > 0 ? row.price_token0 : this.getLastValidPrice(pool, token0);
      const validPrice1 = row.price_token1 > 0 ? row.price_token1 : this.getLastValidPrice(pool, token1);
      
      this.positionChangeHistory.push({
        block,
        pool,
        token0,
        token1,
        price0: validPrice0,
        price1: validPrice1,
        positionChange0,
        positionChange1,
        previousTotal0: lastPosition.token0,
        previousTotal1: lastPosition.token1,
        currentTotal0,
        currentTotal1
      });

      // Update last known position
      this.lastKnownPosition[pool] = { token0: currentTotal0, token1: currentTotal1 };
    }
  }

  /**
   * Initialize hedge position for floating PnL calculation
   */
  private initializeHedgePosition(
    state: SimulationState,
    pool: string,
    token0: string,
    token1: string,
    inv0: number,
    inv1: number,
    block: number,
    row: EventRow,
    reportPrinter: ReportPrinter
  ): void {
    // Initialize hedge positions equal to current inventory
    if (!state.hedgePosition[pool]) {
      state.hedgePosition[pool] = {};
    }
    state.hedgePosition[pool][token0] = inv0;
    state.hedgePosition[pool][token1] = inv1;
    
    // Store initial hedge position for ratio calculations
    state.initialHedgePosition[token0] = inv0;
    state.initialHedgePosition[token1] = inv1;
    
    // Store initial hedge prices for floating PnL calculation
    if (!state.initialHedgePrice[pool]) {
      state.initialHedgePrice[pool] = {};
    }
    state.initialHedgePrice[pool][token0] = row.price_token0;
    state.initialHedgePrice[pool][token1] = row.price_token1;
    
    // Initialize hedge tracking
    state.lastHedgeBlock[pool] = block;
    state.initialHedgeBlock[pool] = block;
    
    if (!state.lastHedgePrice[pool]) {
      state.lastHedgePrice[pool] = {};
    }
    state.lastHedgePrice[pool][token0] = row.price_token0;
    state.lastHedgePrice[pool][token1] = row.price_token1;
    
    if (!state.lastHedgeTokenAmount[pool]) {
      state.lastHedgeTokenAmount[pool] = { token0: 0, token1: 0 };
    }
    state.lastHedgeTokenAmount[pool].token0 = inv0;
    state.lastHedgeTokenAmount[pool].token1 = inv1;
    
    // Initialize cumulative tracking
    state.lastHedgeAeroAmount[pool] = state.cumulativeAeroEarned[pool] || 0;
    state.lastHedgeTxFeeAmount[pool] = state.cumulativeTxFeesEth[pool] || 0;

    reportPrinter.logInitialHedgePosition(pool, block, inv0, inv1, row.price_token0, row.price_token1);
  }

  /**
   * Calculate and log PnL for non-hedge mode
   */
  private calculateAndLogPnl(
    state: SimulationState,
    pool: string,
    token0: string,
    token1: string,
    block: number,
    row: EventRow,
    pnlCalculator: PnlCalculator,
    reportPrinter: ReportPrinter,
    rebalanceManager?: RebalanceManager,
    isFinal: boolean = false
  ): void {

    // Get non-hedge PnL breakdown
    const rebalanceLogs = rebalanceManager ? rebalanceManager.getRebalanceLogs() : [];
    
    // Get detailed breakdown for weighted average price calculations using real-time tracking
    const avgPrice0Breakdown = pnlCalculator.getWeightedAveragePriceBreakdownFromNonHedgeManager(
      state, pool, token0, this, row.block_number
    );
    const avgPrice1Breakdown = pnlCalculator.getWeightedAveragePriceBreakdownFromNonHedgeManager(
      state, pool, token1, this, row.block_number
    );
        
    // Calculate position change for this calculation
    const positionChange = this.computePositionChange(state, pool, token0, token1);
    
    // Use PnlCalculator to get the complete PnL breakdown with corrected prices
    const pnlBreakdown = pnlCalculator.getNonHedgePnlBreakdown(
      state, pool, positionChange, row, rebalanceLogs
    );
    
    // Override the weighted average breakdown with our real-time tracking data
    // Add breakdown information for logging
    (pnlBreakdown as any).avgPrice0Breakdown = avgPrice0Breakdown;
    (pnlBreakdown as any).avgPrice1Breakdown = avgPrice1Breakdown;

    // Log the non-hedge PnL calculation using ReportPrinter
    reportPrinter.logNonHedgeMode(pool, block, state, pnlBreakdown, row);

    if (isFinal) {
      console.log(`✅ Final Net PnL: $${pnlBreakdown.netPnl.toFixed(6)}`);
    }
  }

  /**
   * Compute position change for non-hedge mode
   */
  private computePositionChange(
    state: SimulationState,
    pool: string,
    token0: string,
    token1: string
  ): { delta0: number, delta1: number } {
    // Current total positions (at end time)
    const currentTotal0 = (state.wallet[token0] || 0) + (state.lpPosition[pool]?.[token0] || 0);
    const currentTotal1 = (state.wallet[token1] || 0) + (state.lpPosition[pool]?.[token1] || 0);
    
    // Initial total positions (at start time) - use lastHedgeTokenAmount which stores the initial position
    const initialTotal0 = state.lastHedgeTokenAmount?.[pool]?.token0 || 0;
    const initialTotal1 = state.lastHedgeTokenAmount?.[pool]?.token1 || 0;
    
    // Position delta = current total - initial total
    return {
      delta0: currentTotal0 - initialTotal0,
      delta1: currentTotal1 - initialTotal1
    };
  }


  /**
   * Get logs for summary (empty for non-hedge mode)
   */
  public getLogs(): any[] {
    return [];
  }
}
