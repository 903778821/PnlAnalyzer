import { EventRow, HedgeLog, RebalanceLog, SimulationState, PositionChange } from './types';

export class PnlCalculator {
  private eventRows!: EventRow[];

  constructor(eventRows: EventRow[]) {
    this.eventRows = eventRows;
  }

  /**
   * Compute hedge floating PnL based on price changes since last hedge
   * Formula: -(Current Price - Last Hedge Price) × Initial Hedge Position (SHORT position)
   */
  public computeHedgeFloatingPnl(
    state: SimulationState,
    pool: string,
    row: EventRow
  ): { floatingPnl0: number, floatingPnl1: number, totalFloatingPnl: number } {
    const { token0, token1 } = state.poolTokenMap[pool];
    
    // Current prices
    const currentPrice0 = this.getTokenPrice(token0, row);
    const currentPrice1 = this.getTokenPrice(token1, row);
    
    // Last hedge prices
    const lastHedgePrice0 = state.lastHedgePrice[pool]?.[token0] || currentPrice0;
    const lastHedgePrice1 = state.lastHedgePrice[pool]?.[token1] || currentPrice1;
    
    // Current hedge positions
    const hedgePosition0 = state.hedgePosition[pool]?.[token0] || 0;
    const hedgePosition1 = state.hedgePosition[pool]?.[token1] || 0;

    // Calculate floating PnL (negative sign because hedge is a SHORT position)
    const floatingPnl0 = -(currentPrice0 - lastHedgePrice0) * hedgePosition0;
    const floatingPnl1 = -(currentPrice1 - lastHedgePrice1) * hedgePosition1;
        
    const totalFloatingPnl = floatingPnl0 + floatingPnl1;
    
    return { floatingPnl0, floatingPnl1, totalFloatingPnl };
  }

  public computePnlValue(
    state: SimulationState,
    pool: string,
    positionChange: PositionChange,
    row: EventRow,
    hedgeLogs: HedgeLog[],
    rebalanceLogs: RebalanceLog[],
    currentHedgeCost?: number,
    intermediateTokenOutflowLogs?: any[]
  ): number {
    const { token0, token1 } = state.poolTokenMap[pool];
    const wethPrice = row.price_token0;
    const aeroPrice = row.aero_price;

    // Calculate current inventory values
    const currentPrice0 = this.getTokenPrice(token0, row);
    const currentPrice1 = this.getTokenPrice(token1, row);
    
    // Get current total inventory (wallet + LP position + intermediate)
    const wallet0 = state.wallet[token0] || 0;
    const wallet1 = state.wallet[token1] || 0;
    const lp0 = state.lpPosition[pool]?.[token0] || 0;
    const lp1 = state.lpPosition[pool]?.[token1] || 0;

    // Include intermediate token amounts from row data
    const intermediateToken0 = typeof row.intermediate_token0_out === 'number' ? row.intermediate_token0_out : parseFloat(row.intermediate_token0_out || '0');
    const intermediateToken1 = typeof row.intermediate_token1_out === 'number' ? row.intermediate_token1_out : parseFloat(row.intermediate_token1_out || '0');
    
    const total0 = wallet0 + lp0 + intermediateToken0;
    const total1 = wallet1 + lp1 + intermediateToken1;
    
    // Calculate final value
    const finalValue = total0 * currentPrice0 + total1 * currentPrice1;
    
    // Calculate total value change since last hedge
    const lastHedgeValue = state.lastHedgeValue?.[pool] || 0;
    const totalValueChange = finalValue - lastHedgeValue;

    const currentAeroTotal = this.getTotalAeroSinceLastHedge(pool, row.block_number, state);
    const lastHedgeAero = state.lastHedgeAeroAmount[pool] || 0;
    const aeroRewards = (currentAeroTotal - lastHedgeAero) * aeroPrice;

    const currentTxFeeTotal = this.getTotalTxFeesSinceLastHedge(pool, row.block_number, state);
    const lastHedgeTxFee = state.lastHedgeTxFeeAmount[pool] || 0;
    const txFeeCosts = (currentTxFeeTotal - lastHedgeTxFee) * wethPrice;

    const hedgeCosts = currentHedgeCost || 0;
    
    // Calculate rebalance costs from intermediate token outflow logs
    const rebalanceCosts = (intermediateTokenOutflowLogs || [])
      .filter(log => log.pool === pool && log.block >= state.lastHedgeBlock[pool])
      .reduce((sum, log) => sum + log.cost_usd_equiv, 0);

    // Calculate hedge floating PnL
    const { totalFloatingPnl: hedgeFloatingPnl } = this.computeHedgeFloatingPnl(state, pool, row);

    const totalCost = hedgeCosts + rebalanceCosts + txFeeCosts;
    // Use totalValueChange instead of positionChangePnl
    const netPnl = totalValueChange + aeroRewards + hedgeFloatingPnl - totalCost;

    return netPnl;
  }

