import { EventRow, TokenBalance, SimulationState, DetailedInventorySnapshot } from './types';
import { BLOCKCHAIN_CONFIG } from '../dataprocessors/Constants';
import { Parser } from './Parser';
import fs from 'fs';
import path from 'path';
import { log, logger } from './Logger';

/**
 * NonHedgeReportPrinter - Calculation and parameter logic for non-hedge mode
 * Handles all logging, calculations, and state tracking for non-hedge simulation
 */
export class NonHedgeReportPrinter {
  private stateLogFile!: string;
  private pnlLogFile!: string;
  private detailedInventorySnapshots: DetailedInventorySnapshot[] = [];
  private pnlResults: Array<{block: number, triggerReason: string, pnl: number}> = [];
  
  // Initial inventory tracking for rebalance calculations
  private initialInventory: Map<string, { token0: number; token1: number }> = new Map();
  private isInitialPositionSet: Map<string, boolean> = new Map();
  
  // Initial block tracking for APY calculation
  private initialBlock: Map<string, number> = new Map();
  
  // Cumulative rebalance costs tracking
  private cumulativeRebalanceCosts: Map<string, number> = new Map();
  
  // Cumulative TX fees tracking (in ETH)
  private cumulativeTxFees: Map<string, number> = new Map();
  
  // Parser instance for token symbol resolution
  private parser: Parser | null = null;
  
  // Token symbol cache to avoid repeated RPC calls
  private tokenSymbolCache: Map<string, string> = new Map();

  /**
   * Get token symbol using Parser or from cache
   */
  private async getTokenSymbol(tokenAddress: string): Promise<string | null> {
    if (!tokenAddress) return null;
    
    // Check cache first
    if (this.tokenSymbolCache.has(tokenAddress)) {
      return this.tokenSymbolCache.get(tokenAddress)!;
    }
    
    // Try to get from parser
    if (this.parser) {
      try {
        const symbol = await this.parser.getTokenSymbol(tokenAddress);
        this.tokenSymbolCache.set(tokenAddress, symbol);
        return symbol;
      } catch (error) {
        logger.warn(`Failed to get token symbol for ${tokenAddress}:`, error);
      }
    }
    
    return null;
  }

  constructor(logsDirectory: string, chainName?: string) {
    // Ensure logs directory exists
    if (!fs.existsSync(logsDirectory)) {
      fs.mkdirSync(logsDirectory, { recursive: true });
    }
    
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    this.stateLogFile = path.join(logsDirectory, `nonhedge_state_${timestamp}.log`);
    this.pnlLogFile = path.join(logsDirectory, `nonhedge_pnl_${timestamp}.log`);
    
    // Initialize parser if chainName is provided
    if (chainName) {
      try {
        this.parser = new Parser(chainName);
      } catch (error) {
        logger.warn(`Failed to initialize Parser for chain ${chainName}:`, error);
        this.parser = null;
      }
    }
    
    this.initializeLogFiles();
  }

  private initializeLogFiles(): void {
    const stateHeader = `=== NON-HEDGE LP BOT SIMULATION LOG ===\n` +
                       `=====================================\n\n`;
    fs.writeFileSync(this.stateLogFile, stateHeader);
    
    const pnlHeader = `=== NON-HEDGE PnL RESULTS LOG ===\n` +
                      `Format: Block | Trigger Reason | PnL (USD)\n` +
                      `================================================\n\n`;
    fs.writeFileSync(this.pnlLogFile, pnlHeader);
  }

  public writeToStateLog(message: string): void {
    const formattedMessage = `${message}\n`;
    fs.appendFileSync(this.stateLogFile, formattedMessage);
  }

  public writeToPnlLog(message: string): void {
    const formattedMessage = `${message}\n`;
    fs.appendFileSync(this.pnlLogFile, formattedMessage);
  }

  public addPnlResult(block: number, triggerReason: string, pnl: number): void {
    this.pnlResults.push({ block, triggerReason, pnl });
    const pnlMessage = `Block ${block} | ${triggerReason} | $${pnl.toFixed(6)}`;
    this.writeToPnlLog(pnlMessage);
  }

  // Check if initial position is set for a pool
  public isInitialPosition(pool: string): boolean {
    return !this.isInitialPositionSet.get(pool);
  }

  // Set initial position for rebalance calculations
  public setInitialInventory(pool: string, inventory: { token0: number; token1: number }, row: EventRow): void {
    if (!this.isInitialPositionSet.get(pool)) {
      this.initialInventory.set(pool, { ...inventory });
      this.initialBlock.set(pool, row.block_number);
      this.isInitialPositionSet.set(pool, true);
      
      // Note: Initial position logging is handled by NonHedgeSimulationPnl.initializeHedgePosition()
    }
  }

  // Add cumulative rebalance cost for a pool
  public addRebalanceCost(pool: string, cost: number): void {
    const currentCost = this.cumulativeRebalanceCosts.get(pool) || 0;
    this.cumulativeRebalanceCosts.set(pool, currentCost + cost);
  }

  // Get cumulative rebalance costs for a pool
  public getCumulativeRebalanceCosts(pool: string): number {
    return this.cumulativeRebalanceCosts.get(pool) || 0;
  }

  // Add cumulative TX fees for a pool
  public addTxFees(pool: string, fees: number): void {
    const currentFees = this.cumulativeTxFees.get(pool) || 0;
    this.cumulativeTxFees.set(pool, currentFees + fees);
  }

  // Get cumulative TX fees for a pool
  public getCumulativeTxFees(pool: string): number {
    return this.cumulativeTxFees.get(pool) || 0;
  }

  // Normalize precision for price and amount calculations
  private normalizePrecision(value: number): number {
    return Math.round(value * 1e6) / 1e6; // 6 decimal places precision
  }

  // Calculate APY based on block numbers and chain configuration
  private calculateAPY(
    initialValue: number,
    finalValue: number,
    netPnl: number,
    initialBlock: number,
    currentBlock: number,
    chainKey: string
  ): number {
    // Calculate duration in days
    const blockTimeSeconds = chainKey === 'base' ? 2 : 
                           chainKey === 'unichain' ? 1 : 
                           chainKey === 'arbitrum' ? 0.25 : 2; // Default to 2 seconds
    
    const blocksElapsed = currentBlock - initialBlock;
    const durationSeconds = blocksElapsed * blockTimeSeconds;
    const durationDays = durationSeconds / (24 * 60 * 60);
    
    if (initialValue <= 0 || durationDays <= 0) {
      return 0;
    }
    
    // Calculate APY: net pnl / Initial Investment Value / Duration * 365
    const apy = (netPnl / initialValue / durationDays) * 365;
    
    return apy;
  }

 

