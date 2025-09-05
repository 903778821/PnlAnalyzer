import { EventRow, SimulationState } from './types';
import { ReportPrinter } from './ReportPrinter';
import { RebalanceManager } from './RebalanceManager';
import { log, logger } from './Logger';

export class EventHandler {
  private reportPrinter!: ReportPrinter;
  private rebalanceManager!: RebalanceManager;
  private deviation!: number;
  private lastValidPrices: Map<string, { price_token0: number, price_token1: number, aero_price: number, weth_price: number, block: number }> = new Map();

  constructor(reportPrinter: ReportPrinter, rebalanceManager: RebalanceManager, deviation: number) {
    this.reportPrinter = reportPrinter;
    this.rebalanceManager = rebalanceManager;
    this.deviation = deviation;
  }

  public handleLpEvent(state: SimulationState, pool: string, row: EventRow, eventType: 'add' | 'remove'): void {
    const { token0, token1 } = state.poolTokenMap[pool];
    
    // Log event based on type
    if (eventType === 'add') {
      this.reportPrinter.logAddEvent(pool, row, state);
    } else {
      this.reportPrinter.logRemoveEvent(pool, row, state);
    }
    
    // Update state with absolute values from event data
    if (eventType === 'remove') {
      // For remove events, LP position should be 0
      state.lpPosition[pool][token0] = 0;
      state.lpPosition[pool][token1] = 0;
    } else if (eventType === 'add') {
      // For add events, use the LP position from the event data
      state.lpPosition[pool][token0] = row.lp_position_amount_token0 || 0;
      state.lpPosition[pool][token1] = row.lp_position_amount_token1 || 0;
    }
    
    // Update wallet amounts from event data
    state.wallet[token0] = row.wallet_amount_token0 || 0;
    state.wallet[token1] = row.wallet_amount_token1 || 0;
    
    const hedgeStatusMessage = this.reportPrinter.generateHedgeStatusMessage(state, pool, token0, token1, this.deviation);
    this.reportPrinter.logAfterEventState(pool, state, hedgeStatusMessage);
    
    // Log to console based on event type
    this.logLpEventToConsole(row, token0, token1, state, pool, eventType);
    
    // Save historical state snapshot for weighted average price calculation
    this.saveHistoricalSnapshot(state, row.block_number, pool);
    
    // Log state snapshot
    const eventTypeUpper = eventType.toUpperCase();
    this.reportPrinter.logStateSnapshot(state, row.block_number, pool, eventTypeUpper, this.deviation, undefined, undefined, row.tx_hash, undefined, undefined);
    
  }

  private saveHistoricalSnapshot(state: SimulationState, blockNumber: number, pool: string): void {
    // Initialize historicalSnapshots if not exists
    if (!state.historicalSnapshots) {
      state.historicalSnapshots = {};
    }
    
    if (!state.historicalSnapshots[blockNumber]) {
      state.historicalSnapshots[blockNumber] = {};
    }
    
    // Get token addresses
    const { token0, token1 } = state.poolTokenMap[pool];
    
    // Save the current state snapshot using the same calculation as ReportPrinter
    state.historicalSnapshots[blockNumber][pool] = {
      wallet0: state.wallet[token0] || 0,
      wallet1: state.wallet[token1] || 0,
      lp0: state.lpPosition[pool][token0] || 0,
      lp1: state.lpPosition[pool][token1] || 0
    };
  }