  public getPnlBreakdown(
    state: SimulationState,
    pool: string,
    positionChange: PositionChange,
    row: EventRow,
    hedgeLogs: HedgeLog[],
    rebalanceLogs: RebalanceLog[],
    currentHedgeCost?: number,
    previousHedgeBlock?: number,
    intermediateTokenOutflowLogs?: any[]
  ): any {
    const { token0, token1 } = state.poolTokenMap[pool];
    const wethPrice = row.price_token0;
    const aeroPrice = row.aero_price;
    
    // Calculate current inventory values
    const currentPrice0 = this.getTokenPrice(token0, row);
    const currentPrice1 = this.getTokenPrice(token1, row);
    
    // Get current total inventory (wallet + LP position + intermediate)
    const wallet0 = state.wallet[token0] || 0;
    const wallet1 = state.wallet[token1] || 0;
    const lp0 = state.lpPosition[pool]?.[token0] || 0;
    const lp1 = state.lpPosition[pool]?.[token1] || 0;

    // Include intermediate token amounts from row data
    const intermediateToken0 = typeof row.intermediate_token0_out === 'number' ? row.intermediate_token0_out : parseFloat(row.intermediate_token0_out || '0');
    const intermediateToken1 = typeof row.intermediate_token1_out === 'number' ? row.intermediate_token1_out : parseFloat(row.intermediate_token1_out || '0');
    
    const total0 = wallet0 + lp0 + intermediateToken0;
    const total1 = wallet1 + lp1 + intermediateToken1;
    
    // Calculate final value
    const finalValue = total0 * currentPrice0 + total1 * currentPrice1;
    
    // Calculate total value change since last hedge
    const lastHedgeValue = state.lastHedgeValue?.[pool] || 0;
    const totalValueChange = finalValue - lastHedgeValue;
    
    // For first hedge, calculate initial value using initial hedge position and prices
    let initialValueForDisplay = lastHedgeValue;
    if (lastHedgeValue === 0 && state.initialHedgePosition) {
      const initialToken0 = state.initialHedgePosition[token0] || 0;
      const initialToken1 = state.initialHedgePosition[token1] || 0;
      // Use current prices for initial value calculation since we don't have historical prices stored
      initialValueForDisplay = initialToken0 * currentPrice0 + initialToken1 * currentPrice1;
    }

    const currentAeroTotal = this.getTotalAeroSinceLastHedge(pool, row.block_number, state);
    const lastHedgeAero = state.lastHedgeAeroAmount[pool] || 0;
    const aeroRewards = (currentAeroTotal - lastHedgeAero) * aeroPrice;

    const currentTxFeeTotal = this.getTotalTxFeesSinceLastHedge(pool, row.block_number, state);
    const lastHedgeTxFee = state.lastHedgeTxFeeAmount[pool] || 0;
    const txFeeCosts = (currentTxFeeTotal - lastHedgeTxFee) * wethPrice;

    const hedgeCosts = currentHedgeCost || 0;
    
    // Calculate rebalance costs from intermediate token outflow logs
    const rebalanceCosts = (intermediateTokenOutflowLogs || [])
      .filter(log => log.pool === pool && log.block >= state.lastHedgeBlock[pool])
      .reduce((sum, log) => sum + log.cost_usd_equiv, 0);

    // Calculate hedge floating PnL
    const { floatingPnl0, floatingPnl1, totalFloatingPnl: hedgeFloatingPnl } = this.computeHedgeFloatingPnl(state, pool, row);

    return {
      totalValueChange, // Replace positionChangePnl with totalValueChange
      finalValue,
      initialValue: initialValueForDisplay, // Use calculated initial value for display
      aeroAmount: currentAeroTotal - lastHedgeAero,
      aeroRewards,
      txFeeAmount: currentTxFeeTotal - lastHedgeTxFee,
      txFeeCosts,
      hedgeCosts,
      rebalanceCosts,
      hedgeFloatingPnl,
      floatingPnl0,
      floatingPnl1,
      totalCost: hedgeCosts + rebalanceCosts + txFeeCosts,
      netPnl: totalValueChange + hedgeFloatingPnl + aeroRewards - (hedgeCosts + rebalanceCosts + txFeeCosts),
      // Add position change information for logging
      positionChange: {
        delta0: positionChange.delta0,
        delta1: positionChange.delta1
      },
      detailedTxFees: this.getDetailedTxFeesSinceLastHedge(pool, row.block_number, state),
      detailedAeroRewards: this.getDetailedAeroSinceLastHedge(pool, row.block_number, state)
    };
  }