  public logInitialization(botContract: string, startBlock: number, endBlock: number, deviation: number, heartbeat: number): void {
    const message = `
=== NON-HEDGE SIMULATION INITIALIZATION ===
Bot Contract: ${botContract}
Start Block: ${startBlock}
End Block: ${endBlock}
Heartbeat: ${heartbeat}
Deviation Threshold: ${deviation}
Rebalance Threshold: 10% deviation
Initialization Time: ${new Date().toISOString()}
=============================================`;
    
    this.writeToStateLog(message);
  }

  public getDetailedInventoryData(): DetailedInventorySnapshot[] {
    return this.detailedInventorySnapshots;
  }

  public addInventorySnapshot(snapshot: DetailedInventorySnapshot): void {
    this.detailedInventorySnapshots.push(snapshot);
  }

  public async logInitialNonHedgePosition(pool: string, block: number, inv0: number, inv1: number, price0: number, price1: number, state?: SimulationState): Promise<void> {
    let token0Symbol = 'Token0';
    let token1Symbol = 'Token1';
    
    // Try to get token symbols from state first
    if (state && state.poolTokenMap && state.poolTokenMap[pool] && state.tokenSymbols) {
      const { token0, token1 } = state.poolTokenMap[pool];
      token0Symbol = state.tokenSymbols[token0] || await this.getTokenSymbol(token0) || 'Token0';
      token1Symbol = state.tokenSymbols[token1] || await this.getTokenSymbol(token1) || 'Token1';
    }
    
    const initPositionMsg = `
┌─────────────────────────────────────────────────────────┐
│    🏁 INITIAL NON-HEDGE POSITION SET - BLOCK ${block}     │
├─────────────────────────────────────────────────────────┤
│ Pool: ${pool}
│
│ Initial Inventory:
│   ${token0Symbol}: ${inv0.toFixed(6)}
│   ${token1Symbol}: ${inv1.toFixed(6)}
│
│ Prices:
│   ${token0Symbol}: $${price0.toFixed(6)}
│   ${token1Symbol}: $${price1.toFixed(6)}
└─────────────────────────────────────────────────────────┘`;
    
    this.writeToStateLog(initPositionMsg);
  }

  public finalizationAndExport(): void {
    const completionMessage = `
=== NON-HEDGE SIMULATION COMPLETED ===
==========================================
`;
    
    this.writeToStateLog(completionMessage);
    
    // Finalize the PnL log
    this.finalizePnlLog();
    
    // Print log file paths
    logger.info(`📄 State log saved to: ${this.stateLogFile}`);
    logger.info(`💰 PnL log saved to: ${this.pnlLogFile}`);
  }

  private finalizePnlLog(): void {
    const totalPnl = this.pnlResults.reduce((sum, result) => sum + result.pnl, 0);
    const totalEvents = this.pnlResults.length;
    
    const summary = `
================================================
NON-HEDGE PnL SUMMARY:
Total Events: ${totalEvents}
Total Cumulative PnL: $${totalPnl.toFixed(6)}
Average PnL per Event: $${totalEvents > 0 ? (totalPnl / totalEvents).toFixed(6) : '0.000000'}
================================================`;
    
    this.writeToPnlLog(summary);
    
  }
  

  // Compatibility methods for existing code
  // Store previous state for calculating correct inventory values
  private previousState: {
    [pool: string]: {
      total0: number;
      total1: number;
      lastAddAmount0?: number;
      lastAddAmount1?: number;
      initialInventory0?: number;
      initialInventory1?: number;
      isFirstAdd?: boolean;
      swapChange0?: number;
      swapChange1?: number;
    };
  } = {};