  public handleRebalanceSwap(state: SimulationState, pool: string, row: EventRow): void {
    const { token0, token1 } = state.poolTokenMap[pool];
    
    this.rebalanceManager.handleRebalanceSwap(state, pool, row);
    
    // Calculate delta from swap amounts in the row data instead of wallet difference
    const swapAmountIn = parseFloat(String(row.swap_amount_in || '0'));
    const swapAmountOut = parseFloat(String(row.swap_amount_out || '0'));
    
    // Determine which token was swapped in/out based on swap addresses
    const tokenInIsToken0 = row.swap_token_in_address?.toLowerCase() === row.token0_address?.toLowerCase();
    const tokenOutIsToken0 = row.swap_token_out_address?.toLowerCase() === row.token0_address?.toLowerCase();
    
    let deltaToken0 = 0;
    let deltaToken1 = 0;
    
    if (tokenInIsToken0) {
      deltaToken0 -= swapAmountIn; // Token0 was sold (negative delta)
    } else {
      deltaToken1 -= swapAmountIn; // Token1 was sold (negative delta)
    }
    
    if (tokenOutIsToken0) {
      deltaToken0 += swapAmountOut; // Token0 was received (positive delta)
    } else {
      deltaToken1 += swapAmountOut; // Token1 was received (positive delta)
    }
    
    // Use swap-based analysis for accurate cost calculation
    const analysis = this.rebalanceManager.getSwapBasedRebalanceAnalysis(row, token0, token1, deltaToken0, deltaToken1, state, pool);
    
    this.reportPrinter.logRebalanceEvent(pool, row, state, analysis);
    
    const hedgeStatusMessage = this.reportPrinter.generateHedgeStatusMessage(state, pool, token0, token1, this.deviation);
    this.reportPrinter.logAfterEventState(pool, state, hedgeStatusMessage);
    
    this.logRebalanceToConsole(row, token0, token1, deltaToken0, deltaToken1, analysis, state);
    
    // Save historical state snapshot for weighted average price calculation
    this.saveHistoricalSnapshot(state, row.block_number, pool);
    
    this.reportPrinter.logStateSnapshot(state, row.block_number, pool, 'SWAP', this.deviation, `Notional: $${analysis.notionalValue.toFixed(2)}, Cost: $${analysis.cost.toFixed(6)}`, undefined, row.tx_hash, undefined, undefined);
  }

  private logLpEventToConsole(row: EventRow, token0: string, token1: string, state: SimulationState, pool: string, eventType: 'add' | 'remove' | 'add_remove_same_block' | 'swap_add_same_block'): void {
    const token0Symbol = state.tokenSymbols[token0] || token0;
    const token1Symbol = state.tokenSymbols[token1] || token1;
    
    if (eventType === 'add') {
      const addToken0 = row.add_amount_token0 || 0;
      const addToken1 = row.add_amount_token1 || 0;
      log.lp(`Block ${row.block_number}: ADD ${addToken0.toFixed(6)} ${token0Symbol} + ${addToken1.toFixed(2)} ${token1Symbol} to LP`);
    } else if (eventType === 'remove') {
      const removeToken0 = row.remove_amount_token0 || 0;
      const removeToken1 = row.remove_amount_token1 || 0;
      log.lp(`Block ${row.block_number}: REMOVE ${removeToken0.toFixed(6)} ${token0Symbol} + ${removeToken1.toFixed(2)} ${token1Symbol} from LP`);
    } else if (eventType === 'add_remove_same_block') {
      // For add_remove_same_block, show both add and remove amounts
      const addToken0 = row.add_amount_token0 || 0;
      const addToken1 = row.add_amount_token1 || 0;
      const removeToken0 = row.remove_amount_token0 || 0;
      const removeToken1 = row.remove_amount_token1 || 0;
      log.lp(`Block ${row.block_number}: ADD_REMOVE_SAME_BLOCK (Add: ${addToken0.toFixed(6)} ${token0Symbol} + ${addToken1.toFixed(2)} ${token1Symbol}, Remove: ${removeToken0.toFixed(6)} ${token0Symbol} + ${removeToken1.toFixed(2)} ${token1Symbol})`);
    }
    
    // Common logging for both event types
    log.lp(`  LP Position now: ${state.lpPosition[pool][token0].toFixed(6)} ${token0Symbol}, ${state.lpPosition[pool][token1].toFixed(2)} ${token1Symbol}`);
    log.lp(`  Wallet now: ${state.wallet[token0].toFixed(6)} ${token0Symbol}, ${state.wallet[token1].toFixed(2)} ${token1Symbol}`);
  }

  private logRebalanceToConsole(row: EventRow, token0: string, token1: string, deltaToken0: number, deltaToken1: number, analysis: any, state: SimulationState): void {
    const token0Symbol = state.tokenSymbols[token0] || token0;
    const token1Symbol = state.tokenSymbols[token1] || token1;
    
    log.lp(`Block ${row.block_number}: SWAP ${deltaToken0.toFixed(6)} ${token0Symbol} + ${deltaToken1.toFixed(2)} ${token1Symbol}`);
    log.lp(`  Notional: $${analysis.notionalValue.toFixed(2)}, Cost: $${analysis.cost.toFixed(2)}`);
  }

