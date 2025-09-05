import { EventRow, RebalanceLog, SimulationState, RebalanceReason, IntermediateTokenOutflowLog } from './types';

const INTERMEDIATE_TOKEN_THRESHOLD = 0.000001;

interface IRebalanceStrategy {
  shouldRebalance(state: SimulationState, row: EventRow, pool: string): { shouldRebalance: boolean; reason: RebalanceReason };
  getName(): string;
}

class HedgeMatchStrategy implements IRebalanceStrategy {
  private botAddress: string;
  
  constructor(botAddress: string) {
    this.botAddress = botAddress.toLowerCase();
  }
  
  shouldRebalance(state: SimulationState, row: EventRow, pool: string): { shouldRebalance: boolean; reason: RebalanceReason } {
    // Check if this is a bot-initiated swap
    if (!row.swap_amount_in || row.to_address?.toLowerCase() !== this.botAddress) {
      return { shouldRebalance: false, reason: 'external_swap' };
    }
    
    const { token0, token1 } = state.poolTokenMap[pool];
    const wallet0 = state.wallet[token0] || 0;
    const wallet1 = state.wallet[token1] || 0;
    const hedge0 = Number(state.hedgePosition[token0]) || 0;
    const hedge1 = Number(state.hedgePosition[token1]) || 0;
    
    // Use initial hedge position as baseline
    const initialHedge0 = state.initialHedgePosition?.[token0] || hedge0;
    const initialHedge1 = state.initialHedgePosition?.[token1] || hedge1;
    
    const REASONABLE_INVENTORY_RATIO = 0.15;
    const reasonableThreshold0 = Math.abs(initialHedge0) * REASONABLE_INVENTORY_RATIO;
    const reasonableThreshold1 = Math.abs(initialHedge1) * REASONABLE_INVENTORY_RATIO;
    
    const hasReasonableInventory = Math.abs(wallet0) > reasonableThreshold0 && 
                                   Math.abs(wallet1) > reasonableThreshold1;
    
    if (hasReasonableInventory) {
      return { shouldRebalance: true, reason: 'hedge_match' };
    }
    
    return { shouldRebalance: false, reason: 'unknown' };
  }
  
  getName(): string {
    return 'HedgeMatch';
  }
}


class InventoryRebalanceStrategy implements IRebalanceStrategy {
  private botAddress: string;
  
  constructor(botAddress: string) {
    this.botAddress = botAddress.toLowerCase();
  }
  
  shouldRebalance(state: SimulationState, row: EventRow, pool: string): { shouldRebalance: boolean; reason: RebalanceReason } {
    if (!row.swap_amount_in || row.to_address?.toLowerCase() !== this.botAddress) {
      return { shouldRebalance: false, reason: 'external_swap' };
    }
    
    const { token0, token1 } = state.poolTokenMap[pool];
    const wallet0 = state.wallet[token0] || 0;
    const wallet1 = state.wallet[token1] || 0;
    const pos0 = state.lpPosition[pool][token0] || 0;
    const pos1 = state.lpPosition[pool][token1] || 0;
    const hedge0 = Number(state.hedgePosition[token0]) || 0;
    const hedge1 = Number(state.hedgePosition[token1]) || 0;
    
    const initialHedge0 = state.initialHedgePosition?.[token0] || hedge0;
    const initialHedge1 = state.initialHedgePosition?.[token1] || hedge1;
    
    const LOW_BALANCE_RATIO = 0.05;
    const lowBalanceThreshold0 = Math.abs(initialHedge0) * LOW_BALANCE_RATIO;
    const lowBalanceThreshold1 = Math.abs(initialHedge1) * LOW_BALANCE_RATIO;
    
    const hasLowBalance = Math.abs(wallet0) < lowBalanceThreshold0 || 
                         Math.abs(wallet1) < lowBalanceThreshold1;
    
    // Check 2: Position ratio significantly imbalanced
    const currentTotal0 = wallet0 + pos0;
    const currentTotal1 = wallet1 + pos1;
    const currentTotalValue = Math.abs(currentTotal0) + Math.abs(currentTotal1);
    const initialTotalValue = Math.abs(initialHedge0) + Math.abs(initialHedge1);
    
    let hasImbalancedRatio = false;
    if (currentTotalValue > 0 && initialTotalValue > 0) {
      const currentRatio0 = Math.abs(currentTotal0) / currentTotalValue;
      const initialRatio0 = Math.abs(initialHedge0) / initialTotalValue;
      const IMBALANCE_THRESHOLD = 0.20; // 20% deviation threshold
      
      hasImbalancedRatio = Math.abs(currentRatio0 - initialRatio0) > IMBALANCE_THRESHOLD;
    }
    
    if (hasLowBalance || hasImbalancedRatio) {
      return { shouldRebalance: true, reason: 'inventory_rebalance' };
    }
    
    return { shouldRebalance: false, reason: 'unknown' };
  }
  