  public logStateSnapshot(
    state: SimulationState,
    block: number,
    pool: string,
    eventType: string,
    deviation: number,
    message?: string,
    extra?: any,
    txHash?: string,
    row?: EventRow
  ): void {
    const { token0, token1 } = state.poolTokenMap[pool];
    const token0Symbol = state.tokenSymbols[token0] || token0.slice(0, 8);
    const token1Symbol = state.tokenSymbols[token1] || token1.slice(0, 8);
    
    // Get LP positions
    const lp0 = state.lpPosition[pool]?.[token0] || 0;
    const lp1 = state.lpPosition[pool]?.[token1] || 0;
    
    // Initialize pool state if not exists (moved to after wallet calculations)

    // Skip empty logs for non-REMOVE, non-SWAP, and non-ADD_REMOVE_SAME_BLOCK events
    if (eventType !== "REMOVE" && eventType !== "SWAP" && eventType !== "ADD_REMOVE_SAME_BLOCK" && lp0 === 0 && lp1 === 0) {
      return;
    }
    
    // Skip duplicate REMOVE logs with zero values
    if (eventType === "REMOVE" && lp0 === 0 && lp1 === 0 && 
        (!row || (!row.collect_amount_token0 && !row.collect_amount_token1))) {
      return;
    }

    // Customize display based on event type
    let lpLabel0 = "LP";
    let lpLabel1 = "LP";
    let lpValue0 = lp0;
    let lpValue1 = lp1;
    
    // Get wallet positions
    const wallet0 = state.wallet[token0] || 0;
    const wallet1 = state.wallet[token1] || 0;
    
    // Initialize pool state if not exists
    if (!this.previousState[pool]) {
      const initialTotal0 = wallet0 + lp0;
      const initialTotal1 = wallet1 + lp1;
      this.previousState[pool] = {
        total0: initialTotal0,
        total1: initialTotal1,
        initialInventory0: initialTotal0,
        initialInventory1: initialTotal1,
        isFirstAdd: true  // This should be true for the first ADD
      };
    }
    
    // Calculate actual total virtual inventory (wallet + LP)
    let total0 = wallet0 + lp0;
    let total1 = wallet1 + lp1;
    
    // Get initial inventory values if available
    const initialInv0 = this.previousState[pool]?.initialInventory0 || 0;
    const initialInv1 = this.previousState[pool]?.initialInventory1 || 0;
    
    if (eventType === "ADD") {
      lpLabel0 = "ADD";
      lpLabel1 = "ADD";
      
      // Use actual ADD amounts from EventRow for display
      lpValue0 = row?.add_amount_token0 || 0;
      lpValue1 = row?.add_amount_token1 || 0;
      
      // Store ADD amounts for future REMOVE calculations
      this.previousState[pool].lastAddAmount0 = lpValue0;
      this.previousState[pool].lastAddAmount1 = lpValue1;
      
      // For ADD events, always preserve previous Total Virtual Inventory values
      // This represents the continuous tracking of the LP strategy's virtual position
      total0 = this.previousState[pool].total0 || 0;
      total1 = this.previousState[pool].total1 || 0;
      
      // Mark that we've processed the first ADD event
      if (this.previousState[pool].isFirstAdd) {
        this.previousState[pool].isFirstAdd = false;
      }
      
      // Note: Do NOT update stored totals here - wait until after logging
      
    } else if (eventType === "REMOVE" && row) {
      lpLabel0 = "COLLECT";
      lpLabel1 = "COLLECT";
      lpValue0 = row.collect_amount_token0 || 0;
      lpValue1 = row.collect_amount_token1 || 0;
      
      // Check if this is the initial REMOVE event (when no previous ADD events have been recorded)
      const prevAddLP0 = this.previousState[pool]?.lastAddAmount0 || 0;
      const prevAddLP1 = this.previousState[pool]?.lastAddAmount1 || 0;
      const hasNoPrevoiusAdd = prevAddLP0 === 0 && prevAddLP1 === 0;
      
      if (hasNoPrevoiusAdd) {
        total0 = wallet0;
        total1 = wallet1;
      } else {
        // For subsequent REMOVE events, use the complex formula:
        // Previous Total Virtual Inventory - Previous ADD amounts + Current COLLECT amounts
        const prevTotal0 = this.previousState[pool]?.total0 || 0;
        const prevTotal1 = this.previousState[pool]?.total1 || 0;
        
        total0 = prevTotal0 - prevAddLP0 + lpValue0;
        total1 = prevTotal1 - prevAddLP1 + lpValue1;
      }
      
      // Update stored totals for tracking purposes
      this.previousState[pool].total0 = total0;
      this.previousState[pool].total1 = total1;
    } else if (eventType === "SWAP" && row) {
      // For SWAP events, check if it's a normal pool swap or involves external tokens
      const prevTotal0 = this.previousState[pool]?.total0 || 0;
      const prevTotal1 = this.previousState[pool]?.total1 || 0;
      const token0Lower = token0.toLowerCase();
      const token1Lower = token1.toLowerCase();
      const swapInAddr = row.swap_token_in_address?.toLowerCase();
      const swapOutAddr = row.swap_token_out_address?.toLowerCase();
      
      // Check if this is a normal pool swap (both tokens are pool tokens)
      const isPoolSwap = (swapInAddr === token0Lower || swapInAddr === token1Lower) && 
                        (swapOutAddr === token0Lower || swapOutAddr === token1Lower) &&
                        swapInAddr !== swapOutAddr;
      
      if (isPoolSwap) {
        // Normal pool swap: apply the standard swap logic
        if (swapInAddr === token0Lower) {
          // Swapping token0 for token1: decrease token0, increase token1
          total0 = prevTotal0 - row.swap_amount_in;
          total1 = prevTotal1 + row.swap_amount_out;
        } else if (swapInAddr === token1Lower) {
          // Swapping token1 for token0: decrease token1, increase token0
          total0 = prevTotal0 + row.swap_amount_out;
          total1 = prevTotal1 - row.swap_amount_in;
        }
      } else {
        // External token swap: only one of the tokens is a pool token
        if (swapOutAddr === token0Lower) {
          // Receiving token0, increase token0 inventory
          total0 = prevTotal0 + row.swap_amount_out;
          total1 = prevTotal1;
        } else if (swapOutAddr === token1Lower) {
          // Receiving token1, increase token1 inventory
          total0 = prevTotal0;
          total1 = prevTotal1 + row.swap_amount_out;
        } else if (swapInAddr === token0Lower) {
          // Sending token0, decrease token0 inventory
          total0 = prevTotal0 - row.swap_amount_in;
          total1 = prevTotal1;
        } else if (swapInAddr === token1Lower) {
          // Sending token1, decrease token1 inventory
          total0 = prevTotal0;
          total1 = prevTotal1 - row.swap_amount_in;
        } else {
          // Neither swap token is a pool token, maintain previous totals
          total0 = prevTotal0;
          total1 = prevTotal1;
        }
      }
      
      // Store the changes for display in the log message
      this.previousState[pool].swapChange0 = total0 - prevTotal0;
      this.previousState[pool].swapChange1 = total1 - prevTotal1;
      
      // Update stored totals for tracking purposes
      this.previousState[pool].total0 = total0;
      this.previousState[pool].total1 = total1;
      
    } else if (eventType === "ADD_REMOVE_SAME_BLOCK") {
      // For ADD_REMOVE_SAME_BLOCK events, handle ADD and COLLECT portions separately
      const prevTotal0 = this.previousState[pool]?.total0 || 0;
      const prevTotal1 = this.previousState[pool]?.total1 || 0;
      
      if (message === 'ADD_PORTION') {
        // For ADD portion, use ADD amounts and update Total Virtual Inventory accordingly
        lpLabel0 = "ADD";
        lpLabel1 = "ADD";
        lpValue0 = row?.add_amount_token0 || 0;
        lpValue1 = row?.add_amount_token1 || 0;
        
        // For ADD portion: Total Virtual Inventory stays the same as before
        // because the ADD is offset by the subsequent REMOVE in the same block
        total0 = prevTotal0;
        total1 = prevTotal1;
        
        // Store ADD amounts for COLLECT calculation
        this.previousState[pool].lastAddAmount0 = lpValue0;
        this.previousState[pool].lastAddAmount1 = lpValue1;
        
      } else if (message === 'COLLECT_PORTION') {
        // For COLLECT portion, use COLLECT amounts and calculate final Total Virtual Inventory
        lpLabel0 = "COLLECT";
        lpLabel1 = "COLLECT";
        
        // Always use collect_amount for COLLECT operations
        lpValue0 = row?.collect_amount_token0 || 0;
        lpValue1 = row?.collect_amount_token1 || 0;
        
        // For COLLECT portion: Calculate Total Virtual Inventory as:
        // Previous Total - Previous ADD + Current COLLECT
        // This handles the net effect of ADD followed by COLLECT
        const prevAddLP0 = this.previousState[pool]?.lastAddAmount0 || 0;
        const prevAddLP1 = this.previousState[pool]?.lastAddAmount1 || 0;
        
        total0 = prevTotal0 - prevAddLP0 + lpValue0;
        total1 = prevTotal1 - prevAddLP1 + lpValue1;
        
        // Update stored totals for tracking purposes
        this.previousState[pool].total0 = total0;
        this.previousState[pool].total1 = total1;
      } else {
        // Fallback: use current wallet + LP
        total0 = wallet0 + lp0;
        total1 = wallet1 + lp1;
      }
      
    } else if (eventType === "REBALANCE") {
      total0 = wallet0 + lp0;
      total1 = wallet1 + lp1;
      
    }

    let logMessage = '';
    
    if (eventType === "REBALANCE") {
      // For REBALANCE events, show the actual before rebalance values
      // These should be the Total Virtual Inventory values from previous ADD/REMOVE events
      const beforeRebalanceTotal0 = this.previousState[pool]?.total0 || 0;
      const beforeRebalanceTotal1 = this.previousState[pool]?.total1 || 0;
      
      // Get prices
      const currentPrice0 = row?.price_token0 || 0;
      const currentPrice1 = row?.price_token1 || 0;
      const beforeRebalanceValue = beforeRebalanceTotal0 * currentPrice0 + beforeRebalanceTotal1 * currentPrice1;
      
      // Calculate initial inventory ratio for display
      const initialPrice0 = state?.initialHedgePrice?.[pool]?.[state?.poolTokenMap?.[pool]?.token0] || currentPrice0;
      const initialPrice1 = state?.initialHedgePrice?.[pool]?.[state?.poolTokenMap?.[pool]?.token1] || currentPrice1;
      const initialValue0 = initialInv0 * initialPrice0;
      const initialValue1 = initialInv1 * initialPrice1;
      const initialTotalValue = initialValue0 + initialValue1;
      
      const targetRatio0 = initialTotalValue > 0 ? initialValue0 / initialTotalValue : 0.5;
      const targetRatio1 = 1 - targetRatio0;
      
      // Calculate what the target rebalanced position would be
      const targetValue0 = beforeRebalanceValue * targetRatio0;
      const targetValue1 = beforeRebalanceValue * targetRatio1;
      const targetAmount0 = currentPrice0 > 0 ? targetValue0 / currentPrice0 : beforeRebalanceTotal0;
      const targetAmount1 = currentPrice1 > 0 ? targetValue1 / currentPrice1 : beforeRebalanceTotal1;
      
      logMessage = `
┌─────────────────────────────────────────────────────────┐
│ BLOCK ${block} - REBALANCE
├─────────────────────────────────────────────────────────┤
│ Pool: ${pool}
│ Tx Hash: ${txHash || 'N/A'}
│
│ 🔄 POSITION REBALANCING CALCULATION:
│   Before Rebalance (Total Virtual Inventory):
│     ${token0Symbol}: ${beforeRebalanceTotal0.toFixed(6)}
│     ${token1Symbol}: ${beforeRebalanceTotal1.toFixed(6)}
│     Total Value: $${beforeRebalanceValue.toFixed(6)}
│
│   Initial Inventory Ratio:
│     ${token0Symbol}: ${initialInv0.toFixed(6)} × $${initialPrice0.toFixed(6)} = $${initialValue0.toFixed(6)} (${(targetRatio0 * 100).toFixed(6)}%)
│     ${token1Symbol}: ${initialInv1.toFixed(6)} × $${initialPrice1.toFixed(6)} = $${initialValue1.toFixed(6)} (${(targetRatio1 * 100).toFixed(6)}%)
│
│   Target Rebalanced Position:
│     ${token0Symbol}: $${targetValue0.toFixed(6)} ÷ $${currentPrice0.toFixed(6)} = ${targetAmount0.toFixed(6)}
│     ${token1Symbol}: $${targetValue1.toFixed(6)} ÷ $${currentPrice1.toFixed(6)} = ${targetAmount1.toFixed(6)}
│
│ ${token0Symbol}:
│   LP: ${lp0.toFixed(6)}
│   Total Virtual Inventory: ${total0.toFixed(6)}
│
│ ${token1Symbol}:
│   LP: ${lp1.toFixed(6)}
│   Total Virtual Inventory: ${total1.toFixed(6)}
└─────────────────────────────────────────────────────────┘
`;
    } else if (eventType === "SWAP" && row) {
      // For SWAP events involving external tokens, only show the net effect on pool tokens
      // Use the pre-calculated change values that were stored during SWAP processing
      const change0 = this.previousState[pool]?.swapChange0 || 0;
      const change1 = this.previousState[pool]?.swapChange1 || 0;
      
      logMessage = `
┌─────────────────────────────────────────────────────────┐
│ BLOCK ${block} - ${eventType}
├─────────────────────────────────────────────────────────┤
│ Pool: ${pool}
│ Tx Hash: ${txHash || 'N/A'}
│
│ 🔄 SWAP NET EFFECT ON POOL TOKENS:
│   ${token0Symbol} Change: ${change0 >= 0 ? '+' : ''}${change0.toFixed(6)}
│   ${token1Symbol} Change: ${change1 >= 0 ? '+' : ''}${change1.toFixed(6)}
│
│ ${token0Symbol}:
│   Total Virtual Inventory: ${total0.toFixed(6)}
│
│ ${token1Symbol}:
│   Total Virtual Inventory: ${total1.toFixed(6)}
└─────────────────────────────────────────────────────────┘
`;
    } else {
      // Standard log message for ADD/REMOVE events
      logMessage = `
┌─────────────────────────────────────────────────────────┐
│ BLOCK ${block} - ${eventType}
├─────────────────────────────────────────────────────────┤
│ Pool: ${pool}
│ Tx Hash: ${txHash || 'N/A'}
│
│ ${token0Symbol}:
│   ${lpLabel0}: ${lpValue0.toFixed(6)}
│   Total Virtual Inventory: ${total0.toFixed(6)}
│
│ ${token1Symbol}:
│   ${lpLabel1}: ${lpValue1.toFixed(6)}
│   Total Virtual Inventory: ${total1.toFixed(6)}
└─────────────────────────────────────────────────────────┘
`;
    }
    
    this.writeToStateLog(logMessage);
    
    // Update stored totals after logging for ADD events
    if (eventType === "ADD") {
      // For ADD events, preserve the Total Virtual Inventory values we displayed
      this.previousState[pool].total0 = total0;
      this.previousState[pool].total1 = total1;
    }
    
  }