  public async processAllEvents(
    eventRows: any[], 
    state: any, 
    hedgeManager: any, 
    pnlCalculator: any,
    createInventorySnapshot: (pool: string, row: any, isHedgeTriggered: boolean, triggerReason: string) => void
  ): Promise<void> {
    if (eventRows.length === 0) return;

    // Get the block range from events
    const startBlock = Math.min(...eventRows.map(row => row.block_number));
    const endBlock = Math.max(...eventRows.map(row => row.block_number));

    // Create a map of events by block number
    const eventsByBlock = new Map<number, any[]>();
    for (const row of eventRows) {
      if (!eventsByBlock.has(row.block_number)) {
        eventsByBlock.set(row.block_number, []);
      }
      eventsByBlock.get(row.block_number)!.push(row);
    }

    // Process every block in the range, including blocks without events
    for (let block = startBlock; block <= endBlock; block++) {
      const blockEvents = eventsByBlock.get(block) || [];
      
      // Skip blocks with no events and no pools to check
      if (blockEvents.length === 0 && this.lastValidPrices.size === 0) continue;
      
      // Get pool info from first event or use the first available pool
      let pool = '';
      let token0 = '';
      let token1 = '';
      
      if (blockEvents.length > 0) {
        const firstEvent = blockEvents[0];
        pool = firstEvent.pool_address;
        if (state.poolTokenMap[pool]) {
          token0 = state.poolTokenMap[pool].token0;
          token1 = state.poolTokenMap[pool].token1;
        }
        
        // Update last valid prices for this pool
        if (firstEvent.price_token0 && firstEvent.price_token1) {
          this.lastValidPrices.set(pool, {
            price_token0: firstEvent.price_token0,
            price_token1: firstEvent.price_token1,
            aero_price: firstEvent.aero_price || 0,
            weth_price: firstEvent.weth_price || 0, // WETH price in USDC
            block: block
          });
        }
      } else {
        // For blocks without events, use the first available pool with valid prices
        for (const [poolAddress, priceData] of this.lastValidPrices.entries()) {
          if (state.poolTokenMap[poolAddress]) {
            pool = poolAddress;
            token0 = state.poolTokenMap[pool].token0;
            token1 = state.poolTokenMap[pool].token1;
            break;
          }
        }
      }
      
      if (!pool || !token0 || !token1) continue;

      // Check for add_remove_same_block events in this block and group them
      const addRemoveSameBlockEvents = blockEvents.filter(row => row.event_type === 'add_remove_same_block');
      
      // Check for swap_add_same_block pattern: swap and add events in the same block
      const swapEvents = blockEvents.filter(row => row.event_type === 'swap');
      const addEvents = blockEvents.filter(row => row.event_type === 'add');
      
      // Filter out events that are already processed
      const otherEvents = blockEvents.filter(row => 
        row.event_type !== 'add_remove_same_block' && 
        !(row.event_type === 'swap' && addEvents.length > 0) &&
        !(row.event_type === 'add' && swapEvents.length > 0)
      );
      
      // Process add_remove_same_block events as pairs
      if (addRemoveSameBlockEvents.length === 2) {
        this.processAddRemoveSameBlockPair(state, pool, addRemoveSameBlockEvents, createInventorySnapshot);
        
        // Check hedging only after processing both transactions
        const lastRow = addRemoveSameBlockEvents[1];
        
        // Handle intermediate token outflows first (before hedge check)
        // Use RebalanceManager to handle intermediate token outflows
        this.rebalanceManager.handleIntermediateTokenOutflow(state, lastRow, pool, this.reportPrinter);
        hedgeManager.handleInventoryAndHedging(state, pool, token0, token1, block, lastRow, pnlCalculator, this.reportPrinter, createInventorySnapshot, this.rebalanceManager);
      }
      
      // Process swap_add_same_block pattern
      if (swapEvents.length > 0 && addEvents.length > 0) {
        this.processSwapAddSameBlock(state, pool, swapEvents, addEvents, createInventorySnapshot);
        
        // Check hedging after processing both swap and add
        const lastEvent = addEvents[addEvents.length - 1];
        
        // Handle intermediate token outflows first (before hedge check)
        // Use RebalanceManager to handle intermediate token outflows
        this.rebalanceManager.handleIntermediateTokenOutflow(state, lastEvent, pool, this.reportPrinter);
        hedgeManager.handleInventoryAndHedging(state, pool, token0, token1, block, lastEvent, pnlCalculator, this.reportPrinter, createInventorySnapshot, this.rebalanceManager);
      }
      
      // Process other events normally
      for (const row of otherEvents) {
        this.processEvent(state, pool, row);
        createInventorySnapshot(pool, row, false, '');
        
        // Handle intermediate token outflows first (before hedge check)
        // Use RebalanceManager to handle intermediate token outflows
        this.rebalanceManager.handleIntermediateTokenOutflow(state, row, pool, this.reportPrinter);
        hedgeManager.handleInventoryAndHedging(state, pool, token0, token1, block, row, pnlCalculator, this.reportPrinter, createInventorySnapshot, this.rebalanceManager);
      }
      
      // ALWAYS check for heartbeat hedging at the end of each block, regardless of whether there were events
      if (this.lastValidPrices.has(pool)) {
        const lastPrices = this.lastValidPrices.get(pool)!;
        const eventRow: EventRow = {
          tx_hash: `heartbeat_${block}`,
          block_number: block,
          timestamp: Date.now(),
          from_address: '',
          to_address: '',
          pool_address: pool,
          pool_protocol: 'UniswapV3', // Add missing field
          token0_address: token0,
          token1_address: token1,
          wallet_amount_token0: state.wallet[token0] || 0,
          wallet_amount_token1: state.wallet[token1] || 0,
          add_amount_token0: 0,
          add_amount_token1: 0,
          remove_amount_token0: 0,
          remove_amount_token1: 0,
          lp_position_amount_token0: state.lpPosition[pool]?.[token0] || 0,
          lp_position_amount_token1: state.lpPosition[pool]?.[token1] || 0,
          eth_balance: 0,
          tx_fee_eth: 0,
          price_token0: lastPrices.price_token0,
          price_token1: lastPrices.price_token1,
          event_type: 'heartbeat_check',
          amount_aero: 0,
          aero_price: lastPrices.aero_price,
          weth_price: lastPrices.weth_price || 0, // WETH price in USDC
          swap_amount_in: 0,
          swap_amount_out: 0,
          // Add intermediate token outflow fields for hedge trigger check
          intermediate_token0_out: 0,
          intermediate_token1_out: 0
        };
        
        // Check for heartbeat hedging with valid price data
        // For heartbeat events, we still check intermediate token outflows
        // even though they are set to 0 in the eventRow
        // Use RebalanceManager to handle intermediate token outflows
        this.rebalanceManager.handleIntermediateTokenOutflow(state, eventRow, pool, this.reportPrinter);
        hedgeManager.handleInventoryAndHedging(state, pool, token0, token1, block, eventRow, pnlCalculator, this.reportPrinter, createInventorySnapshot, this.rebalanceManager);
      }
    }
  }