  private getTokenPrice(tokenAddress: string, row: EventRow): number {
    if (tokenAddress === row.token0_address) {
      return row.price_token0;
    } else if (tokenAddress === row.token1_address) {
      return row.price_token1;
    } else {
      return 0;
    }
  }

  private getTotalAeroSinceLastHedge(pool: string, currentBlock: number, state: SimulationState): number {
    const lastHedgeBlock = state.lastHedgeBlock[pool] || 0;

    return this.eventRows
      .filter(row => row.pool_address === pool && row.block_number > lastHedgeBlock && row.block_number <= currentBlock)
      .reduce((sum, row) => sum + (row.amount_aero || 0), 0);
  }

  private getTotalTxFeesSinceLastHedge(pool: string, currentBlock: number, state: SimulationState): number {
    const lastHedgeBlock = state.lastHedgeBlock[pool] || 0;

    return this.eventRows
      .filter(row => row.pool_address === pool && row.block_number > lastHedgeBlock && row.block_number <= currentBlock)
      .reduce((sum, row) => sum + (row.tx_fee_eth || 0), 0);
  }

  // NEW: Get detailed transaction list for logging
  public getDetailedTxFeesSinceLastHedge(pool: string, currentBlock: number, state: SimulationState): any[] {
    const lastHedgeBlock = state.lastHedgeBlock[pool] || 0;

    return this.eventRows
      .filter(row => row.pool_address === pool && row.block_number > lastHedgeBlock && row.block_number <= currentBlock)
      .filter(row => (row.tx_fee_eth || 0) > 0)
      .map(row => ({
        txHash: row.tx_hash,
        block: row.block_number,
        txFeeEth: row.tx_fee_eth || 0,
        eventType: row.event_type
      }));
  }

  // NEW: Get detailed AERO rewards list for logging
  public getDetailedAeroSinceLastHedge(pool: string, currentBlock: number, state: SimulationState): any[] {
    const lastHedgeBlock = state.lastHedgeBlock[pool] || 0;

    return this.eventRows
      .filter(row => row.pool_address === pool && row.block_number > lastHedgeBlock && row.block_number <= currentBlock)
      .filter(row => (row.amount_aero || 0) > 0)
      .map(row => ({
        txHash: row.tx_hash,
        block: row.block_number,
        aeroAmount: row.amount_aero || 0,
        eventType: row.event_type
      }));
  }

