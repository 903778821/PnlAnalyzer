import { EventRow, SimulationState, DetailedInventorySnapshot } from './types';
import * as path from 'path';
import { Parser } from './Parser';
import { HedgeManager } from './HedgeManager';
import { RebalanceManager } from './RebalanceManager';
import { PnlCalculator } from './PnlCalculator';
import { ReportPrinter } from './ReportPrinter';
import { EventHandler } from './EventHandler';
import { log } from './Logger';

export class SimulationPnl {
  private startBlock: number;
  private endBlock: number;
  private botContract: string;
  private deviation: number;
  private heartbeat: number;
  private blockCheckInterval: number;
  private priceImpactRatio: number;
  private hedgeCostRatio: number;
  private logsDirectory: string;
  private chainName: string;
  private state!: SimulationState;
  private eventRows: EventRow[] = [];

  private parser!: Parser;
  private hedgeManager!: HedgeManager;
  private rebalanceManager!: RebalanceManager;
  private pnlCalculator!: PnlCalculator;
  private reportPrinter!: ReportPrinter;
  private eventHandler!: EventHandler;

  constructor(
    startBlock: number,
    endBlock: number,
    botContract: string,
    heartbeat: number,
    deviation: number,
    chainName: string,
    blockCheckInterval: number = 100,
    priceImpactRatio: number = 0.0005,
    hedgeCostRatio: number = 0.0005
  ) {
    this.startBlock = startBlock;
    this.endBlock = endBlock;
    this.botContract = botContract;
    this.deviation = deviation;
    this.heartbeat = heartbeat;
    this.blockCheckInterval = blockCheckInterval;
    this.priceImpactRatio = priceImpactRatio;
    this.hedgeCostRatio = hedgeCostRatio;
    this.chainName = chainName;
    
    // Generate logs directory
    this.logsDirectory = this.generateLogsDirectory(botContract, chainName);

    this.initializeComponents(chainName);
    
    log.system(`Initialized SimulationPnl for bot ${botContract}`);
    log.system(`Block range: ${startBlock} to ${endBlock}, deviation threshold: ${deviation * 100}%, heartbeat interval: ${heartbeat}, block check interval: ${blockCheckInterval}, price impact ratio: ${priceImpactRatio * 100}%, hedge cost ratio: ${hedgeCostRatio * 100}%`);
  }

  private generateLogsDirectory(botContract: string, chainName: string): string {
    // Convention: ./logs/{chainName}/{botContract}/
    return path.join(__dirname, '..', 'logs', chainName, botContract);
  }

  private initializeComponents(chainName: string): void {
    this.parser = new Parser(chainName);
    this.hedgeManager = new HedgeManager(this.deviation, this.heartbeat, this.blockCheckInterval, this.hedgeCostRatio);
    this.reportPrinter = new ReportPrinter(this.logsDirectory);
    // PnlCalculator will be initialized in runWithData() after eventRows are available
    
    // Hedge mode only - use hedge_match strategy
    this.rebalanceManager = new RebalanceManager(this.priceImpactRatio, this.botContract, 'hedge_match', this.reportPrinter);
    
    // Initialize EventHandler
    this.eventHandler = new EventHandler(this.reportPrinter, this.rebalanceManager, this.deviation);

    this.state = {
      poolTokenMap: {},
      wallet: {},
      lpPosition: {},
      hedgePosition: {},
      initialHedgePosition: {}, // T0 hedge position for ratio calculations
      lastHedgeBlock: {},
      initialHedgeBlock: {},
      lastHedgePrice: {},
      initialHedgePrice: {}, // Initial hedge prices for floating PnL calculation
      lastHedgeTokenAmount: {},
      initialInventory: {},
      lastHedgeAeroAmount: {},
      lastHedgeTxFeeAmount: {},
      lastHedgeValue: {},
      cumulativeAeroEarned: {},
      cumulativeTxFeesEth: {},
      tokenSymbols: {}
    };
  
  
    this.reportPrinter.logInitialization(this.botContract, this.startBlock, this.endBlock, this.deviation, this.heartbeat);
  }

