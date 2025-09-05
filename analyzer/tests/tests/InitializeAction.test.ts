import { expect } from 'chai';
import { describe, it, before } from 'mocha';
import * as fs from 'fs';
import * as path from 'path';
import { EventRow, SimulationState } from '../core/types';
import { HedgeManager } from '../core/HedgeManager';

/**
 * Initialize Action Test Suite
 * 
 * Tests the initialization of hedge positions and simulation state at Block T using real bot data.
 * This is the critical first step that establishes the baseline hedge position from which
 * all subsequent deviation calculations and hedge triggers are determined.
 * 
 * Test Method:
 * - Load real bot inventory at Block T from transaction data
 * - Initialize hedge position using HedgeManager.initializeHedgePosition()
 * - Verify hedge parameters are correctly set:
 *   - hedgePosition[pool][token0/token1] = current inventory
 *   - initialHedgePosition[token0/token1] = current inventory  
 *   - lastHedgeBlock[pool] = current block
 *   - initialHedgeBlock[pool] = current block
 *   - lastHedgeTokenAmount[pool] = current inventory
 * - Save artifacts for human review and sign-off
 */
describe('Initialize Action Tests', function () {
  let testData: any;
  let realEvents: EventRow[];
  let testOutputDir: string;
  
  const TEST_CONFIG = {
    BOT_ADDRESS: '',
    EVENTS: [] as EventRow[]
  };

  before(async function () {
    this.timeout(30000);
    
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
    
    // Convert to EventRow format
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
      event_type: item.event_type,
      // ... other fields
    } as EventRow));
    
    TEST_CONFIG.EVENTS = realEvents.filter(e => e.to_address === TEST_CONFIG.BOT_ADDRESS);
    
    // Create test output directory
    testOutputDir = path.join(__dirname, '../test_artifacts', `initialize_test_${Date.now()}`);
    if (!fs.existsSync(testOutputDir)) {
      fs.mkdirSync(testOutputDir, { recursive: true });
    }
    
    console.log(`✅ Loaded ${TEST_CONFIG.EVENTS.length} real events for initialization tests`);
  });

  it('should correctly initialize hedge positions with real bot inventory data', function () {
    if (TEST_CONFIG.EVENTS.length === 0) {
      console.log('No events available for hedge initialization test, skipping');
      this.skip();
      return;
    }
    
    // Group events by type to test different initialization scenarios
    const eventsByType = TEST_CONFIG.EVENTS.reduce((acc, event) => {
      if (!acc[event.event_type]) {
        acc[event.event_type] = [];
      }
      acc[event.event_type].push(event);
      return acc;
    }, {} as Record<string, EventRow[]>);
    
    const availableEventTypes = Object.keys(eventsByType);
    console.log(`🎯 Available event types for hedge initialization testing: ${availableEventTypes.join(', ')}`);
    
    const hedgeInitResults: any[] = [];
    
    // Test hedge initialization with each available event type
    for (const eventType of availableEventTypes) {
      const eventsOfType = eventsByType[eventType];
      if (eventsOfType.length === 0) continue;
      
      const testEvent = eventsOfType[0]; // Use first event of this type
      const pool = testEvent.pool_address;
      const token0 = testEvent.token0_address;
      const token1 = testEvent.token1_address;
      const block = testEvent.block_number;
      
      console.log(`\n🚀 Testing hedge initialization with ${eventType.toUpperCase()} event at block ${block}`);
      console.log(`📝 Event: ${testEvent.event_type} - ${testEvent.tx_hash}`);
      
      // Create fresh state for each test
      const mockState: SimulationState = {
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
      
      // Initialize basic state with test event data
      mockState.poolTokenMap[pool] = { token0, token1 };
      mockState.wallet[token0] = testEvent.wallet_amount_token0;
      mockState.wallet[token1] = testEvent.wallet_amount_token1;
      mockState.lpPosition[pool] = {};
      mockState.lpPosition[pool][token0] = testEvent.lp_position_amount_token0;
      mockState.lpPosition[pool][token1] = testEvent.lp_position_amount_token1;
      
      // Initialize hedge position structures
      mockState.hedgePosition[pool] = {};
      
      // Calculate current inventory (wallet + LP position)
      const currentInventory0 = mockState.wallet[token0] + mockState.lpPosition[pool][token0];
      const currentInventory1 = mockState.wallet[token1] + mockState.lpPosition[pool][token1];
      
      console.log(`📊 Current inventory: token0=${currentInventory0.toFixed(6)}, token1=${currentInventory1.toFixed(6)}`);
      
      // Create HedgeManager and initialize hedge position
      const hedgeManager = new HedgeManager(0.05); // 5% deviation threshold
      hedgeManager.initializeHedgePosition(
        mockState,
        pool,
        token0,
        token1,
        currentInventory0,
        currentInventory1,
        block
      );
      
      // ===== CRITICAL HEDGE INITIALIZATION VALIDATIONS =====
      
      // 1. Verify hedgePosition is set to current inventory
      expect(mockState.hedgePosition[pool][token0]).to.equal(currentInventory0);
      expect(mockState.hedgePosition[pool][token1]).to.equal(currentInventory1);
      console.log(`✅ hedgePosition correctly set: [${mockState.hedgePosition[pool][token0].toFixed(6)}, ${mockState.hedgePosition[pool][token1].toFixed(6)}]`);
      
      // 2. Verify initialHedgePosition is set to current inventory
      expect(mockState.initialHedgePosition[token0]).to.equal(currentInventory0);
      expect(mockState.initialHedgePosition[token1]).to.equal(currentInventory1);
      console.log(`✅ initialHedgePosition correctly set: [${mockState.initialHedgePosition[token0].toFixed(6)}, ${mockState.initialHedgePosition[token1].toFixed(6)}]`);
      
      // 3. Verify lastHedgeTokenAmount is set to current inventory
      expect(mockState.lastHedgeTokenAmount[pool].token0).to.equal(currentInventory0);
      expect(mockState.lastHedgeTokenAmount[pool].token1).to.equal(currentInventory1);
      console.log(`✅ lastHedgeTokenAmount correctly set: [${mockState.lastHedgeTokenAmount[pool].token0.toFixed(6)}, ${mockState.lastHedgeTokenAmount[pool].token1.toFixed(6)}]`);
      
      // 4. Verify lastHedgeBlock is set to current block
      expect(mockState.lastHedgeBlock[pool]).to.equal(block);
      console.log(`✅ lastHedgeBlock correctly set: ${mockState.lastHedgeBlock[pool]}`);
      
      // 5. Verify initialHedgeBlock is set to current block
      expect(mockState.initialHedgeBlock[pool]).to.equal(block);
      console.log(`✅ initialHedgeBlock correctly set: ${mockState.initialHedgeBlock[pool]}`);
      
      // 6. Test deviation calculation after initialization (should be 0%)
      const deviationInfo = hedgeManager.getDeviationInfo(mockState, pool, token0, token1);
      expect(deviationInfo.deviation0Pct).to.be.closeTo(0, 1e-10);
      expect(deviationInfo.deviation1Pct).to.be.closeTo(0, 1e-10);
      expect(deviationInfo.willTrigger).to.be.false;
      console.log(`✅ Initial deviation is 0%: token0=${(deviationInfo.deviation0Pct * 100).toFixed(6)}%, token1=${(deviationInfo.deviation1Pct * 100).toFixed(6)}%`);
      
      // Record hedge initialization result
      const hedgeInitResult = {
        event_type: eventType,
        block_number: block,
        tx_hash: testEvent.tx_hash,
        current_inventory: {
          token0: currentInventory0,
          token1: currentInventory1
        },
        hedge_initialization: {
          hedge_position: {
            token0: mockState.hedgePosition[pool][token0],
            token1: mockState.hedgePosition[pool][token1]
          },
          initial_hedge_position: {
            token0: mockState.initialHedgePosition[token0],
            token1: mockState.initialHedgePosition[token1]
          },
          last_hedge_token_amount: {
            token0: mockState.lastHedgeTokenAmount[pool].token0,
            token1: mockState.lastHedgeTokenAmount[pool].token1
          },
          last_hedge_block: mockState.lastHedgeBlock[pool],
          initial_hedge_block: mockState.initialHedgeBlock[pool]
        },
        validation: {
          hedge_position_matches_inventory: 
            mockState.hedgePosition[pool][token0] === currentInventory0 && 
            mockState.hedgePosition[pool][token1] === currentInventory1,
          initial_hedge_position_matches_inventory:
            mockState.initialHedgePosition[token0] === currentInventory0 && 
            mockState.initialHedgePosition[token1] === currentInventory1,
          last_hedge_token_amount_matches_inventory:
            mockState.lastHedgeTokenAmount[pool].token0 === currentInventory0 && 
            mockState.lastHedgeTokenAmount[pool].token1 === currentInventory1,
          hedge_blocks_set_correctly:
            mockState.lastHedgeBlock[pool] === block && 
            mockState.initialHedgeBlock[pool] === block,
          initial_deviation_is_zero:
            deviationInfo.deviation0Pct < 1e-10 && 
            deviationInfo.deviation1Pct < 1e-10,
          hedge_initialization_successful: true
        }
      };
      
      hedgeInitResults.push(hedgeInitResult);
      
      console.log(`✅ ${eventType.toUpperCase()} hedge initialization completed successfully`);
    }
    
    // Save comprehensive hedge initialization artifact
    const hedgeInitArtifact = {
      test_name: 'hedge_position_initialization_test',
      bot_address: TEST_CONFIG.BOT_ADDRESS,
      tested_event_types: availableEventTypes,
      hedge_initialization_results: hedgeInitResults,
      summary: {
        total_event_types_tested: availableEventTypes.length,
        successful_hedge_initializations: hedgeInitResults.filter(r => r.validation.hedge_initialization_successful).length,
        all_hedge_validations_passed: hedgeInitResults.every(r => 
          r.validation.hedge_position_matches_inventory && 
          r.validation.initial_hedge_position_matches_inventory &&
          r.validation.last_hedge_token_amount_matches_inventory &&
          r.validation.hedge_blocks_set_correctly &&
          r.validation.initial_deviation_is_zero
        )
      },
      human_review_required: {
        hedge_initialization_sign_off: 'PENDING - Please verify all hedge position initializations are correct',
        deviation_calculation_verification: 'PENDING - Please verify initial deviation calculations are 0%',
        hedge_parameters_validation: 'PENDING - Please verify all hedge parameters (hedgePosition, initialHedgePosition, lastHedgeBlock, etc.) are correctly set'
      },
      timestamp: new Date().toISOString()
    };
    
    fs.writeFileSync(
      path.join(testOutputDir, 'hedge_initialization_artifact.json'),
      JSON.stringify(hedgeInitArtifact, null, 2)
    );
    
    console.log(`\n✅ Hedge position initialization test completed`);
    console.log(`📊 Tested ${availableEventTypes.length} different event types`);
    console.log(`📁 Artifact saved: ${testOutputDir}/hedge_initialization_artifact.json`);
    
    // Verify at least one hedge initialization was successful
    expect(hedgeInitResults.length).to.be.greaterThan(0);
    expect(hedgeInitResults.every(r => r.validation.hedge_initialization_successful)).to.be.true;
    expect(hedgeInitResults.every(r => r.validation.all_hedge_validations_passed || (
      r.validation.hedge_position_matches_inventory && 
      r.validation.initial_hedge_position_matches_inventory &&
      r.validation.last_hedge_token_amount_matches_inventory &&
      r.validation.hedge_blocks_set_correctly &&
      r.validation.initial_deviation_is_zero
    ))).to.be.true;
  });

  it('should validate initial state components are non-negative', function () {
    if (TEST_CONFIG.EVENTS.length === 0) {
      this.skip();
      return;
    }
    
    const firstEvent = TEST_CONFIG.EVENTS[0];
    
    // Verify all initial amounts are non-negative (basic sanity check)
    expect(firstEvent.wallet_amount_token0).to.be.at.least(0);
    expect(firstEvent.wallet_amount_token1).to.be.at.least(0);
    expect(firstEvent.lp_position_amount_token0).to.be.at.least(0);
    expect(firstEvent.lp_position_amount_token1).to.be.at.least(0);
    
    console.log('✅ All initial state components are non-negative');
  });

  after(function () {
    console.log(`\n🎯 Initialize Action Tests Summary:`);
    console.log(`📁 Test artifacts directory: ${testOutputDir}`);
    console.log(`🤖 Bot address: ${TEST_CONFIG.BOT_ADDRESS}`);
    console.log(`📊 Total events available: ${TEST_CONFIG.EVENTS.length}`);
    console.log(`\n👥 HUMAN REVIEW REQUIRED: Please check artifacts for sign-off`);
  });
});
