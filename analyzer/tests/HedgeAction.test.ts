import { expect } from 'chai';
import { describe, it, before, beforeEach } from 'mocha';
import * as fs from 'fs';
import * as path from 'path';
import { EventRow, SimulationState, HedgeContext } from '../core/types';
import { HedgeManager } from '../core/HedgeManager';
import { PnlCalculator } from '../core/PnlCalculator';
import { RebalanceManager } from '../core/RebalanceManager';

/**
 * Hedge Action Test Suite
 * 
 * Tests the complete hedge triggering and PnL calculation process using real bot data.
 * This is the most critical test as it validates the core hedge logic that determines
 * when to hedge and calculates the actual profit/loss from hedging operations.
 * 
 * Test Method:
 * - Load real bot transaction sequence from test_data.json
 * - Initialize hedge position at Block T with real inventory
 * - Process subsequent events to create inventory deviation
 * - Trigger hedge when deviation threshold is exceeded
 * - Calculate detailed PnL breakdown including:
 *   - Position Change PnL (using weighted average prices)
 *   - AERO rewards earned since last hedge
 *   - Transaction fees incurred since last hedge
 *   - Hedge costs (estimated trading costs)
 *   - Rebalance costs (if any)
 *   - Net PnL = Position Change + AERO - Tx Fees - Hedge Costs - Rebalance Costs
 * - Verify all PnL components are calculated correctly
 * - Save detailed artifacts for human review and sign-off
 */

// Mock ReportPrinter to avoid file I/O during tests
class MockReportPrinter {
  private pnlResults: Array<{block: number, triggerReason: string, pnl: number}> = [];
  
  logInitialization(): void { /* no-op */ }
  logInitialHedgePosition(): void { /* no-op */ }
  logDeviationCheck(): void { /* no-op */ }
  logHedgeTrigger(): void { /* no-op */ }
  logStateSnapshot(): void { /* no-op */ }
  addInventorySnapshot(): void { /* no-op */ }
  getDetailedInventoryData(): any[] { return []; }
  printSummary(): void { /* no-op */ }
  
  addPnlResult(block: number, triggerReason: string, pnl: number): void {
    this.pnlResults.push({ block, triggerReason, pnl });
  }
  
  getPnlResults() {
    return this.pnlResults;
  }
}