  // New method to accept in-memory data instead of loading from CSV
  public async runWithData(eventRows: EventRow[]): Promise<void> {
    log.system('Running simulation with in-memory data...');
    
    
    this.eventRows = eventRows.filter(row => 
      row.block_number >= this.startBlock && 
      row.block_number <= this.endBlock &&
      row.to_address === this.botContract
    ).sort((a, b) => a.block_number - b.block_number);
    
    log.system(`Loaded ${this.eventRows.length} events`);

    if (this.eventRows.length === 0) {
      log.warn('No events found for the specified criteria');
      return;
    }

    this.pnlCalculator = new PnlCalculator(this.eventRows);

    await this.parser.initializePoolState(this.eventRows, this.startBlock, this.botContract, this.state);
    await this.eventHandler.processAllEvents(this.eventRows, this.state, this.hedgeManager, this.pnlCalculator, this.createInventorySnapshot.bind(this));
    
    // Hedge mode only - no final PnL calculation needed
    
    this.reportPrinter.finalizationAndExport(
      this.startBlock,
      this.endBlock,
      this.eventRows.length,
      this.hedgeManager.getHedgeLogs().length,
      this.rebalanceManager.getRebalanceLogs().length,
      this.reportPrinter.getDetailedInventoryData().length,
      Object.keys(this.state.poolTokenMap).length,
      this.deviation,
      this.logsDirectory
    );

    log.system('\nSimulation completed');
  }

  // Legacy method for backward compatibility (will be removed)
  public async run(): Promise<void> {
    throw new Error('Legacy CSV-based run() method is deprecated. Use runWithData(eventRows) instead.');
  }


  private createInventorySnapshot(pool: string, row: EventRow, isHedgeTriggered: boolean, hedgeTriggerReason: string): void {
    const { token0, token1 } = this.state.poolTokenMap[pool];

    this.state.cumulativeAeroEarned[pool] = (this.state.cumulativeAeroEarned[pool] || 0) + (row.amount_aero || 0);
    this.state.cumulativeTxFeesEth[pool] = (this.state.cumulativeTxFeesEth[pool] || 0) + (row.tx_fee_eth || 0);

    const botTotalToken0 = this.state.wallet[token0] + this.state.lpPosition[pool][token0];
    const botTotalToken1 = this.state.wallet[token1] + this.state.lpPosition[pool][token1];

    const hedge0 = this.state.hedgePosition[pool][token0] || 0;
    const hedge1 = this.state.hedgePosition[pool][token1] || 0;
    const deviation0Pct = this.hedgeManager.computeDeltaPercentage(botTotalToken0, hedge0);
    const deviation1Pct = this.hedgeManager.computeDeltaPercentage(botTotalToken1, hedge1);

    const totalInventoryValueUsd = botTotalToken0 * row.price_token0 + botTotalToken1 * row.price_token1;
    const walletValueUsd = this.state.wallet[token0] * row.price_token0 + this.state.wallet[token1] * row.price_token1;
    const lpValueUsd = this.state.lpPosition[pool][token0] * row.price_token0 + this.state.lpPosition[pool][token1] * row.price_token1;
    const hedgeValueUsd = hedge0 * row.price_token0 + hedge1 * row.price_token1;

    const snapshots = this.reportPrinter.getDetailedInventoryData().filter((s: DetailedInventorySnapshot) => s.pool_address === pool);
    const prevSnapshot = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
    const lpChange0 = prevSnapshot ? 
      this.state.lpPosition[pool][token0] - prevSnapshot.active_lp_token0_amount : 
      this.state.lpPosition[pool][token0];
    const lpChange1 = prevSnapshot ? 
      this.state.lpPosition[pool][token1] - prevSnapshot.active_lp_token1_amount : 
      this.state.lpPosition[pool][token1];

    const snapshot: DetailedInventorySnapshot = {
      block_number: row.block_number,
      timestamp: row.timestamp,
      tx_hash: row.tx_hash,
      event_type: row.event_type,
      pool_address: pool,
      token0_address: token0,
      token1_address: token1,
      token0_symbol: this.state.tokenSymbols[token0] || 'UNK0',
      token1_symbol: this.state.tokenSymbols[token1] || 'UNK1',
      bot_total_inventory_token0: botTotalToken0,
      bot_total_inventory_token1: botTotalToken1,
      wallet_token0: this.state.wallet[token0],
      wallet_token1: this.state.wallet[token1],
      wallet_eth_balance: row.eth_balance,
      active_lp_token0_amount: this.state.lpPosition[pool][token0],
      active_lp_token1_amount: this.state.lpPosition[pool][token1],
      active_lp_pool_address: pool,
      hedge_position_token0: hedge0,
      hedge_position_token1: hedge1,
      hedge_last_update_block: this.state.lastHedgeBlock[pool],
      current_deviation_token0_pct: deviation0Pct * 100,
      current_deviation_token1_pct: deviation1Pct * 100,
      deviation_threshold_pct: this.deviation * 100,
      token0_price_usd: row.price_token0,
      token1_price_usd: row.price_token1,
      eth_price_usd: row.price_token0,
      aero_price_usd: row.aero_price,
      cumulative_aero_earned: this.state.cumulativeAeroEarned[pool],
      aero_earned_since_last_hedge: 0,
      cumulative_tx_fees_eth: this.state.cumulativeTxFeesEth[pool],
      tx_fees_eth_since_last_hedge: 0,
      current_tx_fee_eth: row.tx_fee_eth,
      event_amount_token0: row.wallet_amount_token0 || 0,
      event_amount_token1: row.wallet_amount_token1 || 0,
      event_add_amount_token0: row.add_amount_token0 || 0,
      event_add_amount_token1: row.add_amount_token1 || 0,
      event_remove_amount_token0: row.remove_amount_token0 || 0,
      event_remove_amount_token1: row.remove_amount_token1 || 0,
      intermediate_token0_out: row.intermediate_token0_out || 0,
      intermediate_token1_out: row.intermediate_token1_out || 0,
      lp_position_change_token0: lpChange0,
      lp_position_change_token1: lpChange1,
      total_inventory_value_usd_current_prices: totalInventoryValueUsd,
      wallet_value_usd_current_prices: walletValueUsd,
      lp_value_usd_current_prices: lpValueUsd,
      hedge_value_usd_current_prices: hedgeValueUsd,
      is_hedge_triggered: isHedgeTriggered,
      hedge_trigger_reason: hedgeTriggerReason,
      blocks_since_last_hedge: row.block_number - this.state.lastHedgeBlock[pool]
    };

    this.reportPrinter.addInventorySnapshot(snapshot);
  }