  // Removed performHeartbeatCheck method as we now handle hedging directly with event rows



  private processEvent(state: any, pool: string, row: any): void {
    switch (row.event_type) {
      case 'add':
      case 'remove':
        this.handleLpEvent(state, pool, row, row.event_type);
        break;
      case 'add_remove_same_block':
        // Should not reach here, add_remove_same_block is handled by processAddRemoveSameBlockPair
        logger.warn(`processEvent called for add_remove_same_block transaction ${row.tx_hash}`);
        break;
      case 'swap':
      case 'rebalance_swap':
        this.handleRebalanceSwap(state, pool, row);
        break;
    }
  }

  /**
   * Process a pair of add_remove_same_block transactions together
   * Handles both cases: remove->add and add->remove
   */
  private processAddRemoveSameBlockPair(
    state: any, 
    pool: string, 
    eventPair: any[], 
    createInventorySnapshot: (pool: string, row: any, isHedgeTriggered: boolean, triggerReason: string) => void
  ): void {
    if (eventPair.length !== 2) {
      console.error(`Expected 2 add_remove_same_block events, got ${eventPair.length}`);
      return;
    }

    const { token0, token1 } = state.poolTokenMap[pool];
    const [firstTx, secondTx] = eventPair;

    // Determine transaction order by checking first transaction
    const firstHasRemove = (firstTx.remove_amount_token0 || 0) > 0 || (firstTx.remove_amount_token1 || 0) > 0;
    const firstHasAdd = (firstTx.add_amount_token0 || 0) > 0 || (firstTx.add_amount_token1 || 0) > 0;

    if (firstHasRemove && !firstHasAdd) {
      // Case 1: First transaction is REMOVE, second is ADD (remove->add)
      this.processRemoveAddSequence(state, pool, firstTx, secondTx, token0, token1, createInventorySnapshot);
    } else if (firstHasAdd && !firstHasRemove) {
      // Case 2: First transaction is ADD, second is REMOVE (add->remove)
      this.processAddRemoveSequence(state, pool, firstTx, secondTx, token0, token1, createInventorySnapshot);
    } else {
      console.error(`Invalid add_remove_same_block sequence: firstTx has add=${firstHasAdd}, remove=${firstHasRemove}`);
    }
  }

