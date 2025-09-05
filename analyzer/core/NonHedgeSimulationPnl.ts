import { EventRow, SimulationState } from './types';
import { NonHedgeReportPrinter } from './NonHedgeReportPrinter';
import { Parser } from './Parser';
import { logger } from './Logger';
import { NonHedgeRebalanceManager } from './NonHedgeRebalanceManager';

/**
 * NonHedgeSimulationPnl - Simplified simulation for non-hedge mode
 * Contains all rebalance logic and state management for non-hedge LP bot simulation
 * Incorporates key functionality from NonHedgeManager without dependencies
 */
export class NonHedgeSimulationPnl {
  private state!: SimulationState;
  private reportPrinter: NonHedgeReportPrinter;
  private parser: Parser;
  private rebalanceManager: NonHedgeRebalanceManager;
  
  // Position tracking for weighted average calculation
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
  private finalPnlCalculated: Set<string> = new Set();
  
  constructor(
    private botContract: string,
    private startBlock: number,
    private endBlock: number,
    private logsDirectory: string,
    private chainName: string,
    priceImpactRatio?: number
  ) {
    this.parser = new Parser(chainName);
    this.reportPrinter = new NonHedgeReportPrinter(logsDirectory, chainName);
    this.rebalanceManager = new NonHedgeRebalanceManager(this.reportPrinter, priceImpactRatio);
    this.initializeState();
  }

  private initializeState(): void {
    this.state = {
      poolTokenMap: {},
      wallet: {},
      lpPosition: {},
      hedgePosition: {},
      initialHedgePosition: {},
      lastHedgeBlock: {},
      initialHedgeBlock: {},
      lastHedgePrice: {},
      initialHedgePrice: {},
      lastHedgeTokenAmount: {},
      initialInventory: {},
      lastHedgeAeroAmount: {},
      lastHedgeTxFeeAmount: {},
      lastHedgeValue: {},
      cumulativeAeroEarned: {},
      cumulativeTxFeesEth: {},
      tokenSymbols: {}
    };
  }

  /**
   * Run the complete non-hedge simulation
   */
  public async run(eventRows: EventRow[]): Promise<void> {
    this.reportPrinter.logInitialization(this.botContract, this.startBlock, this.endBlock, 0, 0);
    
    // Initialize pools and tokens from first events
    await this.initializePoolsFromEvents(eventRows);
    
    // Process all events sequentially
    for (const row of eventRows) {
      await this.processEvent(row);
    }
    
    // Calculate final PnL for each pool
    if (eventRows.length > 0) {
      const finalRow = eventRows[eventRows.length - 1];
      for (const pool in this.state.poolTokenMap) {
        this.calculateFinalPnl(pool, finalRow);
      }
    }
    
    this.reportPrinter.finalizationAndExport();
  }

  private async initializePoolsFromEvents(eventRows: EventRow[]): Promise<void> {
    const pools = new Set<string>();
    
    // Discover all pools and tokens
    for (const row of eventRows) {
      if (row.pool_address && !pools.has(row.pool_address)) {
        pools.add(row.pool_address);
        
        // Initialize pool token mapping
        this.state.poolTokenMap[row.pool_address] = {
          token0: row.token0_address || '',
          token1: row.token1_address || ''
        };
        
        // Initialize LP positions
        this.state.lpPosition[row.pool_address] = {};
        
        // Initialize token symbols - will be populated dynamically
        await this.populateTokenSymbols(row.token0_address || '', row.token1_address || '');
      }
    }
  }

  /**
   * Populate token symbols using Parser
   */
  private async populateTokenSymbols(token0Address: string, token1Address: string): Promise<void> {
    if (token0Address && !this.state.tokenSymbols[token0Address]) {
      try {
        const symbol0 = await this.parser.getTokenSymbol(token0Address);
        this.state.tokenSymbols[token0Address] = symbol0;
      } catch (error) {
        logger.warn(`Failed to get symbol for token0 ${token0Address}:`, error);
        this.state.tokenSymbols[token0Address] = 'Token0';
      }
    }
    
    if (token1Address && !this.state.tokenSymbols[token1Address]) {
      try {
        const symbol1 = await this.parser.getTokenSymbol(token1Address);
        this.state.tokenSymbols[token1Address] = symbol1;
      } catch (error) {
        logger.warn(`Failed to get symbol for token1 ${token1Address}:`, error);
        this.state.tokenSymbols[token1Address] = 'Token1';
      }
    }
  }

  // Normalize precision for price and amount calculations
  private normalizePrecision(value: number): number {
    return Math.round(value * 1e6) / 1e6; // 6 decimal places precision
  }