  public logAddEvent(pool: string, row: EventRow, state: SimulationState): void {
    this.logStateSnapshot(state, row.block_number, pool, 'ADD', 0, undefined, undefined, row.tx_hash, row);
  }

  public logRemoveEvent(pool: string, row: EventRow, state: SimulationState): void {
    this.logStateSnapshot(state, row.block_number, pool, 'REMOVE', 0, undefined, undefined, row.tx_hash, row);
  }

  public logSwapEvent(pool: string, row: EventRow, state: SimulationState): void {
    this.logStateSnapshot(state, row.block_number, pool, 'SWAP', 0, undefined, undefined, row.tx_hash, row);
  }

  public logAddRemoveSameBlockEvent(pool: string, row: EventRow, state: SimulationState): void {
    // For ADD_REMOVE_SAME_BLOCK events, determine which type of operation this is
    const hasAdd = (row.add_amount_token0 && row.add_amount_token0 > 0) || (row.add_amount_token1 && row.add_amount_token1 > 0);
    const hasCollect = (row.collect_amount_token0 !== undefined && row.collect_amount_token0 > 0) || 
                       (row.collect_amount_token1 !== undefined && row.collect_amount_token1 > 0);
    
    if (hasAdd && !hasCollect) {
      // This is an ADD-only portion - log as ADD_PORTION
      this.logStateSnapshot(state, row.block_number, pool, 'ADD_REMOVE_SAME_BLOCK', 0, 'ADD_PORTION', undefined, row.tx_hash, row);
    } else if (hasCollect && !hasAdd) {
      // This is a COLLECT-only portion - log as COLLECT_PORTION
      this.logStateSnapshot(state, row.block_number, pool, 'ADD_REMOVE_SAME_BLOCK', 0, 'COLLECT_PORTION', undefined, row.tx_hash, row);
    } else if (hasAdd && hasCollect) {
      // This has both ADD and COLLECT - log both portions
      this.logStateSnapshot(state, row.block_number, pool, 'ADD_REMOVE_SAME_BLOCK', 0, 'ADD_PORTION', undefined, row.tx_hash, row);
      this.logStateSnapshot(state, row.block_number, pool, 'ADD_REMOVE_SAME_BLOCK', 0, 'COLLECT_PORTION', undefined, row.tx_hash, row);
    } else {
      // Fallback: log as generic ADD_REMOVE_SAME_BLOCK
      this.logStateSnapshot(state, row.block_number, pool, 'ADD_REMOVE_SAME_BLOCK', 0, undefined, undefined, row.tx_hash, row);
    }
  }
  