  /**
   * Process remove->add sequence
   */
  private processRemoveAddSequence(
    state: any, pool: string, removeTx: any, addTx: any, token0: string, token1: string,
    createInventorySnapshot: (pool: string, row: any, isHedgeTriggered: boolean, triggerReason: string) => void
  ): void {
    // For remove transaction: wallet_amount_token + remove_amount_token = actual wallet before remove
    const removeAmount0 = removeTx.remove_amount_token0 || 0;
    const removeAmount1 = removeTx.remove_amount_token1 || 0;
    
    const adjustedWallet0 = Math.max(0, (removeTx.wallet_amount_token0 || 0) + removeAmount0);
    const adjustedWallet1 = Math.max(0, (removeTx.wallet_amount_token1 || 0) + removeAmount1);

    state.lpPosition[pool][token0] = 0;
    state.lpPosition[pool][token1] = 0;
    state.wallet[token0] = adjustedWallet0;
    state.wallet[token1] = adjustedWallet1;

    // Log and snapshot for REMOVE transaction
    this.logLpEventToConsole(removeTx, token0, token1, state, pool, 'add_remove_same_block');
    const hedgeStatusMessage1 = this.reportPrinter.generateHedgeStatusMessage(state, pool, token0, token1, this.deviation);
    this.reportPrinter.logAfterEventState(pool, state, hedgeStatusMessage1);
    
    // Save historical state snapshot for weighted average price calculation
    this.saveHistoricalSnapshot(state, removeTx.block_number, pool);
    
    this.reportPrinter.logStateSnapshot(state, removeTx.block_number, pool, 'ADD_REMOVE_SAME_BLOCK', this.deviation, undefined, undefined, removeTx.tx_hash, undefined, undefined);
    createInventorySnapshot(pool, removeTx, false, '');

    // Process ADD transaction with original wallet amounts (they're already correct)
    state.lpPosition[pool][token0] = addTx.lp_position_amount_token0 || 0;
    state.lpPosition[pool][token1] = addTx.lp_position_amount_token1 || 0;
    state.wallet[token0] = addTx.wallet_amount_token0 || 0;
    state.wallet[token1] = addTx.wallet_amount_token1 || 0;

    // Log and snapshot for ADD transaction
    this.logLpEventToConsole(addTx, token0, token1, state, pool, 'add_remove_same_block');
    const hedgeStatusMessage2 = this.reportPrinter.generateHedgeStatusMessage(state, pool, token0, token1, this.deviation);
    this.reportPrinter.logAfterEventState(pool, state, hedgeStatusMessage2);
    
    // Save historical state snapshot for weighted average price calculation
    this.saveHistoricalSnapshot(state, addTx.block_number, pool);
    
    this.reportPrinter.logStateSnapshot(state, addTx.block_number, pool, 'ADD_REMOVE_SAME_BLOCK', this.deviation, undefined, undefined, addTx.tx_hash, undefined, undefined);
    createInventorySnapshot(pool, addTx, false, '');
  }