  private async processEvent(row: EventRow): Promise<void> {
    const pool = row.pool_address;
    if (!pool || !this.state.poolTokenMap[pool]) return;

    // Normalize all price and amount fields to ensure calculation consistency
    row.price_token0 = this.normalizePrecision(row.price_token0 || 0);
    row.price_token1 = this.normalizePrecision(row.price_token1 || 0);
    row.wallet_amount_token0 = this.normalizePrecision(row.wallet_amount_token0 || 0);
    row.wallet_amount_token1 = this.normalizePrecision(row.wallet_amount_token1 || 0);
    row.lp_position_amount_token0 = this.normalizePrecision(row.lp_position_amount_token0 || 0);
    row.lp_position_amount_token1 = this.normalizePrecision(row.lp_position_amount_token1 || 0);

    const { token0, token1 } = this.state.poolTokenMap[pool];
    const block = row.block_number;

    // Initialize hedge position if not exists (for tracking initial position)
    const hedge0 = this.state.hedgePosition[pool]?.[token0] || 0;
    const hedge1 = this.state.hedgePosition[pool]?.[token1] || 0;
    if (Math.abs(hedge0) < 1e-10 && Math.abs(hedge1) < 1e-10) {
      // For initial position calculation, we need to determine what the actual starting inventory is
      // For remove events, this would be wallet + remove amounts (since the remove amounts came from LP position)
      // For add/swap events, this would be wallet + LP position
      
      // Get initial inventory values directly from EventRow, regardless of event type
      const walletToken0 = row.wallet_amount_token0 || 0;
      const walletToken1 = row.wallet_amount_token1 || 0;
      const lpToken0 = row.lp_position_amount_token0 || 0;
      const lpToken1 = row.lp_position_amount_token1 || 0;
      
      // Calculate total inventory (wallet + LP position) - this is always the correct formula
      const initialToken0 = walletToken0 + lpToken0;
      const initialToken1 = walletToken1 + lpToken1;
      
      // Update wallet and LP positions in state based on current event
      this.state.wallet[token0] = row.wallet_amount_token0 || 0;
      this.state.wallet[token1] = row.wallet_amount_token1 || 0;
      if (!this.state.lpPosition[pool]) {
        this.state.lpPosition[pool] = {};
      }
      this.state.lpPosition[pool][token0] = row.lp_position_amount_token0 || 0;
      this.state.lpPosition[pool][token1] = row.lp_position_amount_token1 || 0;
      
      // Initialize hedge position using calculated initial inventory
      await this.initializeHedgePosition(pool, token0, token1, initialToken0, initialToken1, block, row);
      
      // Initialize last known position
      this.lastKnownPosition[pool] = { token0: initialToken0, token1: initialToken1 };
    } else {
      // Calculate current inventory for subsequent processing
      const currentInventory = this.getCurrentInventory(pool);
      const inv0 = currentInventory.token0;
      const inv1 = currentInventory.token1;
      
      // Track position changes for weighted average calculation
      this.trackPositionChange(pool, token0, token1, block, row, inv0, inv1);
    }

    // Accumulate TX fees for this transaction
    if (row.tx_fee_eth && row.tx_fee_eth > 0) {
      this.reportPrinter.addTxFees(pool, row.tx_fee_eth);
    }

    // Accumulate AERO rewards for this transaction
    if (row.amount_aero && row.amount_aero > 0) {
      if (!this.state.cumulativeAeroEarned[pool]) {
        this.state.cumulativeAeroEarned[pool] = 0;
      }
      this.state.cumulativeAeroEarned[pool] += row.amount_aero;
    }

    // Process the event
    switch (row.event_type) {
      case 'add':
        this.handleAddEvent(pool, row, token0, token1);
        break;
      case 'remove':
        this.handleRemoveEvent(pool, row, token0, token1);
        break;
      case 'swap':
        this.handleSwapEvent(pool, row, token0, token1);
        break;
      case 'add_remove_same_block':
        this.handleAddRemoveSameBlockEvent(pool, row, token0, token1);
        break;
    }

    // Check rebalance after any event that can change position (add, remove, swap, add_remove_same_block)
    if (row.event_type === 'add' || row.event_type === 'remove' || row.event_type === 'swap' || row.event_type === 'add_remove_same_block') {
      await this.checkAndExecuteRebalance(pool, row);
    }
  }