  public logRebalanceEvent(pool: string, block: number, state: SimulationState): void {
    // Get token symbols if available
    const { token0, token1 } = state.poolTokenMap[pool];
    const token0Symbol = state.tokenSymbols[token0] || token0.slice(0, 8);
    const token1Symbol = state.tokenSymbols[token1] || token1.slice(0, 8);
    
    // Get wallet and LP positions
    const wallet0 = state.wallet[token0] || 0;
    const wallet1 = state.wallet[token1] || 0;
    const lp0 = state.lpPosition[pool]?.[token0] || 0;
    const lp1 = state.lpPosition[pool]?.[token1] || 0;
    
    // Calculate actual total virtual inventory (wallet + LP)
    const total0 = wallet0 + lp0;
    const total1 = wallet1 + lp1;
    
    const initialInv0 = this.previousState[pool]?.initialInventory0 || 0;
    const initialInv1 = this.previousState[pool]?.initialInventory1 || 0;
    
    // Calculate deviation percentages
    const token0Deviation = initialInv0 > 0 ? ((total0 - initialInv0) / initialInv0 * 100) : 0;
    const token1Deviation = initialInv1 > 0 ? ((total1 - initialInv1) / initialInv1 * 100) : 0;
    
    // Format deviation message
    const deviationMessage = `Token0 deviation: ${token0Deviation.toFixed(6)}%, Token1 deviation: ${token1Deviation.toFixed(6)}%`;
    
    // Log rebalance event
    this.logStateSnapshot(state, block, pool, 'REBALANCE', 0, deviationMessage, undefined, undefined, undefined);
  }

  public generateHedgeStatusMessage(state: SimulationState, pool: string, token0: string, token1: string, deviation: number): string {
    return ``;
  }

  public logAfterEventState(pool: string, state: SimulationState, message: string): void {
    this.writeToStateLog(`${message}\n`);
  }