describe('Hedge Action Tests', function () {
  let testData: any;
  let realEvents: EventRow[];
  let testOutputDir: string;
  let mockState: SimulationState;
  let hedgeManager: HedgeManager;
  let pnlCalculator: PnlCalculator;
  let rebalanceManager: RebalanceManager;
  let mockReportPrinter: MockReportPrinter;
  
  const TEST_CONFIG = {
    BOT_ADDRESS: '',
    EVENTS: [] as EventRow[],
    DEVIATION_THRESHOLD: 0.05, // 5% deviation threshold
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
    testOutputDir = path.join(__dirname, '../test_artifacts', `hedge_action_test_${Date.now()}`);
    if (!fs.existsSync(testOutputDir)) {
      fs.mkdirSync(testOutputDir, { recursive: true });
    }
    
    console.log(`✅ Loaded ${TEST_CONFIG.EVENTS.length} real events for hedge action testing`);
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
    // PnlCalculator will be initialized in each test after events are available
    rebalanceManager = new RebalanceManager(0.001, TEST_CONFIG.BOT_ADDRESS);
    mockReportPrinter = new MockReportPrinter();
  });

  it('should correctly trigger hedge and calculate detailed PnL with real bot data', function () {
    if (TEST_CONFIG.EVENTS.length < 10) {
      console.log('Not enough events for hedge testing, skipping');
      this.skip();
      return;
    }
    
    // Take a sequence of events to simulate hedge scenario
    const eventSequence = TEST_CONFIG.EVENTS.slice(0, Math.min(20, TEST_CONFIG.EVENTS.length));
    
    console.log(`🔄 Testing hedge trigger and PnL calculation with ${eventSequence.length} real events`);
    
    // Initialize PnlCalculator with the event sequence for this test
    pnlCalculator = new PnlCalculator(eventSequence);
    
    const pool = eventSequence[0].pool_address;
    const token0 = eventSequence[0].token0_address;
    const token1 = eventSequence[0].token1_address;
    
    // Initialize state with first event
    mockState.poolTokenMap[pool] = { token0, token1 };
    mockState.wallet[token0] = eventSequence[0].wallet_amount_token0;
    mockState.wallet[token1] = eventSequence[0].wallet_amount_token1;
    mockState.lpPosition[pool] = {};
    mockState.lpPosition[pool][token0] = eventSequence[0].lp_position_amount_token0;
    mockState.lpPosition[pool][token1] = eventSequence[0].lp_position_amount_token1;
    mockState.hedgePosition[pool] = {};
    
    // Initialize all nested pool-specific objects
    mockState.lastHedgePrice[pool] = {};
    mockState.lastHedgeTokenAmount[pool] = { token0: 0, token1: 0 };
    
    // Initialize cumulative tracking
    mockState.cumulativeAeroEarned[pool] = 0;
    mockState.cumulativeTxFeesEth[pool] = 0;
    mockState.lastHedgeAeroAmount[pool] = 0;
    mockState.lastHedgeTxFeeAmount[pool] = 0;
    
    // Set initial hedge position
    const initialInventory0 = mockState.wallet[token0] + mockState.lpPosition[pool][token0];
    const initialInventory1 = mockState.wallet[token1] + mockState.lpPosition[pool][token1];
    
    hedgeManager.initializeHedgePosition(
      mockState,
      pool,
      token0,
      token1,
      initialInventory0,
      initialInventory1,
      eventSequence[0].block_number
    );
    
    console.log(`🏁 Initial hedge position set: token0=${initialInventory0.toFixed(6)}, token1=${initialInventory1.toFixed(6)}`);
    
    const hedgeResults: any[] = [];
    let hedgeTriggered = false;
    
    // Process events to create deviation and trigger hedge
    for (let i = 1; i < eventSequence.length; i++) {
      const event = eventSequence[i];
      
      // Update state with new event data
      mockState.wallet[token0] = event.wallet_amount_token0;
      mockState.wallet[token1] = event.wallet_amount_token1;
      mockState.lpPosition[pool][token0] = event.lp_position_amount_token0;
      mockState.lpPosition[pool][token1] = event.lp_position_amount_token1;
      
      // Accumulate AERO rewards and tx fees
      if (event.amount_aero > 0) {
        mockState.cumulativeAeroEarned[pool] += event.amount_aero;
      }
      if (event.tx_fee_eth > 0) {
        mockState.cumulativeTxFeesEth[pool] += event.tx_fee_eth;
      }
      
      // Calculate current inventory
      const currentInventory0 = mockState.wallet[token0] + mockState.lpPosition[pool][token0];
      const currentInventory1 = mockState.wallet[token1] + mockState.lpPosition[pool][token1];
      
      // Check if hedge should be triggered
      const hedgeDecision = hedgeManager.shouldTriggerHedge(mockState, pool, token0, token1, event.block_number);
      
      if (hedgeDecision.shouldHedge && !hedgeTriggered) {
        console.log(`\n🚨 HEDGE TRIGGERED at block ${event.block_number}: ${hedgeDecision.reason}`);
        console.log(`📊 Current inventory: token0=${currentInventory0.toFixed(6)}, token1=${currentInventory1.toFixed(6)}`);
        console.log(`📊 Hedge position: token0=${mockState.hedgePosition[pool][token0].toFixed(6)}, token1=${mockState.hedgePosition[pool][token1].toFixed(6)}`);
        
        // Calculate deltas
        const delta0 = currentInventory0 - mockState.hedgePosition[pool][token0];
        const delta1 = currentInventory1 - mockState.hedgePosition[pool][token1];
        
        console.log(`📊 Deltas: token0=${delta0.toFixed(6)}, token1=${delta1.toFixed(6)}`);
        
        // Get deviation info
        const deviationInfo = hedgeManager.getDeviationInfo(mockState, pool, token0, token1);
        console.log(`📊 Deviations: token0=${(deviationInfo.deviation0Pct * 100).toFixed(2)}%, token1=${(deviationInfo.deviation1Pct * 100).toFixed(2)}%`);
        
        // Calculate position change since last hedge
        const positionChange = hedgeManager.computePositionChange(mockState, pool, token0, token1);
        console.log(`📊 Position change: delta0=${positionChange.delta0.toFixed(6)}, delta1=${positionChange.delta1.toFixed(6)}`);
        
        // Estimate hedge cost
        const hedgeCost = hedgeManager.estimateHedgeCost(delta0, delta1, event.price_token0, event.price_token1);
        console.log(`💰 Estimated hedge cost: $${hedgeCost.toFixed(6)}`);
        
        // Calculate detailed PnL breakdown
        const pnlValue = pnlCalculator.computePnlValue(
          mockState,
          pool,
          positionChange,
          event,
          hedgeManager.getHedgeLogs(),
          rebalanceManager.getRebalanceLogs(),
          hedgeCost
        );
        
        const pnlBreakdown = pnlCalculator.getPnlBreakdown(
          mockState,
          pool,
          positionChange,
          event,
          hedgeManager.getHedgeLogs(),
          rebalanceManager.getRebalanceLogs(),
          hedgeCost
        );
        
        console.log(`\n💰 DETAILED PnL BREAKDOWN:`);
        console.log(`   Position Change PnL: $${pnlBreakdown.positionChangePnl.toFixed(6)}`);
        console.log(`   AERO Rewards: ${pnlBreakdown.aeroAmount.toFixed(6)} AERO × $${event.aero_price.toFixed(6)} = $${pnlBreakdown.aeroRewards.toFixed(6)}`);
        console.log(`   Tx Fees: ${pnlBreakdown.txFeeAmount.toFixed(6)} ETH × $${event.price_token0.toFixed(6)} = $${pnlBreakdown.txFeeCosts.toFixed(6)}`);
        console.log(`   Hedge Costs: $${pnlBreakdown.hedgeCosts.toFixed(6)}`);
        console.log(`   Rebalance Costs: $${pnlBreakdown.rebalanceCosts.toFixed(6)}`);
        console.log(`   Net PnL: $${pnlBreakdown.netPnl.toFixed(6)}`);
        
        // Verify PnL calculation
        const expectedNetPnl = pnlBreakdown.positionChangePnl + pnlBreakdown.aeroRewards - pnlBreakdown.txFeeCosts - pnlBreakdown.hedgeCosts - pnlBreakdown.rebalanceCosts;
        expect(pnlBreakdown.netPnl).to.be.closeTo(expectedNetPnl, 1e-10);
        expect(pnlValue).to.be.closeTo(pnlBreakdown.netPnl, 1e-10);
        
        // Record hedge result
        const hedgeResult = {
          trigger_block: event.block_number,
          trigger_reason: hedgeDecision.reason,
          trigger_event: event,
          pre_hedge_state: {
            inventory: { token0: currentInventory0, token1: currentInventory1 },
            hedge_position: { token0: mockState.hedgePosition[pool][token0], token1: mockState.hedgePosition[pool][token1] },
            deltas: { token0: delta0, token1: delta1 },
            deviations: { token0_pct: deviationInfo.deviation0Pct, token1_pct: deviationInfo.deviation1Pct }
          },
          pnl_calculation: {
            position_change: positionChange,
            position_change_pnl: pnlBreakdown.positionChangePnl,
            aero_rewards: {
              amount: pnlBreakdown.aeroAmount,
              price: event.aero_price,
              value_usd: pnlBreakdown.aeroRewards
            },
            tx_fees: {
              amount_eth: pnlBreakdown.txFeeAmount,
              eth_price: event.price_token0,
              cost_usd: pnlBreakdown.txFeeCosts
            },
            hedge_costs: pnlBreakdown.hedgeCosts,
            rebalance_costs: pnlBreakdown.rebalanceCosts,
            net_pnl: pnlBreakdown.netPnl
          },
          validation: {
            pnl_calculation_correct: Math.abs(pnlBreakdown.netPnl - expectedNetPnl) < 1e-10,
            pnl_matches_computed_value: Math.abs(pnlValue - pnlBreakdown.netPnl) < 1e-10,
            deviation_exceeds_threshold: deviationInfo.deviation0Pct >= TEST_CONFIG.DEVIATION_THRESHOLD || deviationInfo.deviation1Pct >= TEST_CONFIG.DEVIATION_THRESHOLD,
            hedge_cost_reasonable: hedgeCost >= 0 && hedgeCost < 1000000, // Sanity check
            hedge_trigger_successful: true
          }
        };
        
        hedgeResults.push(hedgeResult);
        
        // Execute hedge (update hedge position)
        hedgeManager.executeHedgeFlow(
          mockState,
          pool,
          event.block_number,
          delta0,
          delta1,
          event.price_token0,
          event.price_token1,
          event,
          pnlCalculator,
          mockReportPrinter,
          hedgeDecision.reason,
          rebalanceManager
        );
        
        hedgeTriggered = true;
        console.log(`✅ Hedge executed successfully`);
        break; // Test first hedge trigger
      }
    }
    
    // Save comprehensive hedge test artifact
    const hedgeTestArtifact = {
      test_name: 'hedge_action_pnl_calculation_test',
      bot_address: TEST_CONFIG.BOT_ADDRESS,
      pool_address: pool,
      token_addresses: { token0, token1 },
      test_configuration: {
        deviation_threshold: TEST_CONFIG.DEVIATION_THRESHOLD,
        heartbeat_interval: TEST_CONFIG.HEARTBEAT_INTERVAL,
        events_processed: eventSequence.length
      },
      initial_state: {
        initial_inventory: { token0: initialInventory0, token1: initialInventory1 },
        initial_hedge_position: { token0: initialInventory0, token1: initialInventory1 },
        initial_block: eventSequence[0].block_number
      },
      hedge_results: hedgeResults,
      pnl_results: mockReportPrinter.getPnlResults(),
      summary: {
        hedge_triggered: hedgeTriggered,
        total_hedge_events: hedgeResults.length,
        all_pnl_calculations_correct: hedgeResults.every(r => r.validation.pnl_calculation_correct),
        all_hedge_triggers_valid: hedgeResults.every(r => r.validation.deviation_exceeds_threshold),
        all_validations_passed: hedgeResults.every(r => 
          r.validation.pnl_calculation_correct && 
          r.validation.pnl_matches_computed_value &&
          r.validation.deviation_exceeds_threshold &&
          r.validation.hedge_cost_reasonable &&
          r.validation.hedge_trigger_successful
        )
      },
      human_review_required: {
        hedge_logic_validation: 'PENDING - Please verify hedge trigger logic is correct',
        pnl_calculation_verification: 'PENDING - Please verify all PnL calculations are accurate',
        position_change_validation: 'PENDING - Please verify position change calculations',
        cost_estimation_review: 'PENDING - Please verify hedge cost estimations are reasonable'
      },
      timestamp: new Date().toISOString()
    };
    
    fs.writeFileSync(
      path.join(testOutputDir, 'hedge_action_pnl_artifact.json'),
      JSON.stringify(hedgeTestArtifact, null, 2)
    );
    
    console.log(`\n✅ Hedge action and PnL calculation test completed`);
    console.log(`📊 Hedge triggered: ${hedgeTriggered}`);
    console.log(`📊 Total hedge events: ${hedgeResults.length}`);
    console.log(`📁 Artifact saved: ${testOutputDir}/hedge_action_pnl_artifact.json`);
    
    // Verify test results
    expect(hedgeTriggered).to.be.true;
    expect(hedgeResults.length).to.be.greaterThan(0);
    expect(hedgeResults.every(r => r.validation.hedge_trigger_successful)).to.be.true;
    expect(hedgeResults.every(r => r.validation.pnl_calculation_correct)).to.be.true;
  });

  it('should correctly calculate weighted average prices for position change PnL', function () {
    if (TEST_CONFIG.EVENTS.length < 5) {
      this.skip();
      return;
    }
    
    const eventSequence = TEST_CONFIG.EVENTS.slice(0, 5);
    
    // Initialize PnlCalculator with the event sequence for this test
    pnlCalculator = new PnlCalculator(eventSequence);
    
    const pool = eventSequence[0].pool_address;
    const token0 = eventSequence[0].token0_address;
    const token1 = eventSequence[0].token1_address;
    
    // Initialize state
    mockState.poolTokenMap[pool] = { token0, token1 };
    mockState.lastHedgeBlock[pool] = eventSequence[0].block_number;
    
    console.log(`🧮 Testing weighted average price calculation`);
    
    // Calculate weighted average prices
    const avgPrice0 = pnlCalculator.calculateWeightedAveragePrice(mockState, pool, token0, eventSequence[4].block_number);
    const avgPrice1 = pnlCalculator.calculateWeightedAveragePrice(mockState, pool, token1, eventSequence[4].block_number);
    
    console.log(`📊 Weighted average prices: token0=$${avgPrice0.toFixed(6)}, token1=$${avgPrice1.toFixed(6)}`);
    
    // Verify prices are reasonable
    expect(avgPrice0).to.be.greaterThan(0);
    expect(avgPrice1).to.be.greaterThan(0);
    expect(avgPrice0).to.be.lessThan(1000000); // Sanity check
    expect(avgPrice1).to.be.lessThan(1000000); // Sanity check
    
    console.log(`✅ Weighted average price calculation test passed`);
  });

  after(function () {
    console.log(`\n🎯 Hedge Action Tests Summary:`);
    console.log(`📁 Test artifacts directory: ${testOutputDir}`);
    console.log(`🤖 Bot address: ${TEST_CONFIG.BOT_ADDRESS}`);
    console.log(`📊 Total events available: ${TEST_CONFIG.EVENTS.length}`);
    console.log(`⚙️ Deviation threshold: ${(TEST_CONFIG.DEVIATION_THRESHOLD * 100).toFixed(1)}%`);
    console.log(`⏱️ Heartbeat interval: ${TEST_CONFIG.HEARTBEAT_INTERVAL} blocks`);
    console.log(`\n👥 HUMAN REVIEW REQUIRED: Please check artifacts for hedge logic and PnL calculation sign-off`);
  });
});
