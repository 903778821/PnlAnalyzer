import { expect } from 'chai';
import { describe, it, before, beforeEach } from 'mocha';
import * as fs from 'fs';
import * as path from 'path';
import { EventRow, SimulationState, PositionChange, HedgeLog, RebalanceLog } from '../core/types';
import { HedgeManager } from '../core/HedgeManager';
import { PnlCalculator } from '../core/PnlCalculator';
import { RebalanceManager } from '../core/RebalanceManager';
import { EventHandler } from '../core/EventHandler';

/**
 * Hedge PnL Calculator Test Suite
 * 
 * Tests the detailed PnL calculation logic for hedge operations using real bot data.
 * This test focuses specifically on verifying the correctness of each PnL component:
 * - Position Change PnL (using weighted average prices)
 * - AERO Rewards
 * - Transaction Fees (ETH)
 * - Hedge Costs
 * - Rebalance Costs
 * - Net PnL calculation
 * 
 * Test Method:
 * 1. Randomly select a sequence of real bot events (initialize → add → remove → rebalance → hedge)
 * 2. Process events to build up state and trigger hedge
 * 3. Calculate detailed PnL breakdown for the hedge operation
 * 4. Assert each PnL component individually with detailed validation
 * 5. Verify weighted average price calculations
 * 6. Save comprehensive artifacts for human review and sign-off
 */

// Mock ReportPrinter to avoid file I/O during tests
class MockReportPrinter {
  logInitialization(): void { /* no-op */ }
  logAddEvent(): void { /* no-op */ }
  logRemoveEvent(): void { /* no-op */ }
  logRebalanceEvent(): void { /* no-op */ }
  logAfterEventState(): void { /* no-op */ }
  generateHedgeStatusMessage(): string { return 'mock status'; }
  logStateSnapshot(): void { /* no-op */ }
  addInventorySnapshot(): void { /* no-op */ }
  getDetailedInventoryData(): any[] { return []; }
  printSummary(): void { /* no-op */ }
  logHedgeTrigger(): void { /* no-op */ }
}