  getName(): string {
    return 'InventoryRebalance';
  }
}

export class RebalanceManager {
  private rebalanceLogs: RebalanceLog[] = [];
  private intermediateTokenOutflowLogs: IntermediateTokenOutflowLog[] = [];
  private priceImpactRatio: number;
  private botAddress: string;
  private strategies: IRebalanceStrategy[];
  private currentStrategy: IRebalanceStrategy;
  private reportPrinter?: any;

  constructor(priceImpactRatio: number, botAddress: string, strategyType: 'hedge_match' | 'inventory_rebalance' = 'hedge_match', reportPrinter?: any) {
    this.priceImpactRatio = priceImpactRatio;
    this.botAddress = botAddress.toLowerCase();
    this.reportPrinter = reportPrinter;
    
    // Initialize available strategies
    this.strategies = [
      new HedgeMatchStrategy(botAddress),
      new InventoryRebalanceStrategy(botAddress)
    ];
    
    // Set current strategy based on type
    if (strategyType === 'inventory_rebalance') {
      this.currentStrategy = this.strategies[1];
    } else {
      this.currentStrategy = this.strategies[0]; // hedge_match
    }
  }

  public shouldRebalance(state: SimulationState, row: EventRow, pool: string): { shouldRebalance: boolean; reason: RebalanceReason } {
    return this.currentStrategy.shouldRebalance(state, row, pool);
  }

  public handleRebalanceSwap(
    state: SimulationState,
    pool: string,
    row: EventRow
  ): void {
    const { token0, token1 } = state.poolTokenMap[pool];
    
    const beforeWallet0 = state.wallet[token0] || 0;
    const beforeWallet1 = state.wallet[token1] || 0;

    // Update state positions
    state.lpPosition[pool][token0] = row.lp_position_amount_token0 || 0;
    state.lpPosition[pool][token1] = row.lp_position_amount_token1 || 0;
    state.wallet[token0] = row.wallet_amount_token0 || 0;
    state.wallet[token1] = row.wallet_amount_token1 || 0;

    // Calculate wallet deltas for logging
    const deltaToken0 = state.wallet[token0] - beforeWallet0;
    const deltaToken1 = state.wallet[token1] - beforeWallet1;

    // Calculate notional value using actual swap data
    const { notionalValue, cost } = this.calculateSwapCost(row, token0, token1);
    
    // Use current strategy to determine rebalance reason
    const strategyResult = this.currentStrategy.shouldRebalance(state, row, pool);
    const reason = strategyResult.reason;

    this.rebalanceLogs.push({
      block: row.block_number,
      pool,
      token0,
      token1,
      swap_delta_token0: deltaToken0,
      swap_delta_token1: deltaToken1,
      swap_notional: notionalValue,
      cost_usd_equiv: cost,
      reason
    });
  }

  public estimateRebalanceCost(notionalValue: number): number {
    return notionalValue * this.priceImpactRatio;
  }

  /**
   * Calculate swap cost using actual swap data from EventRow
   */
  private calculateSwapCost(row: EventRow, token0: string, token1: string): { notionalValue: number, cost: number } {
    // If no swap data available, fall back to zero cost
    if (!row.swap_token_in_address || !row.swap_amount_in) {
      return { notionalValue: 0, cost: 0 };
    }

    let notionalValue = 0;
    
    if (row.swap_token_in_address === token0) {
      // Swapping token0 in, use token0 price
      notionalValue = row.swap_amount_in * row.price_token0;
    } else if (row.swap_token_in_address === token1) {
      // Swapping token1 in, use token1 price
      notionalValue = row.swap_amount_in * row.price_token1;
    } else {
      // Token address doesn't match pool tokens, return zero cost
      return { notionalValue: 0, cost: 0 };
    }

    const cost = this.estimateRebalanceCost(notionalValue);
    return { notionalValue, cost };
  }

  public getRebalanceLogs(): RebalanceLog[] {
    return this.rebalanceLogs;
  }

  public getIntermediateTokenOutflowLogs(): IntermediateTokenOutflowLog[] {
    return this.intermediateTokenOutflowLogs;
  }