  /**
   * Process add->remove sequence
   */
  private processAddRemoveSequence(
    state: any, pool: string, addTx: any, removeTx: any, token0: string, token1: string,
    createInventorySnapshot: (pool: string, row: any, isHedgeTriggered: boolean, triggerReason: string) => void
  ): void {
    // For add transaction: wallet_amount_token - add_amount_token = actual wallet before add
    const addAmount0 = addTx.add_amount_token0 || 0;
    const addAmount1 = addTx.add_amount_token1 || 0;
    
    const adjustedWallet0 = Math.max(0, (addTx.wallet_amount_token0 || 0) - addAmount0);
    const adjustedWallet1 = Math.max(0, (addTx.wallet_amount_token1 || 0) - addAmount1);

    state.lpPosition[pool][token0] = addTx.lp_position_amount_token0 || 0;
    state.lpPosition[pool][token1] = addTx.lp_position_amount_token1 || 0;
    state.wallet[token0] = adjustedWallet0;
    state.wallet[token1] = adjustedWallet1;

    // Log and snapshot for ADD transaction
    this.logLpEventToConsole(addTx, token0, token1, state, pool, 'add_remove_same_block');
    const hedgeStatusMessage1 = this.reportPrinter.generateHedgeStatusMessage(state, pool, token0, token1, this.deviation);
    this.reportPrinter.logAfterEventState(pool, state, hedgeStatusMessage1);
    
    // Save historical state snapshot for weighted average price calculation
    this.saveHistoricalSnapshot(state, addTx.block_number, pool);
    
    this.reportPrinter.logStateSnapshot(state, addTx.block_number, pool, 'ADD_REMOVE_SAME_BLOCK', this.deviation, undefined, undefined, addTx.tx_hash, undefined, undefined);
    createInventorySnapshot(pool, addTx, false, '');

    // Process REMOVE transaction with original wallet amounts (they're already correct)
    state.lpPosition[pool][token0] = 0; // Remove sets LP to 0
    state.lpPosition[pool][token1] = 0;
    state.wallet[token0] = removeTx.wallet_amount_token0 || 0;
    state.wallet[token1] = removeTx.wallet_amount_token1 || 0;

    // Log and snapshot for REMOVE transaction
    this.logLpEventToConsole(removeTx, token0, token1, state, pool, 'add_remove_same_block');
    const hedgeStatusMessage2 = this.reportPrinter.generateHedgeStatusMessage(state, pool, token0, token1, this.deviation);
    this.reportPrinter.logAfterEventState(pool, state, hedgeStatusMessage2);
    
    // Save historical state snapshot for weighted average price calculation
    this.saveHistoricalSnapshot(state, removeTx.block_number, pool);
    
    this.reportPrinter.logStateSnapshot(state, removeTx.block_number, pool, 'ADD_REMOVE_SAME_BLOCK', this.deviation, undefined, undefined, removeTx.tx_hash, undefined, undefined);
    createInventorySnapshot(pool, removeTx, false, '');
  }