  /**
   * P_avg_final = (P_avg_T0 * Q_T0 + Σ(P_i * ΔQ_i)) / (Q_T0 + ΣΔQ_i)
   * 
   * Where:
   * - P_avg_T0: Price at last hedge (T0)
   * - Q_T0: Position quantity after last hedge
   * - P_i: Price at event i
   * - ΔQ_i: Position change at event i
   */
  public calculateWeightedAveragePrice(
    state: SimulationState,
    pool: string,
    tokenAddress: string,
    currentBlock: number
  ): number {
    const lastHedgeBlock = state.lastHedgeBlock[pool] || 0;
    
    // Get events between last hedge and current block
    const relevantEvents = this.eventRows.filter(row => 
      row.pool_address === pool && 
      row.block_number > lastHedgeBlock && 
      row.block_number <= currentBlock
    );
    
    if (relevantEvents.length === 0) {
      // No events since last hedge, use current price
      const currentEvent = this.eventRows.find(row => row.block_number === currentBlock);
      return currentEvent ? this.getTokenPrice(tokenAddress, currentEvent) : 0;
    }
    
    // Get last hedge position and price (P_avg_T0, Q_T0)
    const lastHedgePrice = (state.lastHedgePrice[pool] && state.lastHedgePrice[pool][tokenAddress]) 
      ? state.lastHedgePrice[pool][tokenAddress] 
      : (() => {
          // Fallback: try to find price from event data
          const lastHedgeEvent = this.eventRows.find(row => row.block_number === lastHedgeBlock);
          return lastHedgeEvent ? this.getTokenPrice(tokenAddress, lastHedgeEvent) : 0;
        })();
    
    // Get position after last hedge (Q_T0)
    const { token0, token1 } = state.poolTokenMap[pool];
    const isToken0 = tokenAddress === token0;
    const lastHedgePosition = state.lastHedgeTokenAmount[pool] ? 
      (isToken0 ? state.lastHedgeTokenAmount[pool].token0 : state.lastHedgeTokenAmount[pool].token1) : 0;
    
    // Calculate weighted sum: P_avg_T0 * Q_T0 + Σ(P_i * ΔQ_i)
    let weightedSum = lastHedgePrice * lastHedgePosition;
    let totalQuantityChange = lastHedgePosition;
    
    // Process each event to calculate position changes and weighted prices
    let previousTotalPosition = lastHedgePosition;
    
    for (const event of relevantEvents) {
      const eventPrice = this.getTokenPrice(tokenAddress, event);
      
      // Calculate current total position from wallet + LP position
      const currentWalletAmount = isToken0 ? 
        (state.wallet[token0] || 0) : (state.wallet[token1] || 0);
      const currentLpAmount = isToken0 ? 
        (state.lpPosition[pool] && state.lpPosition[pool][token0] || 0) : 
        (state.lpPosition[pool] && state.lpPosition[pool][token1] || 0);
      const currentTotalPosition = currentWalletAmount + currentLpAmount;
      
      // Calculate position change (ΔQ_i)
      const positionChange = currentTotalPosition - previousTotalPosition;
      
      // Add to weighted sum: P_i * ΔQ_i
      weightedSum += eventPrice * positionChange;
      totalQuantityChange += positionChange;
      
      previousTotalPosition = currentTotalPosition;
    }
    
    // Calculate final weighted average price
    if (Math.abs(totalQuantityChange) < 1e-10) {
      // If total quantity is effectively zero, return current price
      const currentEvent = relevantEvents[relevantEvents.length - 1];
      return this.getTokenPrice(tokenAddress, currentEvent);
    }
    
    return weightedSum / totalQuantityChange;
  }