  /**
   * Add rebalance execution logging
   */
  public async logRebalanceExecution(
    pool: string,
    row: EventRow,
    state: SimulationState,
    currentInventory: { token0: number; token1: number },
    targetInventory: { token0: number; token1: number },
    deviation: number,
    deviationDetails?: { deviation0: number; deviation1: number; rebalanceCost?: number }
  ): Promise<void> {
    // Get token symbols and addresses
    const { token0, token1 } = state.poolTokenMap[pool] || {};
    const token0Symbol = state.tokenSymbols?.[token0] || await this.getTokenSymbol(token0) || 'Token0';
    const token1Symbol = state.tokenSymbols?.[token1] || await this.getTokenSymbol(token1) || 'Token1';
    
    // Get initial inventory for target ratio calculation
    const initialInventory = this.getInitialInventory(pool);
    if (!initialInventory) {
      logger.warn(`No initial inventory found for pool ${pool}`);
      return;
    }
    
    // Get current prices from the current block
    const currentPrice0 = row.price_token0 || 0;
    const currentPrice1 = row.price_token1 || 0;
    
    // Get INITIAL prices for calculating fixed target ratio
    const initialPrice0 = state.initialHedgePrice?.[pool]?.[token0] || currentPrice0;
    const initialPrice1 = state.initialHedgePrice?.[pool]?.[token1] || currentPrice1;
    
    // Calculate initial target ratio (based on initial inventory values at INITIAL prices)
    // This ensures we maintain a FIXED VALUE ratio based on initial market conditions
    const initialValue0AtInitialPrice = this.normalizePrecision(initialInventory.token0 * initialPrice0);
    const initialValue1AtInitialPrice = this.normalizePrecision(initialInventory.token1 * initialPrice1);
    const totalInitialValueAtInitialPrice = this.normalizePrecision(initialValue0AtInitialPrice + initialValue1AtInitialPrice);
    const targetRatio0 = totalInitialValueAtInitialPrice > 0 ? initialValue0AtInitialPrice / totalInitialValueAtInitialPrice : 0.5;
    const targetRatio1 = 1 - targetRatio0;
    
    // Calculate current total value and how much needs to be rebalanced
    const currentValue0 = this.normalizePrecision(currentInventory.token0 * currentPrice0);
    const currentValue1 = this.normalizePrecision(currentInventory.token1 * currentPrice1);
    const totalCurrentValue = this.normalizePrecision(currentValue0 + currentValue1);
    
    // Calculate target values and amounts using CURRENT prices
    // To avoid floating-point precision errors, calculate one value precisely and derive the other
    const targetValue0 = this.normalizePrecision(totalCurrentValue * targetRatio0);
    const targetValue1 = this.normalizePrecision(totalCurrentValue - targetValue0); // Ensure exact sum
    const targetAmount0 = currentPrice0 > 0 ? this.normalizePrecision(targetValue0 / currentPrice0) : currentInventory.token0;
    const targetAmount1 = currentPrice1 > 0 ? this.normalizePrecision(targetValue1 / currentPrice1) : currentInventory.token1;
    
    // Calculate rebalancing changes
    const rebalanceChange0 = this.normalizePrecision(targetAmount0 - currentInventory.token0);
    const rebalanceChange1 = this.normalizePrecision(targetAmount1 - currentInventory.token1);
    
    // Determine which token(s) triggered the rebalance
    const deviation0 = deviationDetails?.deviation0 || 0;
    const deviation1 = deviationDetails?.deviation1 || 0;
    const rebalanceCost = deviationDetails?.rebalanceCost || 0;
    
    // Add this rebalance cost to cumulative total
    if (rebalanceCost > 0) {
      this.addRebalanceCost(pool, rebalanceCost);
    }
    
    let triggerInfo = '';
    if (Math.abs(deviation0) >= 0.1 && Math.abs(deviation1) >= 0.1) {
      triggerInfo = `Both ${token0Symbol} (${(deviation0 * 100).toFixed(2)}%) and ${token1Symbol} (${(deviation1 * 100).toFixed(2)}%) exceeded threshold`;
    } else if (Math.abs(deviation0) >= 0.1) {
      triggerInfo = `${token0Symbol} deviation (${(deviation0 * 100).toFixed(2)}%) exceeded 10% threshold`;
    } else if (Math.abs(deviation1) >= 0.1) {
      triggerInfo = `${token1Symbol} deviation (${(deviation1 * 100).toFixed(2)}%) exceeded 10% threshold`;
    } else {
      triggerInfo = `Maximum deviation (${(deviation * 100).toFixed(2)}%) exceeded 10% threshold`;
    }
    
    const logMessage = `
┌─────────────────────────────────────────────────────────┐
│ BLOCK ${row.block_number} - REBALANCE
├─────────────────────────────────────────────────────────┤
│ Pool: ${pool}
│ Tx Hash: ${row.tx_hash || 'N/A'}
│
│ ⚠️  REBALANCE TRIGGER:
│   ${triggerInfo}
│
│ 🎯 TARGET REBALANCED POSITION RATIO (Fixed from Initial):
│   ${token0Symbol}: ${initialInventory.token0.toFixed(6)} × $${initialPrice0.toFixed(6)} = $${initialValue0AtInitialPrice.toFixed(6)} (${(targetRatio0 * 100).toFixed(2)}%)
│   ${token1Symbol}: ${initialInventory.token1.toFixed(6)} × $${initialPrice1.toFixed(6)} = $${initialValue1AtInitialPrice.toFixed(6)} (${(targetRatio1 * 100).toFixed(2)}%)
│   Total Initial Value at Initial Prices: $${totalInitialValueAtInitialPrice.toFixed(6)}
│
│ 📊 BEFORE REBALANCE (Current Total Virtual Inventory):
│   ${token0Symbol}: ${currentInventory.token0.toFixed(6)} (Value: $${currentValue0.toFixed(6)})
│   ${token1Symbol}: ${currentInventory.token1.toFixed(6)} (Value: $${currentValue1.toFixed(6)})
│   Individual Deviations: ${token0Symbol} ${(deviation0 * 100).toFixed(2)}%, ${token1Symbol} ${(deviation1 * 100).toFixed(2)}%
│   Total Current Value: $${totalCurrentValue.toFixed(6)}
│
│ 🔄 REBALANCING CALCULATION PROCESS (Using Current Block Prices):
│   Current ${token0Symbol} Price: $${currentPrice0.toFixed(6)}
│   Current ${token1Symbol} Price: $${currentPrice1.toFixed(6)}
│
│   Target ${token0Symbol} Value: $${totalCurrentValue.toFixed(6)} × ${(targetRatio0 * 100).toFixed(2)}% = $${targetValue0.toFixed(6)}
│   Target ${token0Symbol} Amount: $${targetValue0.toFixed(6)} ÷ $${currentPrice0.toFixed(6)} = ${targetAmount0.toFixed(6)}
│   ${token0Symbol} Change: ${targetAmount0.toFixed(6)} - ${currentInventory.token0.toFixed(6)} = ${rebalanceChange0.toFixed(6)}
│
│   Target ${token1Symbol} Value: $${totalCurrentValue.toFixed(6)} × ${(targetRatio1 * 100).toFixed(2)}% = $${targetValue1.toFixed(6)}
│   Target ${token1Symbol} Amount: $${targetValue1.toFixed(6)} ÷ $${currentPrice1.toFixed(6)} = ${targetAmount1.toFixed(6)}
│   ${token1Symbol} Change: ${targetAmount1.toFixed(6)} - ${currentInventory.token1.toFixed(6)} = ${rebalanceChange1.toFixed(6)}
│
│ ✅ NEW TOTAL VIRTUAL INVENTORY AFTER REBALANCE:
│   ${token0Symbol}: ${targetInventory.token0.toFixed(6)} (Value: $${(targetInventory.token0 * currentPrice0).toFixed(6)})
│   ${token1Symbol}: ${targetInventory.token1.toFixed(6)} (Value: $${(targetInventory.token1 * currentPrice1).toFixed(6)})
│   New Total Value: $${((targetInventory.token0 * currentPrice0) + (targetInventory.token1 * currentPrice1)).toFixed(6)}
│
│ 💸 REBALANCE COST CALCULATION:
│   ${token0Symbol} Change Amount: ${Math.abs(rebalanceChange0).toFixed(6)}
│   ${token0Symbol} Price: $${currentPrice0.toFixed(6)}
│   Price Impact Ratio: 0.05% (0.0005)
│   Rebalance Cost: ${Math.abs(rebalanceChange0).toFixed(6)} × $${currentPrice0.toFixed(6)} × 0.0005 = $${rebalanceCost.toFixed(6)}
└─────────────────────────────────────────────────────────┘
`;
    
    this.writeToStateLog(logMessage);
  }
  