  public getRebalanceAnalysis(deltaToken0: number, deltaToken1: number, price0: number, price1: number) {
    const notionalValue = Math.abs(deltaToken0) * price0 + Math.abs(deltaToken1) * price1;
    const cost = this.estimateRebalanceCost(notionalValue);

    return {
      deltaToken0,
      deltaToken1,
      notionalValue,
      cost,
      direction0: deltaToken0 >= 0 ? 'gained' : 'lost',
      direction1: deltaToken1 >= 0 ? 'gained' : 'lost'
    };
  }

  /**
   * Get rebalance analysis using actual swap data from EventRow
   */
  public getSwapBasedRebalanceAnalysis(row: EventRow, token0: string, token1: string, deltaToken0: number, deltaToken1: number, state: SimulationState, pool: string) {
    const { notionalValue, cost } = this.calculateSwapCost(row, token0, token1);
    
    // Use current strategy to determine rebalance reason
    const strategyResult = this.currentStrategy.shouldRebalance(state, row, pool);
    const reason = strategyResult.reason;

    return {
      deltaToken0,
      deltaToken1,
      notionalValue,
      cost,
      direction0: deltaToken0 >= 0 ? 'gained' : 'lost',
      direction1: deltaToken1 >= 0 ? 'gained' : 'lost',
      swapTokenIn: row.swap_token_in_address,
      swapTokenOut: row.swap_token_out_address,
      swapAmountIn: row.swap_amount_in,
      swapAmountOut: row.swap_amount_out,
      reason
    };
  }

  /**
   * Switch to a different rebalance strategy
   */
  public setStrategy(strategyType: 'hedge_match' | 'inventory_rebalance'): void {
    this.currentStrategy = strategyType === 'inventory_rebalance' 
      ? this.strategies[1] 
      : this.strategies[0];
  }

  /**
   * Get current strategy name
   */
  public getCurrentStrategyName(): string {
    return this.currentStrategy.getName();
  }

  /**
   * Get available strategy names
   */
  public getAvailableStrategies(): string[] {
    return this.strategies.map(s => s.getName());
  }