  /**
   * Process swap_add_same_block pattern: swap followed by add in the same block
   * Fix the swap event's wallet amounts using previous block's wallet state
   */
  private processSwapAddSameBlock(
    state: any, 
    pool: string, 
    swapEvents: any[], 
    addEvents: any[], 
    createInventorySnapshot: (pool: string, row: any, isHedgeTriggered: boolean, triggerReason: string) => void
  ): void {
    const { token0, token1 } = state.poolTokenMap[pool];
    
    // Get the previous block's wallet amounts from historical snapshots
    const currentBlock = swapEvents[0].block_number;
    const prevBlock = currentBlock - 1;
    
    let prevBlockWallet0 = 0;
    let prevBlockWallet1 = 0;
    
    // Try to get previous block wallet amounts from historical snapshots
    if (state.historicalSnapshots && state.historicalSnapshots[prevBlock] && state.historicalSnapshots[prevBlock][pool]) {
      prevBlockWallet0 = state.historicalSnapshots[prevBlock][pool].wallet0;
      prevBlockWallet1 = state.historicalSnapshots[prevBlock][pool].wallet1;
    } else {
      // Fallback: use current state wallet amounts (might not be accurate)
      prevBlockWallet0 = state.wallet[token0] || 0;
      prevBlockWallet1 = state.wallet[token1] || 0;
    }
    
    // Process each swap event first with corrected wallet amounts
    for (const swapEvent of swapEvents) {
      const swapAmountIn = parseFloat(swapEvent.swap_amount_in || '0');
      const swapAmountOut = parseFloat(swapEvent.swap_amount_out || '0');
      
      if (swapAmountIn > 0 && swapAmountOut > 0) {
        // Determine which token was swapped in/out
        const tokenInIsToken0 = swapEvent.swap_token_in_address?.toLowerCase() === swapEvent.token0_address?.toLowerCase();
        const tokenOutIsToken0 = swapEvent.swap_token_out_address?.toLowerCase() === swapEvent.token0_address?.toLowerCase();
        
        let correctedWallet0 = prevBlockWallet0;
        let correctedWallet1 = prevBlockWallet1;
        
        if (tokenInIsToken0) {
          // Token0 was swapped in (sold), so subtract from wallet
          correctedWallet0 -= swapAmountIn;
        } else {
          // Token1 was swapped in (sold), so subtract from wallet  
          correctedWallet1 -= swapAmountIn;
        }
        
        if (tokenOutIsToken0) {
          // Token0 was received, so add to wallet
          correctedWallet0 += swapAmountOut;
        } else {
          // Token1 was received, so add to wallet
          correctedWallet1 += swapAmountOut;
        }
        
        // Update state with corrected swap wallet amounts
        state.wallet[token0] = correctedWallet0;
        state.wallet[token1] = correctedWallet1;
        
        // Process swap event manually without calling handleRebalanceSwap to avoid wallet overwrite
        const beforeWallet0 = state.wallet[token0] || 0;
        const beforeWallet1 = state.wallet[token1] || 0;
        
        // Let RebalanceManager do its analysis but don't let it update wallet state
        const originalWallet0 = swapEvent.wallet_amount_token0;
        const originalWallet1 = swapEvent.wallet_amount_token1;
        
        // Temporarily set event data to corrected values for analysis
        swapEvent.wallet_amount_token0 = correctedWallet0;
        swapEvent.wallet_amount_token1 = correctedWallet1;
        
        this.rebalanceManager.handleRebalanceSwap(state, pool, swapEvent);
        
        // Calculate delta using corrected wallet amounts
        const deltaToken0 = state.wallet[token0] - beforeWallet0;
        const deltaToken1 = state.wallet[token1] - beforeWallet1;
        
        // Restore corrected wallet amounts in case RebalanceManager changed them
        state.wallet[token0] = correctedWallet0;
        state.wallet[token1] = correctedWallet1;
        
        // Use swap-based analysis for accurate cost calculation
        const analysis = this.rebalanceManager.getSwapBasedRebalanceAnalysis(swapEvent, token0, token1, deltaToken0, deltaToken1, state, pool);
        
        this.reportPrinter.logRebalanceEvent(pool, swapEvent, state, analysis);
        
        const hedgeStatusMessage = this.reportPrinter.generateHedgeStatusMessage(state, pool, token0, token1, this.deviation);
        this.reportPrinter.logAfterEventState(pool, state, hedgeStatusMessage);
        
        this.logRebalanceToConsole(swapEvent, token0, token1, deltaToken0, deltaToken1, analysis, state);
        
        // Save historical state snapshot for weighted average price calculation
        this.saveHistoricalSnapshot(state, swapEvent.block_number, pool);
        
        this.reportPrinter.logStateSnapshot(state, swapEvent.block_number, pool, 'SWAP', this.deviation, `Notional: $${analysis.notionalValue.toFixed(2)}, Cost: $${analysis.cost.toFixed(6)}`, undefined, swapEvent.tx_hash, undefined, undefined);
        
        // Restore original event data
        swapEvent.wallet_amount_token0 = originalWallet0;
        swapEvent.wallet_amount_token1 = originalWallet1;          
        createInventorySnapshot(pool, swapEvent, false, '');
      }
    }
    
    // Then process add events - calculate correct wallet state after add
    for (const addEvent of addEvents) {
      // Update LP position from add event
      state.lpPosition[pool][token0] = addEvent.lp_position_amount_token0 || 0;
      state.lpPosition[pool][token1] = addEvent.lp_position_amount_token1 || 0;
      
      // Calculate wallet state after add: current corrected wallet - add amounts
      const addAmount0 = addEvent.add_amount_token0 || 0;
      const addAmount1 = addEvent.add_amount_token1 || 0;
      
      state.wallet[token0] = Math.max(0, state.wallet[token0] - addAmount0);
      state.wallet[token1] = Math.max(0, state.wallet[token1] - addAmount1);
      
      this.handleLpEvent(state, pool, addEvent, 'add');
      createInventorySnapshot(pool, addEvent, false, '');
    }
  }

}