  private handleAddEvent(pool: string, row: EventRow, token0: string, token1: string): void {
    // Update LP positions
    this.state.lpPosition[pool][token0] = row.lp_position_amount_token0 || 0;
    this.state.lpPosition[pool][token1] = row.lp_position_amount_token1 || 0;
    
    // Update wallet amounts
    this.state.wallet[token0] = row.wallet_amount_token0 || 0;
    this.state.wallet[token1] = row.wallet_amount_token1 || 0;
    
    // Log the ADD event
    this.reportPrinter.logAddEvent(pool, row, this.state);
    
    // Rebalance check moved to processEvent method
  }

  private handleRemoveEvent(pool: string, row: EventRow, token0: string, token1: string): void {
    // Update LP positions (should be 0 after remove)
    this.state.lpPosition[pool][token0] = 0;
    this.state.lpPosition[pool][token1] = 0;
    
    // Update wallet amounts
    this.state.wallet[token0] = row.wallet_amount_token0 || 0;
    this.state.wallet[token1] = row.wallet_amount_token1 || 0;
    
    // Log the REMOVE event
    this.reportPrinter.logRemoveEvent(pool, row, this.state);
  }

  private handleSwapEvent(pool: string, row: EventRow, token0: string, token1: string): void {
    // For swap events involving external tokens (like AERO), only consider changes to pool tokens
    // Update wallet amounts based on the actual changes to token0 and token1 from EventRow
    this.state.wallet[token0] = row.wallet_amount_token0 || 0;
    this.state.wallet[token1] = row.wallet_amount_token1 || 0;
    
    // Log the SWAP event
    this.reportPrinter.logSwapEvent(pool, row, this.state);
  }

  private handleAddRemoveSameBlockEvent(pool: string, row: EventRow, token0: string, token1: string): void {
    // Handle add_remove_same_block event - can be either ADD portion or REMOVE portion
    // Check which type of operation this is based on the amounts present
    
    const hasAdd = (row.add_amount_token0 && row.add_amount_token0 > 0) || (row.add_amount_token1 && row.add_amount_token1 > 0);
    const hasCollect = (row.collect_amount_token0 !== undefined && row.collect_amount_token0 >= 0) || 
                       (row.collect_amount_token1 !== undefined && row.collect_amount_token1 >= 0);
    
    if (hasAdd && !hasCollect) {
      // This is the ADD portion - handle like a regular ADD event
      this.state.lpPosition[pool][token0] = row.lp_position_amount_token0 || 0;
      this.state.lpPosition[pool][token1] = row.lp_position_amount_token1 || 0;
      this.state.wallet[token0] = row.wallet_amount_token0 || 0;
      this.state.wallet[token1] = row.wallet_amount_token1 || 0;
      
    } else if (hasCollect) {
      // This is the COLLECT portion - handle like a regular REMOVE event
      this.state.lpPosition[pool][token0] = row.lp_position_amount_token0 || 0;
      this.state.lpPosition[pool][token1] = row.lp_position_amount_token1 || 0;
      this.state.wallet[token0] = row.wallet_amount_token0 || 0;
      this.state.wallet[token1] = row.wallet_amount_token1 || 0;
      
    } else {
      // Fallback: update with current state
      this.state.lpPosition[pool][token0] = row.lp_position_amount_token0 || 0;
      this.state.lpPosition[pool][token1] = row.lp_position_amount_token1 || 0;
      this.state.wallet[token0] = row.wallet_amount_token0 || 0;
      this.state.wallet[token1] = row.wallet_amount_token1 || 0;
    }
    
    // Log the ADD_REMOVE_SAME_BLOCK event
    this.reportPrinter.logAddRemoveSameBlockEvent(pool, row, this.state);
  }

  private getCurrentInventory(pool: string): { token0: number; token1: number } {
    const { token0, token1 } = this.state.poolTokenMap[pool];
    const wallet0 = this.state.wallet[token0] || 0;
    const wallet1 = this.state.wallet[token1] || 0;
    const lp0 = this.state.lpPosition[pool]?.[token0] || 0;
    const lp1 = this.state.lpPosition[pool]?.[token1] || 0;
    
    return {
      token0: wallet0 + lp0,
      token1: wallet1 + lp1
    };
  }
  