  // Get initial inventory for a pool
  public getInitialInventory(pool: string): { token0: number; token1: number } | undefined {
    return this.initialInventory.get(pool);
  }

  // Get initial block for a pool
  public getInitialBlock(pool: string): number | undefined {
    return this.initialBlock.get(pool);
  }

  // Get current Total Virtual Inventory for rebalance calculation
  public getCurrentTotalVirtualInventory(pool: string): { token0: number; token1: number } {
    if (this.previousState[pool]) {
      return {
        token0: this.previousState[pool].total0 || 0,
        token1: this.previousState[pool].total1 || 0
      };
    }
    return { token0: 0, token1: 0 };
  }

  // Update Total Virtual Inventory after rebalance
  public updateTotalVirtualInventoryAfterRebalance(pool: string, newTotal0: number, newTotal1: number): void {
    if (this.previousState[pool]) {
      this.previousState[pool].total0 = newTotal0;
      this.previousState[pool].total1 = newTotal1;
    }
  }

  
  /**
   * Log detailed non-hedge mode PnL calculation - similar to ReportPrinter.ts
   */
  public async logDetailedNonHedgePnl(
    pool: string,
    block: number,
    state: SimulationState,
    positionChange: { delta0: number, delta1: number },
    row: EventRow
  ): Promise<void> {
    const { token0, token1 } = state.poolTokenMap[pool];
    const token0Symbol = state.tokenSymbols[token0] || await this.getTokenSymbol(token0) || 'Token0';
    const token1Symbol = state.tokenSymbols[token1] || await this.getTokenSymbol(token1) || 'Token1';
    
    // Current positions
    const wallet0 = state.wallet[token0] || 0;
    const wallet1 = state.wallet[token1] || 0;
    const lp0 = state.lpPosition[pool]?.[token0] || 0;
    const lp1 = state.lpPosition[pool]?.[token1] || 0;
    
    // Use the final Total Virtual Inventory from our internal tracking
    // This represents the LP strategy's actual position including fees, excluding external deposits
    const finalTotal0 = this.previousState[pool]?.total0 || (wallet0 + lp0);
    const finalTotal1 = this.previousState[pool]?.total1 || (wallet1 + lp1);
    
    // Get initial hedge positions (for non-hedge mode, these are the REAL initial inventory values)
    // Use our saved initial inventory instead of state values that get updated after rebalance
    const initialInventory = this.getInitialInventory(pool);
    const initialHedge0 = initialInventory?.token0 || 0;
    const initialHedge1 = initialInventory?.token1 || 0;
    
    // Prices
    const currentPrice0 = row.price_token0 || 0;
    const currentPrice1 = row.price_token1 || 0;
    const initialPrice0 = state.initialHedgePrice?.[pool]?.[token0] || 0;
    const initialPrice1 = state.initialHedgePrice?.[pool]?.[token1] || 0;
    
    // Calculate PnL components
    
    // 1. Total Value Change
    const initialValue = this.normalizePrecision(initialHedge0 * initialPrice0 + initialHedge1 * initialPrice1);
    const finalValue = this.normalizePrecision(finalTotal0 * currentPrice0 + finalTotal1 * currentPrice1);
    const totalValueChange = this.normalizePrecision(finalValue - initialValue);
    
    // 2. Hedge Floating PnL (for non-hedge mode, this represents opportunity cost)
    // Formula: -(Current Price - Initial Price) × Initial Position (SHORT position simulation)
    const floatingPnl0 = this.normalizePrecision(-(currentPrice0 - initialPrice0) * initialHedge0);
    const floatingPnl1 = this.normalizePrecision(-(currentPrice1 - initialPrice1) * initialHedge1);
    const hedgeFloatingPnl = this.normalizePrecision(floatingPnl0 + floatingPnl1);
    
    // 3. AERO Rewards (from cumulative data)
    const aeroAmount = state.cumulativeAeroEarned?.[pool] || 0;
    const aeroRewards = this.normalizePrecision(aeroAmount * (row.aero_price || 0));
    
    // 4. TX Fees (cumulative)
    const txFeeAmount = this.getCumulativeTxFees(pool);
    const txFeeCosts = this.normalizePrecision(txFeeAmount * (row.weth_price || 0));
    
    // 5. Rebalance Costs (cumulative)
    const rebalanceCosts = this.getCumulativeRebalanceCosts(pool);
    
    // 6. Hedge Costs (only for non-stablecoins)
    const isToken0Stablecoin = token0Symbol === 'USDT' || token0Symbol === 'USDC';
    const isToken1Stablecoin = token1Symbol === 'USDT' || token1Symbol === 'USDC';
    const hedgeCost0 = isToken0Stablecoin ? 0 : this.normalizePrecision(Math.abs(initialHedge0) * initialPrice0 * 0.0005);
    const hedgeCost1 = isToken1Stablecoin ? 0 : this.normalizePrecision(Math.abs(initialHedge1) * initialPrice1 * 0.0005);
    const hedgeCosts = this.normalizePrecision(hedgeCost0 + hedgeCost1);
    
    // 7. Net PnL
    const recalculatedNetPnl = this.normalizePrecision(totalValueChange + hedgeFloatingPnl + aeroRewards - txFeeCosts - rebalanceCosts - hedgeCosts);
    
    const nonHedgeMsg = `
┌─────────────────────────────────────────────────────────┐
│ BLOCK ${block} - NON-HEDGE MODE (PnL: $${recalculatedNetPnl.toFixed(6)})
├─────────────────────────────────────────────────────────┤
│ Pool: ${pool}
│ Tx Hash: ${row.tx_hash || 'N/A'}
│
│ ${token0Symbol}:
│   Initial Hedge: ${initialHedge0.toFixed(6)}
│
│ ${token1Symbol}:
│   Initial Hedge: ${initialHedge1.toFixed(6)}
│
│ 💱 TOTAL VALUE CHANGE:
│   Initial Inventory: ${initialHedge0.toFixed(6)} ${token0Symbol} + ${initialHedge1.toFixed(6)} ${token1Symbol}
│   Initial Prices: $${initialPrice0.toFixed(6)} + $${initialPrice1.toFixed(6)}
│   Initial Value: ${initialHedge0.toFixed(6)} × $${initialPrice0.toFixed(6)} + ${initialHedge1.toFixed(6)} × $${initialPrice1.toFixed(6)} = $${initialValue.toFixed(6)}
│   
│   Final Inventory Total (Virtual): ${finalTotal0.toFixed(6)} ${token0Symbol} + ${finalTotal1.toFixed(6)} ${token1Symbol}
│   Final Prices: $${currentPrice0.toFixed(6)} + $${currentPrice1.toFixed(6)}
│   Final Value: ${finalTotal0.toFixed(6)} × $${currentPrice0.toFixed(6)} + ${finalTotal1.toFixed(6)} × $${currentPrice1.toFixed(6)} = $${finalValue.toFixed(6)}
│   
│   Total Value Change: $${finalValue.toFixed(6)} - $${initialValue.toFixed(6)} = $${totalValueChange.toFixed(6)}
│
│ 📈 HEDGE FLOATING PnL CALCULATION:
│   Formula: -(Current Price - Initial Price) × Initial Position (SHORT position simulation)
│   
│   ${token0Symbol} Floating PnL:
│   -($${currentPrice0.toFixed(6)} - $${initialPrice0.toFixed(6)}) × ${initialHedge0.toFixed(6)} = $${floatingPnl0.toFixed(6)}
│   
│   ${token1Symbol} Floating PnL:
│   -($${currentPrice1.toFixed(6)} - $${initialPrice1.toFixed(6)}) × ${initialHedge1.toFixed(6)} = $${floatingPnl1.toFixed(6)}
│   
│   Total Hedge Floating PnL: $${floatingPnl0.toFixed(6)} + $${floatingPnl1.toFixed(6)} = $${hedgeFloatingPnl.toFixed(6)}
│
│ 🎆 AERO REWARDS:
│   Total AERO: ${aeroAmount.toFixed(6)} AERO × $${(row.aero_price || 0).toFixed(6)} = $${aeroRewards.toFixed(6)}
│
│ 💸 TX FEES:
│   Total Tx Fees: ${txFeeAmount.toFixed(6)} WETH × $${(row.weth_price || 0).toFixed(6)} = $${txFeeCosts.toFixed(6)}
│
│ 🔄 REBALANCE COSTS:
│   Total Rebalance Cost: $${rebalanceCosts.toFixed(6)}
│
│ 🔒 HEDGE COST CALCULATION:
│   ${token0Symbol} Delta: ${Math.abs(initialHedge0).toFixed(6)} × $${initialPrice0.toFixed(6)} × 0.05% = $${hedgeCost0.toFixed(6)}${isToken0Stablecoin ? ' (Stablecoin - No hedge cost)' : ''}
│   ${token1Symbol} Delta: ${Math.abs(initialHedge1).toFixed(6)} × $${initialPrice1.toFixed(6)} × 0.05% = $${hedgeCost1.toFixed(6)}${isToken1Stablecoin ? ' (Stablecoin - No hedge cost)' : ''}
│   Total Hedge Cost: $${hedgeCosts.toFixed(6)}
│
│ 💰 DETAILED PnL BREAKDOWN:
│   Net PnL: $${recalculatedNetPnl.toFixed(6)} = $${totalValueChange.toFixed(6)} + $${hedgeFloatingPnl.toFixed(6)} + $${aeroRewards.toFixed(6)} - $${txFeeCosts.toFixed(6)} - $${rebalanceCosts.toFixed(6)} - $${hedgeCosts.toFixed(6)}
│            (Total Value Change) + (Hedge Floating PnL) + (AERO Rewards) - (Tx Fees) - (Rebalance Cost) - (Hedge Cost)
│
│ 📊 APY CALCULATION:
│   Initial Block: ${this.getInitialBlock(pool) || 'N/A'}
│   Current Block: ${block}
│   Blocks Elapsed: ${(block - (this.getInitialBlock(pool) || 0))}
│   Duration: ${((block - (this.getInitialBlock(pool) || 0)) * 2 / (24 * 60 * 60)).toFixed(2)} days (assuming 2s/block on base)
│   Initial Investment Value: $${initialValue.toFixed(6)}
│   Final Value (with PnL): $${(initialValue + recalculatedNetPnl).toFixed(6)}
│   APY: ${(this.calculateAPY(initialValue, finalValue, recalculatedNetPnl, this.getInitialBlock(pool) || 0, block, 'base') * 100).toFixed(2)}%
│
└─────────────────────────────────────────────────────────┘`;

    this.writeToStateLog(nonHedgeMsg);
    this.addPnlResult(block, 'DETAILED_NON_HEDGE', recalculatedNetPnl);
    
    logger.info(`✅ Detailed Non-Hedge PnL for pool ${pool}: $${recalculatedNetPnl.toFixed(6)}`);
  }

  /**
   * Log final PnL calculation at the end of simulation
   */
  public logFinalPnl(
    pool: string,
    block: number,
    state: SimulationState,
    positionChange: { delta0: number, delta1: number },
    row: EventRow
  ): void {
    // Use the detailed PnL calculation instead
    this.logDetailedNonHedgePnl(pool, block, state, positionChange, row);
  }
}