  public getDetailedInventoryData(): DetailedInventorySnapshot[] {
    return this.reportPrinter.getDetailedInventoryData();
  }



  /**
   * Print summary to console (legacy method)
   */
  public getSummary(): void {
    this.reportPrinter.printSummary(
      this.hedgeManager.getHedgeLogs(),
      this.rebalanceManager.getRebalanceLogs()
    );
  }

  /**
   * Get structured summary data as JSON object
   * @returns Summary data in structured format
   */
  public getSummaryData(): any {
    // Get hedge and rebalance logs
    const hedgeLogs = this.hedgeManager.getHedgeLogs();
    const rebalanceLogs = this.rebalanceManager.getRebalanceLogs();
    
    // Extract data from the report printer
    const inventoryData = this.reportPrinter.getDetailedInventoryData();
    
    // Basic summary structure
    return {
      bot_address: this.botContract,
      chain: this.chainName,
      block_range: {
        start: this.startBlock,
        end: this.endBlock
      },
      configuration: {
        deviation_threshold: this.deviation,
        heartbeat_interval: this.heartbeat,
        block_check_interval: this.blockCheckInterval,
        price_impact_ratio: this.priceImpactRatio,
        hedge_cost_ratio: this.hedgeCostRatio
      },
      statistics: {
        total_events: this.eventRows.length,
        hedge_events: hedgeLogs.length,
        rebalance_events: rebalanceLogs.length,
        inventory_snapshots: inventoryData.length
      },
      // Add more detailed PnL data here when available
    };
  }
  
  /**
   * Get bot address
   */
  public getBotAddress(): string {
    return this.botContract;
  }
  
  /**
   * Get start block
   */
  public getStartBlock(): number {
    return this.startBlock;
  }
  
  /**
   * Get end block
   */
  public getEndBlock(): number {
    return this.endBlock;
  }
}