  /**
   * Handle intermediate token outflow and trigger rebalance if needed
   * This is specifically for hedge mode and independent from nonhedge logic
   * @param state Current simulation state
   * @param row Current event row
   * @param pool Current pool address
   * @param reportPrinter Optional ReportPrinter for logging state transitions
   * @returns Object indicating if rebalance was triggered and reason
   */
  public handleIntermediateTokenOutflow(state: SimulationState, row: EventRow, pool: string, reportPrinter?: any): { rebalanced: boolean, reason: RebalanceReason } {
    // Skip if not in hedge mode or intermediate token values are missing
    if (!row.intermediate_token0_out && !row.intermediate_token1_out) {
      return { rebalanced: false, reason: 'no_intermediate_outflow' };
    }
    
    const { token0, token1 } = state.poolTokenMap[pool];
    const intermediate0 = Number(row.intermediate_token0_out || 0);
    const intermediate1 = Number(row.intermediate_token1_out || 0);
    
    // Check if values exceed threshold
    const hasSignificantOutflow = 
      Math.abs(intermediate0) > INTERMEDIATE_TOKEN_THRESHOLD || 
      Math.abs(intermediate1) > INTERMEDIATE_TOKEN_THRESHOLD;
    
    if (!hasSignificantOutflow) {
      return { rebalanced: false, reason: 'insignificant_outflow' };
    }
    
    // Store original wallet values for logging
    const beforeWallet0 = state.wallet[token0] || 0;
    const beforeWallet1 = state.wallet[token1] || 0;
    
    // Calculate rebalance cost based on intermediate token outflow
    const notionalValue = 
      Math.abs(intermediate0) * (row.price_token0 || 0) + 
      Math.abs(intermediate1) * (row.price_token1 || 0);
    
    // Calculate rebalance cost using price impact ratio
    const rebalanceCost = this.estimateRebalanceCost(notionalValue);
    
    // IMPORTANT: For significant intermediate token outflows, we need to trigger a rebalance
    // to reset the hedge position by reducing it with the intermediate token outflow amounts
    // This prevents false hedge triggers in subsequent blocks
    
    // Store original hedge positions for logging
    const originalHedge0 = state.hedgePosition[pool]?.[token0] || 0;
    const originalHedge1 = state.hedgePosition[pool]?.[token1] || 0;
    
    // Ensure hedge position structure exists
    if (!state.hedgePosition[pool]) {
      state.hedgePosition[pool] = {};
    }
    
    // Update hedge position by adjusting for intermediate token flows
    // If intermediate token is positive (outflow), reduce hedge position
    // If intermediate token is negative (inflow), increase hedge position
    if (Math.abs(intermediate0) > 1e-10) {  // Only update if significant amount
      state.hedgePosition[pool][token0] = originalHedge0 - intermediate0;  // Subtract because outflow reduces, inflow (negative) increases
    }
    if (Math.abs(intermediate1) > 1e-10) {  // Only update if significant amount
      state.hedgePosition[pool][token1] = originalHedge1 - intermediate1;  // Subtract because outflow reduces, inflow (negative) increases
    }
    
    const newHedge0 = state.hedgePosition[pool][token0] || 0;
    const newHedge1 = state.hedgePosition[pool][token1] || 0;
    
    // Record the intermediate token outflow in the dedicated log
    this.intermediateTokenOutflowLogs.push({
      block: row.block_number,
      pool,
      token0,
      token1,
      intermediate_token0_out: intermediate0,
      intermediate_token1_out: intermediate1,
      hedge_reduction_token0: -intermediate0, // Hedge position change (opposite of outflow)
      hedge_reduction_token1: -intermediate1, // Hedge position change (opposite of outflow)
      notional_value: notionalValue,
      cost_usd_equiv: rebalanceCost
    });
    
    // Log state transition if ReportPrinter is available
    if (reportPrinter) {
      const currentTotal0 = (state.wallet[token0] || 0) + (state.lpPosition[pool]?.[token0] || 0);
      const currentTotal1 = (state.wallet[token1] || 0) + (state.lpPosition[pool]?.[token1] || 0);
      
      // Calculate deviation after hedge position adjustment
      const computeDeltaPercentage = (current: number, hedge: number): number => {
        if (Math.abs(hedge) < 1e-10) {
          return Math.abs(current) > 1e-10 ? 1 : 0;
        }
        return Math.abs(current - hedge) / Math.abs(hedge);
      };
      
      const deviation0 = computeDeltaPercentage(currentTotal0, newHedge0);
      const deviation1 = computeDeltaPercentage(currentTotal1, newHedge1);
      const maxDeviation = Math.max(deviation0, deviation1);
      
      // Get token symbols for better display
      const token0Symbol = state.tokenSymbols[token0] || token0.slice(0, 8);
      const token1Symbol = state.tokenSymbols[token1] || token1.slice(0, 8);
      
      // Create detailed trigger message with hedge position reset information
      const intermediate0Change = intermediate0 >= 0 ? `reduced by ${intermediate0.toFixed(6)}` : `increased by ${(-intermediate0).toFixed(6)}`;
      const intermediate1Change = intermediate1 >= 0 ? `reduced by ${intermediate1.toFixed(6)}` : `increased by ${(-intermediate1).toFixed(6)}`;
      
      const triggerMessage = `INTERMEDIATE_TOKEN_FLOW - Token0: ${intermediate0.toFixed(6)}, Token1: ${intermediate1.toFixed(6)}, Cost: $${rebalanceCost.toFixed(6)}

🔄 HEDGE POSITION RESET:
  Previous Hedge Position:
    ${token0Symbol}: ${originalHedge0.toFixed(6)}
    ${token1Symbol}: ${originalHedge1.toFixed(6)}
  
  NEW HEDGE POSITION SET:
    ${token0Symbol}: ${newHedge0.toFixed(6)} (${intermediate0Change})
    ${token1Symbol}: ${newHedge1.toFixed(6)} (${intermediate1Change})
  
  Prices recorded: ${token0Symbol}=$${(row.price_token0 || 0).toFixed(2)}, ${token1Symbol}=$${(row.price_token1 || 0).toFixed(2)}`;

      // Log state snapshot for intermediate token outflow rebalance
      reportPrinter.logStateSnapshot(
        state,
        row.block_number,
        pool,
        'REBALANCE',
        maxDeviation,
        triggerMessage,
        {
          rebalanceCost,
          intermediate0,
          intermediate1,
          originalHedge0,
          originalHedge1,
          newHedge0,
          newHedge1,
          notionalValue,
          price0: row.price_token0 || 0,
          price1: row.price_token1 || 0
        },
        row.tx_hash
      );
    }
    
    return { rebalanced: true, reason: 'intermediate_token_outflow_rebalance' };
  }
}