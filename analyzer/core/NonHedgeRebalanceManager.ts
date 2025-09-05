import { EventRow, SimulationState } from './types';
import { NonHedgeReportPrinter } from './NonHedgeReportPrinter';
import { logger } from './Logger';

/**
 * NonHedgeRebalanceManager - Manages rebalance operations for non-hedge simulation
 * Contains all rebalance logic extracted from NonHedgeSimulationPnl for better code organization
 */
export class NonHedgeRebalanceManager {
  private rebalanceThreshold: number = 0.1; // 10% deviation threshold
  private priceImpactRatio: number = 0.0005; // Price impact ratio for rebalance cost calculation

  constructor(
    private reportPrinter: NonHedgeReportPrinter,
    priceImpactRatio?: number
  ) {
    if (priceImpactRatio !== undefined) {
      this.priceImpactRatio = priceImpactRatio;
    }
  }

  /**
   * Check if rebalance is needed and execute if threshold is exceeded
   */
  public async checkAndExecuteRebalance(pool: string, row: EventRow, state: SimulationState): Promise<void> {
    // For non-hedge mode, use Total Virtual Inventory rather than actual wallet+LP
    const currentInventory = this.reportPrinter.getCurrentTotalVirtualInventory(pool);
    const initialInventory = this.reportPrinter.getInitialInventory(pool);
    
    if (!initialInventory) return;
    
    // Calculate deviation from initial inventory
    const deviation0 = this.calculateDeviation(currentInventory.token0, initialInventory.token0);
    const deviation1 = this.calculateDeviation(currentInventory.token1, initialInventory.token1);
    const maxDeviation = Math.max(deviation0, deviation1);
        
    if (maxDeviation > this.rebalanceThreshold) {
      
      // Execute rebalance logic
      await this.executeRebalance(pool, row, state, maxDeviation);
    }
  }

  /**
   * Calculate deviation between current and initial values
   */
  private calculateDeviation(current: number, initial: number): number {
    if (initial === 0) return current === 0 ? 0 : 1;
    return Math.abs(current - initial) / Math.abs(initial);
  }

  /**
   * Update virtual inventory after rebalance simulation
   * This simulates the effect of swapping tokens to achieve target ratio
   */
  private updateVirtualInventoryAfterRebalance(pool: string, targetAmount0: number, targetAmount1: number): void {
    // For non-hedge mode, we update the internal tracking of Total Virtual Inventory
    // This represents the strategy's desired position after rebalancing
    this.reportPrinter.updateTotalVirtualInventoryAfterRebalance(pool, targetAmount0, targetAmount1);
  }

  /**
   * Execute rebalance operation based on current state and market conditions
   */
  private async executeRebalance(pool: string, row: EventRow, state: SimulationState, deviation: number): Promise<void> {
    // Use Total Virtual Inventory for rebalance calculation
    const currentInventory = this.reportPrinter.getCurrentTotalVirtualInventory(pool);
    const initialInventory = this.reportPrinter.getInitialInventory(pool)!;
    
    // Calculate target rebalance amounts based on initial inventory ratio
    const { token0, token1 } = state.poolTokenMap[pool];
    const price0 = row.price_token0 || 0;
    const price1 = row.price_token1 || 0;
    
    // Calculate initial value proportions
    const initialValue0 = initialInventory.token0 * price0;
    const initialValue1 = initialInventory.token1 * price1;
    const totalInitialValue = initialValue0 + initialValue1;
    
    const ratio0 = totalInitialValue > 0 ? initialValue0 / totalInitialValue : 0.5;
    const ratio1 = 1 - ratio0;
    
    // Calculate current total value and target amounts
    const totalCurrentValue = currentInventory.token0 * price0 + currentInventory.token1 * price1;
    const targetValue0 = totalCurrentValue * ratio0;
    const targetValue1 = totalCurrentValue * ratio1;
    
    const targetAmount0 = price0 > 0 ? targetValue0 / price0 : currentInventory.token0;
    const targetAmount1 = price1 > 0 ? targetValue1 / price1 : currentInventory.token1;
    
    // Actually perform the simulated rebalance by updating the virtual inventory
    // This simulates swapping tokens to achieve the target ratio
    this.updateVirtualInventoryAfterRebalance(pool, targetAmount0, targetAmount1);
    
    // Update last hedge values for PnL calculation
    state.lastHedgeBlock[pool] = row.block_number;
    if (!state.lastHedgePrice[pool]) {
      state.lastHedgePrice[pool] = {};
    }
    state.lastHedgePrice[pool][token0] = price0;
    state.lastHedgePrice[pool][token1] = price1;
    
    if (!state.lastHedgeTokenAmount[pool]) {
      state.lastHedgeTokenAmount[pool] = { token0: 0, token1: 0 };
    }
    state.lastHedgeTokenAmount[pool].token0 = targetAmount0;
    state.lastHedgeTokenAmount[pool].token1 = targetAmount1;
    
    // Calculate individual deviations for detailed logging
    const deviation0 = this.calculateDeviation(currentInventory.token0, initialInventory.token0);
    const deviation1 = this.calculateDeviation(currentInventory.token1, initialInventory.token1);
  
    // Calculate rebalance cost based on token0 change and price impact ratio
    const token0Change = Math.abs(targetAmount0 - currentInventory.token0);
    const rebalanceCost = token0Change * price0 * this.priceImpactRatio;
  
    // Log rebalance execution with detailed deviation info and rebalance cost
    await this.reportPrinter.logRebalanceExecution(
      pool, 
      row, 
      state,
      currentInventory,
      { token0: targetAmount0, token1: targetAmount1 },
      deviation,
      { deviation0, deviation1, rebalanceCost }
    );
  }

  /**
   * Set the rebalance threshold
   */
  public setRebalanceThreshold(threshold: number): void {
    this.rebalanceThreshold = threshold;
  }

  /**
   * Get the current rebalance threshold
   */
  public getRebalanceThreshold(): number {
    return this.rebalanceThreshold;
  }
}