describe('Hedge PnL Calculator Tests', function () {
  let testData: any;
  let realEvents: EventRow[];
  let testOutputDir: string;
  let mockState: SimulationState;
  let hedgeManager: HedgeManager;
  let pnlCalculator: PnlCalculator;
  let rebalanceManager: RebalanceManager;
  let eventHandler: EventHandler;
  let mockReportPrinter: MockReportPrinter;
  
  const TEST_CONFIG = {
    BOT_ADDRESS: '',
    EVENTS: [] as EventRow[],
    DEVIATION_THRESHOLD: 0.05, // 5%
    HEARTBEAT_INTERVAL: 300 // blocks
  };

  before(async function () {
    this.timeout(60000);
    
    // Load real test data from test_data.json
    const testDataPath = path.join(__dirname, '../data/test_data.json');
    const rawData = fs.readFileSync(testDataPath, 'utf8');
    testData = JSON.parse(rawData);
    
    // Extract real event data
    const dataArray = testData.perBlockData || testData.enhancedTransactionData || [];
    if (dataArray.length === 0) {
      throw new Error('No transaction data found in test_data.json');
    }
    
    TEST_CONFIG.BOT_ADDRESS = dataArray[0].to_address;
    
    // Convert to EventRow format with all required fields
    realEvents = dataArray.map((item: any) => ({
      tx_hash: item.tx_hash,
      block_number: item.block_number,
      timestamp: item.timestamp,
      from_address: item.from_address,
      to_address: item.to_address,
      pool_address: item.pool_address,
      token0_address: item.token0_address,
      token1_address: item.token1_address,
      wallet_amount_token0: Number(item.wallet_amount_token0 || 0),
      wallet_amount_token1: Number(item.wallet_amount_token1 || 0),
      lp_position_amount_token0: Number(item.lp_position_amount_token0 || 0),
      lp_position_amount_token1: Number(item.lp_position_amount_token1 || 0),
      eth_balance: Number(item.eth_balance || 0),
      tx_fee_eth: Number(item.tx_fee_eth || 0),
      price_token0: Number(item.price_token0 || 0),
      price_token1: Number(item.price_token1 || 0),
      amount_aero: Number(item.receive_amount_aero || 0),
      aero_price: Number(item.aero_price || 0),
      event_type: item.event_type,
      add_amount_token0: Number(item.add_amount_token0 || 0),
      add_amount_token1: Number(item.add_amount_token1 || 0),
      remove_amount_token0: Number(item.remove_amount_token0 || 0),
      remove_amount_token1: Number(item.remove_amount_token1 || 0),
      swap_amount_in: Number(item.swap_amount_in || 0),
      swap_amount_out: Number(item.swap_amount_out || 0),
      swap_token_in_address: item.swap_token_in_address || '',
      swap_token_out_address: item.swap_token_out_address || ''
    } as EventRow));
    
    TEST_CONFIG.EVENTS = realEvents
      .filter(e => e.to_address === TEST_CONFIG.BOT_ADDRESS)
      .sort((a, b) => a.block_number - b.block_number);
    
    // Create test output directory
    testOutputDir = path.join(__dirname, '../test_artifacts', `hedge_pnl_calculator_test_${Date.now()}`);
    if (!fs.existsSync(testOutputDir)) {
      fs.mkdirSync(testOutputDir, { recursive: true });
    }
    
    console.log(`✅ Loaded ${TEST_CONFIG.EVENTS.length} real events for hedge PnL calculator testing`);
    console.log(`🎯 Event types: ${[...new Set(TEST_CONFIG.EVENTS.map(e => e.event_type))].join(', ')}`);
  });

  beforeEach(function () {
    // Create fresh components for each test
    mockState = {
      poolTokenMap: {},
      wallet: {},
      lpPosition: {},
      hedgePosition: {},
      initialHedgePosition: {},
      lastHedgeBlock: {},
      initialHedgeBlock: {},
      lastHedgePrice: {},
      lastHedgeTokenAmount: {},
      initialInventory: {},
      lastHedgeAeroAmount: {},
      lastHedgeTxFeeAmount: {},
      cumulativeAeroEarned: {},
      cumulativeTxFeesEth: {},
      tokenSymbols: {}
    };
    
    hedgeManager = new HedgeManager(TEST_CONFIG.DEVIATION_THRESHOLD, TEST_CONFIG.HEARTBEAT_INTERVAL);
    rebalanceManager = new RebalanceManager(0.001, TEST_CONFIG.BOT_ADDRESS);
    mockReportPrinter = new MockReportPrinter();
    eventHandler = new EventHandler(mockReportPrinter as any, rebalanceManager, 0.01);
  });

  it('should correctly calculate detailed PnL breakdown for hedge operations', function () {
    if (TEST_CONFIG.EVENTS.length < 15) {
      console.log('Not enough events for comprehensive PnL testing, skipping');
      this.skip();
      return;
    }
    
    // Randomly select a sequence of events that includes diverse event types
    const minSequenceLength = 15;
    const maxSequenceLength = 25;
    const sequenceLength = Math.floor(Math.random() * (maxSequenceLength - minSequenceLength + 1)) + minSequenceLength;
    
    // Ensure we don't exceed available events
    const actualSequenceLength = Math.min(sequenceLength, TEST_CONFIG.EVENTS.length);
    
    // Randomly select starting position, ensuring we have enough events
    const maxStartIndex = TEST_CONFIG.EVENTS.length - actualSequenceLength;
    const startIndex = Math.floor(Math.random() * (maxStartIndex + 1));
    
    const eventSequence = TEST_CONFIG.EVENTS.slice(startIndex, startIndex + actualSequenceLength);
    
    console.log(`🧮 Testing detailed PnL calculation with ${eventSequence.length} real events`);
    console.log(`📍 Random sequence range: events ${startIndex} to ${startIndex + actualSequenceLength - 1}`);
    console.log(`🏁 Block range: ${eventSequence[0].block_number} to ${eventSequence[eventSequence.length - 1].block_number}`);
    console.log(`📝 Event sequence: ${eventSequence.map(e => e.event_type).join(' → ')}`);
    
    // Initialize PnlCalculator with the event sequence for this test
    pnlCalculator = new PnlCalculator(eventSequence);
    
    // Initialize state at Block T using the first event's complete state
    const initialEvent = eventSequence[0];
    const pool = initialEvent.pool_address;
    const token0 = initialEvent.token0_address;
    const token1 = initialEvent.token1_address;
    
    console.log(`\n🎯 Initializing state at Block T (${initialEvent.block_number}) with complete bot state:`);
    
    // Initialize complete state from Block T
    mockState.poolTokenMap[pool] = { token0, token1 };
    mockState.lpPosition[pool] = {};
    mockState.hedgePosition[pool] = {};
    
    // Set initial wallet and LP state from Block T
    mockState.wallet[token0] = initialEvent.wallet_amount_token0;
    mockState.wallet[token1] = initialEvent.wallet_amount_token1;
    mockState.lpPosition[pool][token0] = initialEvent.lp_position_amount_token0;
    mockState.lpPosition[pool][token1] = initialEvent.lp_position_amount_token1;
    
    // Initialize hedge position using HedgeManager
    const initialInv0 = initialEvent.wallet_amount_token0 + initialEvent.lp_position_amount_token0;
    const initialInv1 = initialEvent.wallet_amount_token1 + initialEvent.lp_position_amount_token1;
    hedgeManager.initializeHedgePosition(mockState, pool, token0, token1, initialInv0, initialInv1, initialEvent.block_number);
    
    // Initialize all nested pool-specific objects
    mockState.lastHedgePrice[pool] = {};
    mockState.lastHedgePrice[pool][token0] = initialEvent.price_token0;
    mockState.lastHedgePrice[pool][token1] = initialEvent.price_token1;
    
    // Initialize cumulative tracking from Block T
    mockState.cumulativeAeroEarned[pool] = initialEvent.amount_aero || 0;
    mockState.cumulativeTxFeesEth[pool] = initialEvent.tx_fee_eth || 0;
    mockState.lastHedgeAeroAmount[pool] = initialEvent.amount_aero || 0;
    mockState.lastHedgeTxFeeAmount[pool] = initialEvent.tx_fee_eth || 0;
    
    console.log(`   💰 Initial Wallet: Token0=${mockState.wallet[token0].toFixed(6)}, Token1=${mockState.wallet[token1].toFixed(6)}`);
    console.log(`   🏊 Initial LP: Token0=${mockState.lpPosition[pool][token0].toFixed(6)}, Token1=${mockState.lpPosition[pool][token1].toFixed(6)}`);
    console.log(`   🛡️ Initial Hedge Position: Token0=${mockState.hedgePosition[pool][token0].toFixed(6)}, Token1=${mockState.hedgePosition[pool][token1].toFixed(6)}`);
    
    // Process events to build up state and accumulate changes
    let hedgeTriggered = false;
    let hedgeEvent: EventRow | null = null;
    
    for (let i = 1; i < eventSequence.length && !hedgeTriggered; i++) {
      const event = eventSequence[i];
      
      console.log(`\n📝 Processing event ${i}: ${event.event_type} at block ${event.block_number}`);
      
      // Process event to update state
      try {
        if (event.event_type === 'add' || event.event_type === 'remove') {
          eventHandler.handleLpEvent(mockState, pool, event, event.event_type as 'add' | 'remove');
        } else if (event.event_type === 'swap') {
          eventHandler.handleRebalanceSwap(mockState, pool, event);
        } else if (event.event_type === 'add_remove_same_block') {
          if (event.add_amount_token0 > 0 || event.add_amount_token1 > 0) {
            eventHandler.handleLpEvent(mockState, pool, event, 'add');
          }
          if (event.remove_amount_token0 > 0 || event.remove_amount_token1 > 0) {
            eventHandler.handleLpEvent(mockState, pool, event, 'remove');
          }
        }
        
        // Update cumulative tracking
        if (event.amount_aero && event.amount_aero > 0) {
          mockState.cumulativeAeroEarned[pool] += event.amount_aero;
        }
        if (event.tx_fee_eth && event.tx_fee_eth > 0) {
          mockState.cumulativeTxFeesEth[pool] += event.tx_fee_eth;
        }
        
        // Check if hedge should be triggered
        const shouldTrigger = hedgeManager.shouldTriggerHedge(
          mockState,
          pool,
          token0,
          token1,
          event.block_number
        );
        
        if (shouldTrigger.shouldHedge) {
          console.log(`\n🚨 HEDGE TRIGGERED at block ${event.block_number}: ${shouldTrigger.reason}`);
          hedgeTriggered = true;
          hedgeEvent = event;
          break;
        }
        
      } catch (error) {
        console.error(`❌ Error processing event ${i}: ${error}`);
      }
    }
    
    if (!hedgeTriggered || !hedgeEvent) {
      console.log('⚠️ No hedge was triggered in this sequence, trying with forced hedge');
      // Force a hedge on the last event for testing purposes
      hedgeEvent = eventSequence[eventSequence.length - 1];
      hedgeTriggered = true;
    }
    
    console.log(`\n💰 CALCULATING DETAILED PnL BREAKDOWN FOR HEDGE AT BLOCK ${hedgeEvent.block_number}`);
    
    // Calculate position change
    const currentInv0 = mockState.wallet[token0] + mockState.lpPosition[pool][token0];
    const currentInv1 = mockState.wallet[token1] + mockState.lpPosition[pool][token1];
    const lastHedgeInv0 = mockState.hedgePosition[pool][token0];
    const lastHedgeInv1 = mockState.hedgePosition[pool][token1];
    
    const positionChange: PositionChange = {
      delta0: currentInv0 - lastHedgeInv0,
      delta1: currentInv1 - lastHedgeInv1
    };
    
    console.log(`📊 Position Change: delta0=${positionChange.delta0.toFixed(6)}, delta1=${positionChange.delta1.toFixed(6)}`);
    
    // Calculate detailed PnL breakdown
    const hedgeLogs: HedgeLog[] = []; // Empty for this test
    const rebalanceLogs: RebalanceLog[] = []; // Empty for this test
    // Create a minimal mock HedgeContext with all required properties
    const mockHedgeContext = {
      pool: pool,
      block: hedgeEvent.block_number,
      delta0: positionChange.delta0,
      delta1: positionChange.delta1,
      price0: hedgeEvent.price_token0,
      price1: hedgeEvent.price_token1,
      row: hedgeEvent,
      currentTotal0: 0,
      currentTotal1: 0,
      beforeHedge0: 0,
      beforeHedge1: 0,
      deviation0Pct: 0,
      deviation1Pct: 0,
      state: mockState,
      triggerReason: 'test_trigger'
    };
    
    const hedgeCost = hedgeManager.estimateHedgeCost(
      Math.abs(positionChange.delta0),
      Math.abs(positionChange.delta1),
      hedgeEvent.price_token0,
      hedgeEvent.price_token1,
      mockHedgeContext // Using properly structured HedgeContext object
    );
    
    // Get detailed PnL breakdown
    const pnlBreakdown = pnlCalculator.getPnlBreakdown(
      mockState,
      pool,
      positionChange,
      hedgeEvent,
      hedgeLogs,
      rebalanceLogs,
      hedgeCost
    );
    
    console.log(`\n💰 DETAILED PnL BREAKDOWN:`);
    console.log(`   Position Change PnL: $${pnlBreakdown.positionChangePnl.toFixed(6)}`);
    console.log(`   AERO Rewards: $${pnlBreakdown.aeroRewards.toFixed(6)}`);
    console.log(`   TX Fees: $${pnlBreakdown.txFeeCosts.toFixed(6)}`);
    console.log(`   Hedge Costs: $${pnlBreakdown.hedgeCosts.toFixed(6)}`);
    console.log(`   Rebalance Costs: $${pnlBreakdown.rebalanceCosts.toFixed(6)}`);
    console.log(`   Net PnL: $${pnlBreakdown.netPnl.toFixed(6)}`);
    
    // Test weighted average price calculation
    console.log(`\n🔍 TESTING WEIGHTED AVERAGE PRICE CALCULATIONS:`);
    const avgPrice0 = pnlCalculator.calculateWeightedAveragePrice(mockState, pool, token0, hedgeEvent.block_number);
    const avgPrice1 = pnlCalculator.calculateWeightedAveragePrice(mockState, pool, token1, hedgeEvent.block_number);
    
    console.log(`   Token0 Weighted Average Price: $${avgPrice0.toFixed(6)}`);
    console.log(`   Token1 Weighted Average Price: $${avgPrice1.toFixed(6)}`);
    
    // Verify position change PnL calculation manually
    const expectedPositionChangePnl = positionChange.delta0 * avgPrice0 + positionChange.delta1 * avgPrice1;
    console.log(`   Expected Position Change PnL: $${expectedPositionChangePnl.toFixed(6)}`);
    
    // ASSERTIONS - Test each PnL component individually
    
    // 1. Position Change PnL should match manual calculation
    expect(Math.abs(pnlBreakdown.positionChangePnl - expectedPositionChangePnl)).to.be.lessThan(0.000001, 
      'Position Change PnL should match weighted average price calculation');
    
    // 2. AERO Rewards should be non-negative and reasonable
    expect(pnlBreakdown.aeroRewards).to.be.at.least(0, 'AERO rewards should be non-negative');
    
    // 3. TX Fees should be non-negative (costs)
    expect(pnlBreakdown.txFeeCosts).to.be.at.least(0, 'TX fees should be non-negative');
    
    // 4. Hedge Costs should be non-negative
    expect(pnlBreakdown.hedgeCosts).to.be.at.least(0, 'Hedge costs should be non-negative');
    expect(pnlBreakdown.hedgeCosts).to.equal(hedgeCost, 'Hedge costs should match estimated cost');
    
    // 5. Rebalance Costs should be non-negative
    expect(pnlBreakdown.rebalanceCosts).to.be.at.least(0, 'Rebalance costs should be non-negative');
    
    // 6. Net PnL should equal sum of components
    const expectedNetPnl = pnlBreakdown.positionChangePnl + pnlBreakdown.aeroRewards - 
                          pnlBreakdown.txFeeCosts - pnlBreakdown.hedgeCosts - pnlBreakdown.rebalanceCosts;
    expect(Math.abs(pnlBreakdown.netPnl - expectedNetPnl)).to.be.lessThan(0.000001, 
      'Net PnL should equal sum of all components');
    
    // 7. Weighted average prices should be reasonable
    expect(avgPrice0).to.be.greaterThan(0, 'Token0 weighted average price should be positive');
    expect(avgPrice1).to.be.greaterThan(0, 'Token1 weighted average price should be positive');
    
    // 8. Prices should be close to current market prices (within reasonable range)
    if (hedgeEvent.price_token0 > 0) {
      const price0Diff = Math.abs(avgPrice0 - hedgeEvent.price_token0) / hedgeEvent.price_token0;
      expect(price0Diff).to.be.lessThan(0.1, 'Weighted average price should be within 10% of current price');
    }
    
    // Save comprehensive test artifact for human review
    const pnlTestArtifact = {
      test_name: 'hedge_pnl_calculator_detailed_test',
      test_metadata: {
        bot_address: TEST_CONFIG.BOT_ADDRESS,
        test_timestamp: new Date().toISOString(),
        random_sequence_range: {
          start_index: startIndex,
          end_index: startIndex + actualSequenceLength - 1,
          total_events_available: TEST_CONFIG.EVENTS.length
        },
        sequence_length: eventSequence.length,
        hedge_triggered_at_block: hedgeEvent.block_number,
        hedge_trigger_event_index: eventSequence.findIndex(e => e.block_number === hedgeEvent.block_number)
      },
      initial_state: {
        block: initialEvent.block_number,
        wallet_token0: initialEvent.wallet_amount_token0,
        wallet_token1: initialEvent.wallet_amount_token1,
        lp_token0: initialEvent.lp_position_amount_token0,
        lp_token1: initialEvent.lp_position_amount_token1,
        total_inventory_token0: initialInv0,
        total_inventory_token1: initialInv1
      },
      hedge_state: {
        block: hedgeEvent.block_number,
        wallet_token0: mockState.wallet[token0],
        wallet_token1: mockState.wallet[token1],
        lp_token0: mockState.lpPosition[pool][token0],
        lp_token1: mockState.lpPosition[pool][token1],
        total_inventory_token0: currentInv0,
        total_inventory_token1: currentInv1,
        position_change: positionChange,
        current_prices: {
          token0: hedgeEvent.price_token0,
          token1: hedgeEvent.price_token1
        },
        weighted_average_prices: {
          token0: avgPrice0,
          token1: avgPrice1
        }
      },
      pnl_breakdown: pnlBreakdown,
      pnl_calculations: {
        position_change_manual: expectedPositionChangePnl,
        position_change_formula: `${positionChange.delta0.toFixed(6)} × $${avgPrice0.toFixed(6)} + ${positionChange.delta1.toFixed(6)} × $${avgPrice1.toFixed(6)}`,
        net_pnl_manual: expectedNetPnl,
        net_pnl_formula: `${pnlBreakdown.positionChangePnl.toFixed(6)} + ${pnlBreakdown.aeroRewards.toFixed(6)} - ${pnlBreakdown.txFeeCosts.toFixed(6)} - ${pnlBreakdown.hedgeCosts.toFixed(6)} - ${pnlBreakdown.rebalanceCosts.toFixed(6)}`
      },
      validation_results: {
        position_change_pnl_correct: Math.abs(pnlBreakdown.positionChangePnl - expectedPositionChangePnl) < 0.000001,
        net_pnl_correct: Math.abs(pnlBreakdown.netPnl - expectedNetPnl) < 0.000001,
        all_costs_non_negative: pnlBreakdown.txFeeCosts >= 0 && pnlBreakdown.hedgeCosts >= 0 && pnlBreakdown.rebalanceCosts >= 0,
        weighted_prices_reasonable: avgPrice0 > 0 && avgPrice1 > 0,
        hedge_cost_matches_estimate: Math.abs(pnlBreakdown.hedgeCosts - hedgeCost) < 0.000001
      },
      timestamp: new Date().toISOString()
    };
    
    fs.writeFileSync(
      path.join(testOutputDir, 'hedge_pnl_detailed_test_artifact.json'),
      JSON.stringify(pnlTestArtifact, null, 2)
    );
    
    console.log(`\n✅ Hedge PnL Calculator test completed successfully!`);
    console.log(`📁 Test artifacts saved to: ${testOutputDir}/`);
    console.log(`\n👥 HUMAN REVIEW REQUIRED: Please verify PnL calculation correctness`);
  });

  after(function () {
    console.log(`\n🎯 Hedge PnL Calculator Tests Summary:`);
    console.log(`📁 Test artifacts directory: ${testOutputDir}`);
    console.log(`🤖 Bot address: ${TEST_CONFIG.BOT_ADDRESS}`);
    console.log(`📊 Total events available: ${TEST_CONFIG.EVENTS.length}`);
    console.log(`⚙️ Deviation threshold: ${TEST_CONFIG.DEVIATION_THRESHOLD * 100}%`);
    console.log(`⏱️ Heartbeat interval: ${TEST_CONFIG.HEARTBEAT_INTERVAL} blocks`);
    console.log(`\n👥 HUMAN REVIEW REQUIRED: Please check artifacts for PnL calculation sign-off`);
  });
});
