import { EventRow, HedgeLog, RebalanceLog, DetailedInventorySnapshot, SimulationState, HedgeContext } from './types';
import { log, logger } from './Logger';
import fs from 'fs';
import path from 'path';

export class ReportPrinter {
  private stateLogFile!: string;
  private pnlLogFile!: string;
  private detailedInventorySnapshots: DetailedInventorySnapshot[] = [];
  private state?: SimulationState;
  private pnlResults: Array<{block: number, triggerReason: string, pnl: number}> = [];

  constructor(logsDirectory: string) {
    // Ensure logs directory exists
    if (!fs.existsSync(logsDirectory)) {
      fs.mkdirSync(logsDirectory, { recursive: true });
    }
    
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    this.stateLogFile = path.join(logsDirectory, `state_transitions_${timestamp}.log`);
    this.pnlLogFile = path.join(logsDirectory, `pnl_results_${timestamp}.log`);
    
    this.initializeLogFiles();
    
    // Integrate Winston logger with state log file only
    logger.setBusinessLogFiles("", "", this.stateLogFile);
  }

  private initializeLogFiles(): void {
    const stateHeader = `=== LP BOT HEDGE SIMULATION LOG ===\n\n`;
    fs.writeFileSync(this.stateLogFile, stateHeader);
    
    const pnlHeader = `=== LP BOT PnL RESULTS LOG ===\n` +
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



  public logInitialization(botContract: string, startBlock: number, endBlock: number, deviation: number, heartbeat: number): void {
    const message = `
=== SIMULATION INITIALIZATION ===
Bot Contract: ${botContract}
Start Block: ${startBlock}
End Block: ${endBlock}
Heartbeat: ${heartbeat}
Deviation Threshold: ${deviation}
Initialization Time: ${new Date().toISOString()}
========================================`;
    
    this.writeToStateLog(message);
  }

  public logStateSnapshot(
    state: SimulationState,
    block: number, 
    pool: string, 
    eventType: string, 
    deviation: number,
    trigger?: string,
    detailedBreakdown?: any,
    txHash?: string,
    walletOverride?: { token0: number, token1: number },
    lpOverride?: { token0: number, token1: number }
  ): void {
    // Store state for use in other methods
    this.state = state;
    const { token0, token1 } = state.poolTokenMap[pool];
    const wallet0 = walletOverride ? walletOverride.token0 : (state.wallet[token0] || 0);
    const wallet1 = walletOverride ? walletOverride.token1 : (state.wallet[token1] || 0);
    
    const lp0 = lpOverride ? lpOverride.token0 : (state.lpPosition[pool][token0] || 0);
    const lp1 = lpOverride ? lpOverride.token1 : (state.lpPosition[pool][token1] || 0);
    const hedge0 = state.hedgePosition[pool][token0] || 0;
    const hedge1 = state.hedgePosition[pool][token1] || 0;
    const total0 = wallet0 + lp0;
    const total1 = wallet1 + lp1;

    const computeDeltaPercentage = (current: number, hedge: number): number => {
      if (Math.abs(hedge) < 1e-10) {
        return Math.abs(current) > 1e-10 ? 1 : 0;
      }
      return Math.abs(current - hedge) / Math.abs(hedge);
    };

    // Get token symbols from state if available, otherwise use short address as fallback
    const token0Symbol = state.tokenSymbols[token0] || token0.slice(0, 8);
    const token1Symbol = state.tokenSymbols[token1] || token1.slice(0, 8);
    
    let stateMsg = `
┌─────────────────────────────────────────────────────────┐
│ BLOCK ${block} - ${eventType.toUpperCase()} ${trigger ? `(${trigger})` : ''}
├─────────────────────────────────────────────────────────┤
│ Pool: ${pool}
│ Tx Hash: ${txHash || 'N/A'}
│
│ ${token0Symbol}:
│   Wallet: ${wallet0.toFixed(6)}
│   LP: ${lp0.toFixed(6)}
│   Total: ${total0.toFixed(6)}
│   Hedge: ${hedge0.toFixed(6)}
│   Delta: ${(total0 - hedge0).toFixed(6)} (${(computeDeltaPercentage(total0, hedge0) * 100).toFixed(2)}%)
│
│ ${token1Symbol}:
│   Wallet: ${wallet1.toFixed(6)}
│   LP: ${lp1.toFixed(6)}
│   Total: ${total1.toFixed(6)}
│   Hedge: ${hedge1.toFixed(6)}
│   Delta: ${(total1 - hedge1).toFixed(6)} (${(computeDeltaPercentage(total1, hedge1) * 100).toFixed(6)}%)`;

  // Add PnL/Cost calculation details for HEDGE events
  if (eventType.toUpperCase() === 'HEDGE' && detailedBreakdown) {
    const { 
      pnl, cost, delta0, delta1, price0, price1, totalValueChange, aeroRewards, txFeeCosts, hedgeCosts,
      rebalanceCosts, aeroAmount, txFeeAmount, aeroPrice, wethPrice, block,
      detailedTxFees, detailedAeroRewards, finalValue, initialValue,
    } = detailedBreakdown;
    
    // Calculate cumulative intermediate token outflows since last hedge
    // Use previousHedgeBlock from detailedBreakdown if available, otherwise fallback to state.lastHedgeBlock
    const lastHedgeBlock = detailedBreakdown?.previousHedgeBlock !== undefined ? detailedBreakdown.previousHedgeBlock : (state.lastHedgeBlock[pool] || 0);
    const cumulativeIntermediate0 = this.getCumulativeIntermediateTokenOut(pool, token0, lastHedgeBlock, block, state, detailedBreakdown?.rebalanceLogs, detailedBreakdown?.intermediateTokenOutflowLogs);
    const cumulativeIntermediate1 = this.getCumulativeIntermediateTokenOut(pool, token1, lastHedgeBlock, block, state, detailedBreakdown?.rebalanceLogs, detailedBreakdown?.intermediateTokenOutflowLogs);

    // Calculate final value including cumulative intermediate tokens
    const adjustedTotal0 = total0 + cumulativeIntermediate0;
    const adjustedTotal1 = total1 + cumulativeIntermediate1;
    // ALWAYS recalculate final value to include cumulative intermediate tokens, ignore passed finalValue
    const calculatedFinalValue = adjustedTotal0 * price0 + adjustedTotal1 * price1;
    const token0Symbol = state.tokenSymbols[token0] || token0.slice(0, 8);
    const token1Symbol = state.tokenSymbols[token1] || token1.slice(0, 8);
    
    // Calculate floating PnL directly here since PnlCalculator has issues
    // Use previous hedge prices from detailedBreakdown if available (for correct floating PnL calculation)
    const lastHedgePrice0 = detailedBreakdown.prevHedgePrice0 || state.lastHedgePrice[pool]?.[token0] || price0;
    const lastHedgePrice1 = detailedBreakdown.prevHedgePrice1 || state.lastHedgePrice[pool]?.[token1] || price1;
    // Use the PREVIOUS hedge position (not initial position) for floating PnL calculation - this changes with each hedge
    const prevHedge0 = detailedBreakdown.prevHedgePosition0 || state.initialHedgePosition?.[token0] || 0;
    const prevHedge1 = detailedBreakdown.prevHedgePosition1 || state.initialHedgePosition?.[token1] || 0;
    
    const calculatedFloatingPnl0 = -(detailedBreakdown.price0 - lastHedgePrice0) * prevHedge0;
    const calculatedFloatingPnl1 = -(detailedBreakdown.price1 - lastHedgePrice1) * prevHedge1;
    const calculatedTotalFloatingPnl = calculatedFloatingPnl0 + calculatedFloatingPnl1;
    
    // Calculate the correct initial value using previous hedge data if available
    const lastHedgePos0 = detailedBreakdown.prevHedgePosition0 || (state.initialHedgePosition?.[token0] || 0);
    const lastHedgePos1 = detailedBreakdown.prevHedgePosition1 || (state.initialHedgePosition?.[token1] || 0);
    const correctHedgePrice0 = detailedBreakdown.prevHedgePrice0 || (state.lastHedgePrice?.[pool]?.[token0] || 0);
    const correctHedgePrice1 = detailedBreakdown.prevHedgePrice1 || (state.lastHedgePrice?.[pool]?.[token1] || 0);
    const correctInitialValue = lastHedgePos0 * correctHedgePrice0 + lastHedgePos1 * correctHedgePrice1;
    
    // Calculate the correct Net PnL using simplified formula: correct value change + hedgeFloatingPnl + aeroRewards - costs
    const correctValueChange = calculatedFinalValue - correctInitialValue;
    const recalculatedNetPnl = correctValueChange + calculatedTotalFloatingPnl + aeroRewards - txFeeCosts - hedgeCosts - rebalanceCosts;

 
    stateMsg += `
│
│ 💰 DETAILED PnL BREAKDOWN:
│   Net PnL: $${recalculatedNetPnl.toFixed(6)} = $${correctValueChange.toFixed(6)} + $${calculatedTotalFloatingPnl.toFixed(6)} + $${aeroRewards.toFixed(6)} - $${txFeeCosts.toFixed(6)} - $${rebalanceCosts.toFixed(6)} - $${hedgeCosts.toFixed(6)}
│            (Total Value Change) + (Hedge Floating PnL) + (AERO Rewards) - (Tx Fees) - (Rebalance Cost) - (Hedge Cost)
│
│   💱 TOTAL VALUE CHANGE:
│   Last Hedge Inventory: ${(detailedBreakdown.prevHedgePosition0 || state.initialHedgePosition?.[token0] || 0).toFixed(6)} ${token0Symbol} + ${(detailedBreakdown.prevHedgePosition1 || state.initialHedgePosition?.[token1] || 0).toFixed(6)} ${token1Symbol}
│   Last Hedge Prices: $${(detailedBreakdown.prevHedgePrice0 || state.lastHedgePrice?.[pool]?.[token0] || 0).toFixed(6)} + $${(detailedBreakdown.prevHedgePrice1 || state.lastHedgePrice?.[pool]?.[token1] || 0).toFixed(6)}
│   Last Hedge Value: ${(detailedBreakdown.prevHedgePosition0 || state.initialHedgePosition?.[token0] || 0).toFixed(6)} × $${(detailedBreakdown.prevHedgePrice0 || state.lastHedgePrice?.[pool]?.[token0] || 0).toFixed(6)} + ${(detailedBreakdown.prevHedgePosition1 || state.initialHedgePosition?.[token1] || 0).toFixed(6)} × $${(detailedBreakdown.prevHedgePrice1 || state.lastHedgePrice?.[pool]?.[token1] || 0).toFixed(6)} = $${(initialValue || 0).toFixed(6)}
│   
│   Final Inventory Breakdown:
│     Wallet: ${wallet0.toFixed(6)} ${token0Symbol} + ${wallet1.toFixed(6)} ${token1Symbol}
│     LP Position: ${lp0.toFixed(6)} ${token0Symbol} + ${lp1.toFixed(6)} ${token1Symbol}
│     Cumulative Intermediate Out: ${cumulativeIntermediate0.toFixed(6)} ${token0Symbol} + ${cumulativeIntermediate1.toFixed(6)} ${token1Symbol}
│   Final Inventory Total: ${adjustedTotal0.toFixed(6)} ${token0Symbol} + ${adjustedTotal1.toFixed(6)} ${token1Symbol}
│   Final Prices: $${price0.toFixed(6)} + $${price1.toFixed(6)}
│   Final Value: ${adjustedTotal0.toFixed(6)} × $${price0.toFixed(6)} + ${adjustedTotal1.toFixed(6)} × $${price1.toFixed(6)} = $${calculatedFinalValue.toFixed(6)}
│   Total Value Change: $${calculatedFinalValue.toFixed(6)} - $${(initialValue || 0).toFixed(6)} = $${(correctValueChange).toFixed(6)}`

    // Show detailed AERO rewards list
    if (detailedAeroRewards && detailedAeroRewards.length > 0) {
      stateMsg += `
│
│ 🎆 AERO REWARDS DETAILED BREAKDOWN:`;
      detailedAeroRewards.forEach((reward: any) => {
        const rewardValue = reward.aeroAmount * aeroPrice;
        stateMsg += `
│   Tx: ${reward.txHash.slice(0, 10)}... | Block: ${reward.block} | ${reward.aeroAmount.toFixed(6)} AERO × $${aeroPrice.toFixed(6)} = $${rewardValue.toFixed(6)} | ${reward.eventType}`;
      });
      const totalAeroValue = detailedAeroRewards.reduce((sum: number, r: any) => sum + (r.aeroAmount * aeroPrice), 0);
      stateMsg += `
│   ────────────────────────────────────────────────────────────────────────────────────
│   Total AERO Rewards: ${aeroAmount.toFixed(6)} AERO × $${aeroPrice.toFixed(6)} = $${totalAeroValue.toFixed(6)}`;
    } else {
      stateMsg += `
│
│ 🎆 AERO REWARDS: No AERO rewards in this period`;
    }

    // Show detailed tx fees list
    if (detailedTxFees && detailedTxFees.length > 0) {
      stateMsg += `
│
│ 💸 TX FEES DETAILED BREAKDOWN:`;
      detailedTxFees.forEach((tx: any) => {
        const txValue = tx.txFeeEth * (detailedBreakdown.wethPrice || 0);
        stateMsg += `
│   Tx: ${tx.txHash.slice(0, 10)}... | Block: ${tx.block} | ${tx.txFeeEth.toFixed(6)} WETH × $${(detailedBreakdown.wethPrice || 0).toFixed(6)} = $${txValue.toFixed(6)} | ${tx.eventType}`;
      });
      const totalTxValue = detailedTxFees.reduce((sum: number, tx: any) => sum + (tx.txFeeEth * (detailedBreakdown.wethPrice || 0)), 0);
      stateMsg += `
│   ────────────────────────────────────────────────────────────────────────────────────
│   Total Tx Fees: ${txFeeAmount.toFixed(6)} WETH × $${(detailedBreakdown.wethPrice || 0).toFixed(6)} = $${totalTxValue.toFixed(6)}`;
    } else {
      stateMsg += `
│
│ 💸 TX FEES: No transaction fees in this period`;
    }

    // Add hedge floating PnL calculation if available in the detailed breakdown
    if (detailedBreakdown && 
        detailedBreakdown.hedgeFloatingPnl !== undefined && 
        detailedBreakdown.floatingPnl0 !== undefined && 
        detailedBreakdown.floatingPnl1 !== undefined) {
      
      // Use the floating PnL values already calculated at the top of this function
      
      stateMsg += `
│
│ 📈 HEDGE FLOATING PnL CALCULATION:
│   Formula: -(Current Price - Last Hedge Price) × Initial Hedge Position (SHORT position)
│   
│   ${token0Symbol} Floating PnL:
│   -($${detailedBreakdown.price0.toFixed(6)} - $${lastHedgePrice0.toFixed(6)}) × ${prevHedge0.toFixed(6)} = $${calculatedFloatingPnl0.toFixed(6)}
│   
│   ${token1Symbol} Floating PnL:
│   -($${detailedBreakdown.price1.toFixed(6)} - $${lastHedgePrice1.toFixed(6)}) × ${prevHedge1.toFixed(6)} = $${calculatedFloatingPnl1.toFixed(6)}
│   
│   Total Hedge Floating PnL: $${calculatedFloatingPnl0.toFixed(6)} + $${calculatedFloatingPnl1.toFixed(6)} = $${calculatedTotalFloatingPnl.toFixed(6)}`;
    }
    
    stateMsg += `
│
│ 📊 HEDGE COST CALCULATION:
│   ${token0Symbol} Delta: ${Math.abs(delta0).toFixed(6)} × $${price0.toFixed(6)} × 0.05% = $${(Math.abs(delta0) * price0 * 0.0005).toFixed(6)}
│   ${token1Symbol} Delta: ${Math.abs(delta1).toFixed(6)} × $${price1.toFixed(6)} × 0.05% = $${(Math.abs(delta1) * price1 * 0.0005).toFixed(6)}
│   Total Hedge Cost: $${cost.toFixed(6)}`;
  }
  
  stateMsg += `
└─────────────────────────────────────────────────────────┘`;

    this.writeToStateLog(stateMsg);
  }

  public logAddEvent(pool: string, row: EventRow, state: SimulationState): void {
    // Method intentionally left empty
  }

public logRemoveEvent(pool: string, row: EventRow, state: SimulationState): void {
// Method intentionally left empty
}

public logRebalanceEvent(pool: string, row: EventRow, state: SimulationState, analysis: any): void {
const { token0, token1 } = state.poolTokenMap[pool];
const token0Symbol = state.tokenSymbols[token0] || token0.slice(0, 8);
const token1Symbol = state.tokenSymbols[token1] || token1.slice(0, 8);
  
// Log rebalance strategy decision separately
const rebalanceMsg = `
┌─────────────────────────────────────────────────────────┐
│ 🎯 REBALANCE STRATEGY - Block ${row.block_number}
│ Pool: ${pool}
│ Strategy: ${analysis.reason?.toUpperCase() || 'UNKNOWN'}
│ Cost: $${analysis.cost.toFixed(6)}
└─────────────────────────────────────────────────────────┘`;
  
// Log swap details separately
const swapMsg = `
┌─────────────────────────────────────────────────────────┐
│ 🔄 SWAP EVENT - Block ${row.block_number}
│ Pool: ${pool}
│
│ SWAP DETAILS:
│   Token In: ${analysis.swapTokenIn || 'N/A'}
│   Token Out: ${analysis.swapTokenOut || 'N/A'}
│   Amount In: ${analysis.swapAmountIn ? analysis.swapAmountIn.toFixed(6) : '0'}
│   Amount Out: ${analysis.swapAmountOut ? analysis.swapAmountOut.toFixed(6) : '0'}
│
│ WALLET CHANGES:
│   ${token0Symbol}: ${this.calculateSwapDelta(row, true).toFixed(6)} 
│   ${token1Symbol}: ${this.calculateSwapDelta(row, false).toFixed(2)} 
│
│ COST CALCULATION:
│   Notional Value: $${analysis.notionalValue.toFixed(6)}
│   Estimated Cost: $${analysis.cost.toFixed(6)}
│   Price Impact Ratio: ${((analysis.cost / analysis.notionalValue) * 100).toFixed(3)}%
│
│ CURRENT POSITIONS:
│   Wallet: ${(state.wallet[token0] || 0).toFixed(6)} ${token0Symbol}, ${(state.wallet[token1] || 0).toFixed(2)} ${token1Symbol}
│   LP Position: ${(state.lpPosition[pool][token0] || 0).toFixed(6)} ${token0Symbol}, ${(state.lpPosition[pool][token1] || 0).toFixed(2)} ${token1Symbol}
└─────────────────────────────────────────────────────────┘`;
  
this.writeToStateLog(rebalanceMsg);
this.writeToStateLog(swapMsg);
}

public logAfterEventState(pool: string, state: SimulationState, hedgeStatusMessage: string): void {
// Method intentionally left empty
}

  public logHedgeTrigger(context: HedgeContext, pnlBreakdown: any): void {
    const { pool, block, delta0, delta1, price0, price1, currentTotal0, currentTotal1, beforeHedge0, beforeHedge1, row } = context;
    const { positionChangePnl, aeroAmount, aeroRewards, txFeeAmount, txFeeCosts, hedgeCosts, rebalanceCosts, netPnl } = pnlBreakdown;
    
    // Get token symbols from context if available
    const { token0, token1 } = context.state.poolTokenMap[pool];
    const token0Symbol = context.state.tokenSymbols[token0] || token0.slice(0, 8);
    const token1Symbol = context.state.tokenSymbols[token1] || token1.slice(0, 8);
    
    // Get intermediate token outflow information
    const intermediateToken0Out = row?.intermediate_token0_out || 0;
    const intermediateToken1Out = row?.intermediate_token1_out || 0;
    
    // Check if hedge was triggered by intermediate token outflow
    const isIntermediateOutflowTrigger = context.triggerReason.includes('intermediate_token_outflow');
    
    let intermediateOutflowSection = '';
    if (isIntermediateOutflowTrigger) {
      intermediateOutflowSection = `
│ INTERMEDIATE TOKEN OUTFLOW:
│   ${token0Symbol}: ${intermediateToken0Out.toFixed(6)}
│   ${token1Symbol}: ${intermediateToken1Out.toFixed(6)}
│   USD Value: $${(Math.abs(intermediateToken0Out) * price0 + Math.abs(intermediateToken1Out) * price1).toFixed(6)}
`;
    }
    
    const hedgeMsg = `
┌─────────────────────────────────────────────────────────┐
│             🚨 HEDGE TRIGGERED - BLOCK ${block} 🚨             │
├─────────────────────────────────────────────────────────┤
│ Pool: ${pool}
│
│ 🎯 TRIGGER REASON: ${context.triggerReason}
│
│ TRIGGER ANALYSIS:
│   Current Inventory: 
│     ${token0Symbol}: ${currentTotal0.toFixed(6)}
│     ${token1Symbol}: ${currentTotal1.toFixed(6)}
│
│   Previous Hedge Position:
│     ${token0Symbol}: ${beforeHedge0.toFixed(6)}
│     ${token1Symbol}: ${beforeHedge1.toFixed(6)}
│
│   Delta from Hedge:
│     ${token0Symbol}: ${delta0.toFixed(6)} (${(context.deviation0Pct * 100).toFixed(6)}%)
│     ${token1Symbol}: ${delta1.toFixed(6)} (${(context.deviation1Pct * 100).toFixed(6)}%)${intermediateOutflowSection}
│
│ TOKEN PRICES:
│   ${token0Symbol}: $${price0.toFixed(6)}
│   ${token1Symbol}: $${price1.toFixed(6)}
│   Estimated USD Delta: $${(Math.abs(delta0) * price0 + Math.abs(delta1) * price1).toFixed(6)}
│ NEW HEDGE POSITION SET:
│   Token0=${this.state?.hedgePosition[pool][token0].toFixed(6)}, Token1=${this.state?.hedgePosition[pool][token1].toFixed(2)}
│   Prices recorded: Token0=$${price0.toFixed(2)}, Token1=$${price1.toFixed(2)}
└─────────────────────────────────────────────────────────┘`;

    this.writeToStateLog(hedgeMsg);
  }

  public logInitialNonHedgePosition(pool: string, block: number, inv0: number, inv1: number, price0: number, price1: number, state: any): void {
    // Get token symbols if available
    let token0Symbol = 'Token0';
    let token1Symbol = 'Token1';
    
    if (state && state.poolTokenMap && state.poolTokenMap[pool] && state.tokenSymbols) {
      const { token0, token1 } = state.poolTokenMap[pool];
      token0Symbol = state.tokenSymbols[token0] || token0.slice(0, 8);
      token1Symbol = state.tokenSymbols[token1] || token1.slice(0, 8);
    }
    
    const initHedgeMsg = `
┌─────────────────────────────────────────────────────────┐
│        🏁 INITIAL HEDGE POSITION SET - BLOCK ${block}        │
├─────────────────────────────────────────────────────────┤
│ Pool: ${pool}
│
│ Initial Inventory:
│   ${token0Symbol}: ${inv0.toFixed(6)}
│   ${token1Symbol}: ${inv1.toFixed(2)}
│
│ Hedge Position:
│   ${token0Symbol}: ${inv0.toFixed(6)}
│   ${token1Symbol}: ${inv1.toFixed(2)}
│
│ Prices:
│   ${token0Symbol}: $${price0.toFixed(2)}
│   ${token1Symbol}: $${price1.toFixed(2)}
└─────────────────────────────────────────────────────────┘`;
    
    this.writeToStateLog(initHedgeMsg);
  }

  public logInitialHedgePosition(pool: string, block: number, inv0: number, inv1: number, price0: number, price1: number): void {
    // Get token symbols if available
    let token0Symbol = 'Token0';
    let token1Symbol = 'Token1';
    
    if (this.state && pool && this.state.poolTokenMap && this.state.poolTokenMap[pool]) {
      const { token0, token1 } = this.state.poolTokenMap[pool];
      if (token0 && this.state.tokenSymbols) {
        token0Symbol = this.state.tokenSymbols[token0] || token0.slice(0, 8);
      }
      if (token1 && this.state.tokenSymbols) {
        token1Symbol = this.state.tokenSymbols[token1] || token1.slice(0, 8);
      }
    }
    
    const initHedgeMsg = `
┌─────────────────────────────────────────────────────────┐
│        🏁 INITIAL HEDGE POSITION SET - BLOCK ${block}        │
├─────────────────────────────────────────────────────────┤
│ Pool: ${pool}
│
│ Initial Inventory:
│   ${token0Symbol}: ${inv0.toFixed(6)}
│   ${token1Symbol}: ${inv1.toFixed(2)}
│
│ Hedge Position:
│   ${token0Symbol}: ${inv0.toFixed(6)}
│   ${token1Symbol}: ${inv1.toFixed(2)}
│
│ Prices:
│   ${token0Symbol}: $${price0.toFixed(2)}
│   ${token1Symbol}: $${price1.toFixed(2)}
└─────────────────────────────────────────────────────────┘`;
    
    this.writeToStateLog(initHedgeMsg);
  }

  public logDeviationCheck(pool: string, block: number, inv0: number, inv1: number, hedge0: number, hedge1: number, delta0Pct: number, delta1Pct: number, deviation: number): void {
    // Get token symbols if available
    let token0Symbol = 'Token0';
    let token1Symbol = 'Token1';
    
    if (this.state && pool && this.state.poolTokenMap && this.state.poolTokenMap[pool]) {
      const { token0, token1 } = this.state.poolTokenMap[pool];
      if (token0 && this.state.tokenSymbols) {
        token0Symbol = this.state.tokenSymbols[token0] || token0.slice(0, 8);
      }
      if (token1 && this.state.tokenSymbols) {
        token1Symbol = this.state.tokenSymbols[token1] || token1.slice(0, 8);
      }
    }
    
    const checkMsg = `
┌─────────────────────────────────────────────────────────┐
│            📊 DEVIATION CHECK - BLOCK ${block}              │
├─────────────────────────────────────────────────────────┤
│ Pool: ${pool}
│
│ Current Inventory:
│   ${token0Symbol}: ${inv0.toFixed(6)}
│   ${token1Symbol}: ${inv1.toFixed(2)}
│
│ Hedge Position:
│   ${token0Symbol}: ${hedge0.toFixed(6)}
│   ${token1Symbol}: ${hedge1.toFixed(2)}
│
│ Deviation:
│   ${token0Symbol}: ${(delta0Pct*100).toFixed(2)}%
│   ${token1Symbol}: ${(delta1Pct*100).toFixed(2)}%
│   Threshold: ${(deviation*100).toFixed(2)}%
│
│ Status: ${(delta0Pct >= deviation || delta1Pct >= deviation) ? '🚨 WILL TRIGGER HEDGE' : '✅ Within threshold'}
└─────────────────────────────────────────────────────────┘`;
    
    this.writeToStateLog(checkMsg);
  }

  public logSimulationCompletion(startBlock: number, endBlock: number, eventCount: number, hedgeCount: number, rebalanceCount: number, snapshotCount: number, poolCount: number, deviation: number): void {
    // Method intentionally left empty
  }

  public generateHedgeStatusMessage(state: SimulationState, pool: string, token0: string, token1: string, deviation: number): string {
    const currentTotal0 = state.wallet[token0] + state.lpPosition[pool][token0];
    const currentTotal1 = state.wallet[token1] + state.lpPosition[pool][token1];
    const hedge0 = state.hedgePosition[pool][token0] || 0;
    const hedge1 = state.hedgePosition[pool][token1] || 0;
    
    const hasHedgePosition = hedge0 !== 0 || hedge1 !== 0;
    
    if (hasHedgePosition) {
      const delta0 = currentTotal0 - hedge0;
      const delta1 = currentTotal1 - hedge1;
      
      const computeDeltaPercentage = (current: number, hedge: number): number => {
        if (Math.abs(hedge) < 1e-10) {
          return Math.abs(current) > 1e-10 ? 1 : 0;
        }
        return Math.abs(current - hedge) / Math.abs(hedge);
      };
      
      const deviation0Pct = computeDeltaPercentage(currentTotal0, hedge0);
      const deviation1Pct = computeDeltaPercentage(currentTotal1, hedge1);
      
      return `
HEDGE POSITION STATUS:
  Hedge Position: Token0=${hedge0.toFixed(6)}, Token1=${hedge1.toFixed(2)}
  Delta from Hedge: Token0=${delta0.toFixed(6)}, Token1=${delta1.toFixed(2)}
  Deviation %: Token0=${(deviation0Pct * 100).toFixed(2)}%, Token1=${(deviation1Pct * 100).toFixed(2)}% (Threshold: ${(deviation * 100).toFixed(2)}%)`;
    } else {
      return `
HEDGE POSITION STATUS:
  Hedge Position: Not yet initialized
  Total Inventory will be used to set initial hedge position`;
    }
  }

  public printSummary(hedgeLogs: HedgeLog[], rebalanceLogs: RebalanceLog[]): void {
    log.report('\n📊 SIMULATION SUMMARY');
    log.report('=' .repeat(60));
    
    // Hedge summary
    log.report(`\n🎯 HEDGE EVENTS: ${hedgeLogs.length}`);
    if (hedgeLogs.length > 0) {
      const totalHedgeCost = hedgeLogs.reduce((sum, log) => sum + log.cost_usd_equiv, 0);
      const avgHedgeCost = totalHedgeCost / hedgeLogs.length;
      log.report(`   Total Hedge Cost: $${totalHedgeCost.toFixed(2)}`);
      log.report(`   Average Hedge Cost: $${avgHedgeCost.toFixed(2)}`);
    }
    
    log.report('\n' + '='.repeat(60));
  }

  public addInventorySnapshot(snapshot: DetailedInventorySnapshot): void {
    this.detailedInventorySnapshots.push(snapshot);
  }



  public getDetailedInventoryData(): DetailedInventorySnapshot[] {
    return this.detailedInventorySnapshots;
  }

  public finalizationAndExport(
    startBlock: number,
    endBlock: number,
    eventRowsLength: number,
    hedgeLogsLength: number,
    rebalanceLogsLength: number,
    detailedInventoryLength: number,
    poolCount: number,
    deviation: number,
    logsDirectory: string
  ): void {
    const completionMessage = `
=== SIMULATION COMPLETED ===
Start Block: ${startBlock}
End Block: ${endBlock}
Total Events Processed: ${eventRowsLength}
Total Hedge Events: ${hedgeLogsLength}
Total Rebalance Events: ${rebalanceLogsLength}
Total Inventory Snapshots: ${detailedInventoryLength}
Total Pools: ${poolCount}
Deviation Threshold: ${deviation}
Completion Time: ${new Date().toISOString()}
========================================`;
    
    this.writeToStateLog(completionMessage);
    this.finalizePnlLog();
  }

  // Calculate cumulative intermediate token outflows since last hedge
  public getCumulativeIntermediateTokenOut(pool: string, token: string, lastHedgeBlock: number, currentBlock: number, state: SimulationState, rebalanceLogs?: any[], intermediateTokenOutflowLogs?: any[]): number {
    // Get all events since last hedge that have intermediate token outflows
    let cumulative = 0;
    
    // PRIORITY 1: Use dedicated intermediate token outflow logs if available
    if (intermediateTokenOutflowLogs && intermediateTokenOutflowLogs.length > 0) {
      const relevantLogs = intermediateTokenOutflowLogs.filter((log: any) => 
        log.pool === pool && 
        log.block > lastHedgeBlock && 
        log.block <= currentBlock
      );
      
      
      for (const log of relevantLogs) {
        const { token0, token1 } = state.poolTokenMap[pool];
        if (token === token0 && log.intermediate_token0_out !== undefined) {
          cumulative += log.intermediate_token0_out;
        } else if (token === token1 && log.intermediate_token1_out !== undefined) {
          cumulative += log.intermediate_token1_out;
        }
      }
      return cumulative;
    }
    
    // PRIORITY 2: Fall back to rebalance logs and detailed inventory data
    // First, collect block numbers that will be processed by rebalanceLogs to avoid double counting
    const rebalanceBlocks = new Set<number>();
    if (rebalanceLogs && rebalanceLogs.length > 0) {
      const relevantRebalanceLogs = rebalanceLogs.filter((log: any) => 
        log.pool === pool && 
        log.block > lastHedgeBlock && 
        log.block <= currentBlock &&
        log.reason === 'intermediate_token_outflow_rebalance'
      );
      
      for (const log of relevantRebalanceLogs) {
        rebalanceBlocks.add(log.block);
      }
    }
    
    // Get detailed inventory data
    const detailedData = this.getDetailedInventoryData();
    
    // Check if we have detailed inventory data that tracks intermediate token outflows
    // Skip blocks that are already handled by rebalanceLogs to avoid double counting
    if (detailedData && detailedData.length > 0) {
      for (const item of detailedData) {
        if (item.pool_address === pool && 
            item.block_number > lastHedgeBlock && 
            item.block_number <= currentBlock &&
            !rebalanceBlocks.has(item.block_number)) {
          // Add intermediate token outflows for this token
          if (token === item.token0_address && item.intermediate_token0_out !== undefined && item.intermediate_token0_out !== 0) {
            cumulative += item.intermediate_token0_out;
          } else if (token === item.token1_address && item.intermediate_token1_out !== undefined && item.intermediate_token1_out !== 0) {
            cumulative += item.intermediate_token1_out;
          }
        }
      }
    }
    
    // Check if there are recent rebalance events that contain intermediate token information
    // If rebalanceLogs are available, use them as the primary source to avoid double counting
    if (rebalanceLogs && rebalanceLogs.length > 0) {
      const relevantRebalanceLogs = rebalanceLogs.filter((log: any) => 
        log.pool === pool && 
        log.block > lastHedgeBlock && 
        log.block <= currentBlock &&
        log.reason === 'intermediate_token_outflow_rebalance'
      );
      
      
      for (const log of relevantRebalanceLogs) {
        const { token0, token1 } = state.poolTokenMap[pool];
        
        // For rebalance logs, the swap_delta represents the hedge position reduction
        // which corresponds to the intermediate token outflow (but with opposite sign)
        if (token === token0 && log.swap_delta_token0 !== undefined && Math.abs(log.swap_delta_token0) > 1e-10) {
          const intermediateAmount = -log.swap_delta_token0; // Convert hedge reduction back to intermediate outflow
          cumulative += intermediateAmount;
        }
        if (token === token1 && log.swap_delta_token1 !== undefined && Math.abs(log.swap_delta_token1) > 1e-10) {
          const intermediateAmount = -log.swap_delta_token1; // Convert hedge reduction back to intermediate outflow
          cumulative += intermediateAmount;
        }
      }
    } else {
    }
    
    return cumulative;
  }

  private calculateSwapDelta(row: any, isToken0: boolean): number {
    const swapAmountIn = parseFloat(String(row.swap_amount_in || '0'));
    const swapAmountOut = parseFloat(String(row.swap_amount_out || '0'));
    
    // Determine which token was swapped in/out
    const tokenInIsToken0 = row.swap_token_in_address?.toLowerCase() === row.token0_address?.toLowerCase();
    const tokenOutIsToken0 = row.swap_token_out_address?.toLowerCase() === row.token0_address?.toLowerCase();
    
    let delta = 0;
    
    if (isToken0) {
      // Calculate token0 delta
      if (tokenInIsToken0) {
        delta -= swapAmountIn; // Token0 was sold (negative)
      }
      if (tokenOutIsToken0) {
        delta += swapAmountOut; // Token0 was received (positive)
      }
    } else {
      // Calculate token1 delta
      if (!tokenInIsToken0) {
        delta -= swapAmountIn; // Token1 was sold (negative)
      }
      if (!tokenOutIsToken0) {
        delta += swapAmountOut; // Token1 was received (positive)
      }
    }
    
    return delta;
  }

  private finalizePnlLog(): void {
    const totalPnl = this.pnlResults.reduce((sum, result) => sum + result.pnl, 0);
    const totalHedges = this.pnlResults.length;
    
    const summary = `
================================================
PnL SUMMARY:
Total Hedge Events: ${totalHedges}
Total Cumulative PnL: $${totalPnl.toFixed(6)}
Average PnL per Hedge: $${totalHedges > 0 ? (totalPnl / totalHedges).toFixed(6) : '0.000000'}
================================================`;
    
    this.writeToPnlLog(summary);
    
    log.report('=== PnL RESULTS EXPORTED ===');
    log.report(`File: ${this.pnlLogFile}`);
    log.report(`Total Hedge Events: ${totalHedges}`);
    log.report(`Cumulative PnL: $${totalPnl.toFixed(6)}`);
  }
}