  /**
   * Get detailed calculation breakdown for weighted average price
   * Returns all the components used in the calculation for verification
   */
  public getWeightedAveragePriceBreakdown(
    state: SimulationState,
    pool: string,
    tokenAddress: string,
    currentBlock: number,
    historicalStateProvider?: (blockNumber: number) => { wallet0: number, wallet1: number, lp0: number, lp1: number } | null
  ): {
    avgPrice: number;
    lastHedgeBlock: number;
    lastHedgePrice: number;
    lastHedgePosition: number;
    eventCount: number;
    weightedSum: number;
    totalQuantity: number;
    events: Array<{
      block: number;
      price: number;
      positionChange: number;
      contribution: number;
    }>;
  } {
    const lastHedgeBlock = state.lastHedgeBlock[pool] || 0;
    
    // Get events between last hedge and current block, group by block to avoid duplicates
    const allRelevantEvents = this.eventRows.filter(row => 
      row.pool_address === pool && 
      row.block_number > lastHedgeBlock && 
      row.block_number <= currentBlock
    );
    
    // Group events by block number to avoid processing same block multiple times
    const eventsByBlock = new Map<number, any[]>();
    for (const event of allRelevantEvents) {
      const blockNum = event.block_number;
      if (!eventsByBlock.has(blockNum)) {
        eventsByBlock.set(blockNum, []);
      }
      eventsByBlock.get(blockNum)!.push(event);
    }
    
    // Get unique blocks in order
    const uniqueBlocks = Array.from(eventsByBlock.keys()).sort((a, b) => a - b);
    
    // Get last hedge position and price (P_avg_T0, Q_T0)
    // CRITICAL FIX: Use saved hedge price from state instead of searching event data
    // This prevents incorrect zero prices when hedge block is not found in events
    const lastHedgePrice = (state.lastHedgePrice[pool] && state.lastHedgePrice[pool][tokenAddress]) 
      ? state.lastHedgePrice[pool][tokenAddress] 
      : (() => {
          // Fallback: try to find price from event data
          const lastHedgeEvent = this.eventRows.find(row => row.block_number === lastHedgeBlock);
          return lastHedgeEvent ? this.getTokenPrice(tokenAddress, lastHedgeEvent) : 0;
        })();
    
    // Get position after last hedge (Q_T0)
    const { token0, token1 } = state.poolTokenMap[pool];
    const isToken0 = tokenAddress === token0;
    const lastHedgePosition = state.lastHedgeTokenAmount[pool] ? 
      (isToken0 ? state.lastHedgeTokenAmount[pool].token0 : state.lastHedgeTokenAmount[pool].token1) : 0;
    
    // Calculate weighted sum: P_avg_T0 * Q_T0 + Σ(P_i * ΔQ_i)
    let weightedSum = lastHedgePrice * lastHedgePosition;
    let totalQuantityChange = lastHedgePosition;
    
    const eventDetails: Array<{
      block: number;
      price: number;
      positionChange: number;
      contribution: number;
    }> = [];
    
    const blockPositions = new Map<number, number>();
    
    // CRITICAL FIX: Use historical state provider if available, otherwise fall back to EventRow data
    if (historicalStateProvider) {
      // Use the provided historical state data (this is the correct approach)
      for (const blockNum of uniqueBlocks) {
        const historicalState = historicalStateProvider(blockNum);
        if (historicalState) {
          const total0 = historicalState.wallet0 + historicalState.lp0;
          const total1 = historicalState.wallet1 + historicalState.lp1;
          blockPositions.set(blockNum, isToken0 ? total0 : total1);
        } else {
          // Fallback to 0 if no historical state available
          blockPositions.set(blockNum, 0);
        }
      }
    } else {     
      for (const blockNum of uniqueBlocks) {
        const blockEvents = eventsByBlock.get(blockNum)!;
        const finalEvent = blockEvents[blockEvents.length - 1];
        
        const wallet0 = finalEvent.wallet_amount_token0 || 0;
        const wallet1 = finalEvent.wallet_amount_token1 || 0;
        const lp0 = finalEvent.lp_position_amount_token0 || 0;
        const lp1 = finalEvent.lp_position_amount_token1 || 0;
        
        const total0 = wallet0 + lp0;
        const total1 = wallet1 + lp1;
        
        blockPositions.set(blockNum, isToken0 ? total0 : total1);
      }
    }
    
    // Debug output
    for (const blockNum of uniqueBlocks) {
      const total = blockPositions.get(blockNum) || 0;

    }
    
    // Now calculate position changes between consecutive blocks
    for (let i = 0; i < uniqueBlocks.length; i++) {
      const blockNum = uniqueBlocks[i];
      const blockEvents = eventsByBlock.get(blockNum)!;
      const representativeEvent = blockEvents[blockEvents.length - 1];
      const eventPrice = this.getTokenPrice(tokenAddress, representativeEvent);
      
      const currentTotalPosition = blockPositions.get(blockNum)!;
      
      // Get previous block's position - this is the key fix
      let previousTotalPosition = 0;
      if (i > 0) {
        // Use previous block in the list
        const prevBlockNum = uniqueBlocks[i - 1];
        previousTotalPosition = blockPositions.get(prevBlockNum)!;
      } else {
        // For first block, use the last hedge position (from the state, not from event data)
        previousTotalPosition = lastHedgePosition;
      }
      
      // Calculate position change (ΔQ_i) = current total - previous total
      const blockPositionChange = currentTotalPosition - previousTotalPosition;
      const contribution = eventPrice * blockPositionChange;
      
      // Debug logging for specific blocks
      if (blockNum === 33118972 || blockNum === 33118970) {

      }
      
      eventDetails.push({
        block: blockNum,
        price: eventPrice,
        positionChange: blockPositionChange,
        contribution: contribution
      });
      
      // Add to weighted sum: P_i * ΔQ_i
      weightedSum += contribution;
      totalQuantityChange += blockPositionChange;
    }
    
    // Calculate final weighted average price
    const avgPrice = Math.abs(totalQuantityChange) < 1e-10 ? 
      (uniqueBlocks.length > 0 ? this.getTokenPrice(tokenAddress, eventsByBlock.get(uniqueBlocks[uniqueBlocks.length - 1])![0]) : 0) :
      weightedSum / totalQuantityChange;
    
    return {
      avgPrice,
      lastHedgeBlock,
      lastHedgePrice,
      lastHedgePosition,
      eventCount: uniqueBlocks.length,
      weightedSum,
      totalQuantity: totalQuantityChange,
      events: eventDetails
    };
  }

  public updateCumulativeTracking(
    state: SimulationState,
    pool: string,
    block: number
  ): void {
    state.lastHedgeAeroAmount[pool] = this.getTotalAeroSinceLastHedge(pool, block, state);
    state.lastHedgeTxFeeAmount[pool] = this.getTotalTxFeesSinceLastHedge(pool, block, state);
  }

}