  /**
   * Initialize hedge position for tracking initial position and PnL calculation
   */
  private async initializeHedgePosition(
    pool: string,
    token0: string,
    token1: string,
    inv0: number,
    inv1: number,
    block: number,
    row: EventRow
  ): Promise<void> {
    // Initialize hedge positions equal to current inventory
    if (!this.state.hedgePosition[pool]) {
      this.state.hedgePosition[pool] = {};
    }
    this.state.hedgePosition[pool][token0] = inv0;
    this.state.hedgePosition[pool][token1] = inv1;
    
    // Store initial hedge position for ratio calculations
    this.state.initialHedgePosition[token0] = inv0;
    this.state.initialHedgePosition[token1] = inv1;
    
    // Store initial hedge prices for floating PnL calculation
    if (!this.state.initialHedgePrice[pool]) {
      this.state.initialHedgePrice[pool] = {};
    }
    this.state.initialHedgePrice[pool][token0] = row.price_token0;
    this.state.initialHedgePrice[pool][token1] = row.price_token1;
    
    // Initialize hedge tracking
    this.state.lastHedgeBlock[pool] = block;
    this.state.initialHedgeBlock[pool] = block;
    
    if (!this.state.lastHedgePrice[pool]) {
      this.state.lastHedgePrice[pool] = {};
    }
    this.state.lastHedgePrice[pool][token0] = row.price_token0;
    this.state.lastHedgePrice[pool][token1] = row.price_token1;
    
    if (!this.state.lastHedgeTokenAmount[pool]) {
      this.state.lastHedgeTokenAmount[pool] = { token0: 0, token1: 0 };
    }
    this.state.lastHedgeTokenAmount[pool].token0 = inv0;
    this.state.lastHedgeTokenAmount[pool].token1 = inv1;
    
    // Initialize cumulative tracking
    this.state.lastHedgeAeroAmount[pool] = this.state.cumulativeAeroEarned[pool] || 0;
    this.state.lastHedgeTxFeeAmount[pool] = this.state.cumulativeTxFeesEth[pool] || 0;

    await this.reportPrinter.logInitialNonHedgePosition(pool, block, inv0, inv1, row.price_token0, row.price_token1, this.state);
    
    // Set initial inventory for rebalance calculations
    this.reportPrinter.setInitialInventory(pool, { token0: inv0, token1: inv1 }, row);
  }
  
  /**
   * Track position changes during simulation for weighted average calculation
   */
  private trackPositionChange(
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
   * Get last valid (non-zero) price for a token from position change history
   */
  private getLastValidPrice(pool: string, tokenAddress: string): number {
    // Find the most recent entry with a non-zero price for this token
    for (let i = this.positionChangeHistory.length - 1; i >= 0; i--) {
      const entry = this.positionChangeHistory[i];
      if (entry.pool === pool) {
        if (entry.token0 === tokenAddress && entry.price0 > 0) {
          return entry.price0;
        } else if (entry.token1 === tokenAddress && entry.price1 > 0) {
          return entry.price1;
        }
      }
    }
    return 0; // Default if no valid price found
  }

  private async checkAndExecuteRebalance(pool: string, row: EventRow): Promise<void> {
    await this.rebalanceManager.checkAndExecuteRebalance(pool, row, this.state);
  }




  /**
   * Compute position change for non-hedge mode
   */
  private computePositionChange(
    pool: string,
    token0: string,
    token1: string
  ): { delta0: number, delta1: number } {
    // Current total positions (at end time)
    const currentTotal0 = (this.state.wallet[token0] || 0) + (this.state.lpPosition[pool]?.[token0] || 0);
    const currentTotal1 = (this.state.wallet[token1] || 0) + (this.state.lpPosition[pool]?.[token1] || 0);
    
    // Initial total positions (at start time) - use lastHedgeTokenAmount which stores the initial position
    const initialTotal0 = this.state.lastHedgeTokenAmount?.[pool]?.token0 || 0;
    const initialTotal1 = this.state.lastHedgeTokenAmount?.[pool]?.token1 || 0;
    
    // Position delta = current total - initial total
    return {
      delta0: currentTotal0 - initialTotal0,
      delta1: currentTotal1 - initialTotal1
    };
  }
  
  /**
   * Calculate final PnL at the end of simulation
   */
  public calculateFinalPnl(pool: string, finalRow: EventRow): void {
    if (this.finalPnlCalculated.has(pool)) return;
    
    const { token0, token1 } = this.state.poolTokenMap[pool];
    const block = finalRow.block_number;
    
    // Calculate position change for this calculation
    const positionChange = this.computePositionChange(pool, token0, token1);
    
    // Log the final PnL calculation
    this.reportPrinter.logFinalPnl(
      pool,
      block,
      this.state,
      positionChange,
      finalRow
    );
    
    this.finalPnlCalculated.add(pool);
  }
  
  /**
   * Get position change history for a specific token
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
          contribution: positionChange * price
        };
      });
  }

  public getState(): SimulationState {
    return this.state;
  }
}
