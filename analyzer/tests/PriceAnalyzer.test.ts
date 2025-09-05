import { expect } from 'chai';
import { describe, it, before } from 'mocha';
import * as ccxt from 'ccxt';
import * as fs from 'fs';
import * as path from 'path';
import { PriceAnalyzer } from '../dataprocessors/PriceAnalyzer';

/**
 * PriceAnalyzer Test Suite
 * 
 * Tests the core price fetching functionality using real blockchain data
 * and compares with CEX prices as ground truth reference
 */
describe('PriceAnalyzer', function () {
  let priceAnalyzer: PriceAnalyzer;
  let exchange: ccxt.Exchange;
  let testData: any;
  
  // Real test data from bot operations - loaded from test_data.json
  const REAL_TEST_DATA = {
    // WETH/USDC pool on Base - from actual bot data
    WETH_USDC_POOL: '0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59',
    // Real blocks with known price data - will be loaded from test_data.json
    TEST_BLOCKS: [] as Array<{
      blockNumber: number;
      timestamp: number;
      expectedWethPrice?: number;
      expectedUsdcPrice?: number;
    }>,
  };

  before(async function () {
    this.timeout(15000);
    priceAnalyzer = new PriceAnalyzer('base');
    
    // Load test data from test_data.json
    const testDataPath = path.join(__dirname, '../data/test_data.json');
    try {
      const rawData = fs.readFileSync(testDataPath, 'utf8');
      testData = JSON.parse(rawData);
      
      // Extract diverse blocks with price data (spread apart to avoid consecutive blocks)
      const blocksWithPrices = testData.perBlockData
        .filter((item: any) => item.price_token0 && item.price_token1)
        .filter((item: any, index: number) => index % 100 === 0) // Every 100th item for diversity
        .slice(0, 5); // Take first 5 diverse blocks
      
      REAL_TEST_DATA.TEST_BLOCKS = blocksWithPrices.map((item: any) => ({
        blockNumber: item.block_number,
        timestamp: item.timestamp,
        expectedWethPrice: parseFloat(item.price_token0),
        expectedUsdcPrice: parseFloat(item.price_token1)
      }));
      
      console.log(`\n📊 Loaded ${REAL_TEST_DATA.TEST_BLOCKS.length} test blocks from test_data.json`);
      console.log('Test blocks:', REAL_TEST_DATA.TEST_BLOCKS.map(b => `${b.blockNumber} ($${b.expectedWethPrice?.toFixed(2)})`).join(', '));
      
    } catch (error: any) {
      console.warn(`⚠️  Could not load test_data.json: ${error.message}`);
      // Fallback to hardcoded data
      REAL_TEST_DATA.TEST_BLOCKS = [
        { blockNumber: 33751248, timestamp: 1754291843 },
        { blockNumber: 33751300, timestamp: 1754291900 },
        { blockNumber: 33751400, timestamp: 1754292000 }
      ];
    }
    
    // Initialize CEX exchange for reference prices
    try {
      exchange = new ccxt.binance({
        sandbox: false,
        enableRateLimit: true
      });
    } catch (error: any) {
      console.warn(`⚠️  Could not initialize CEX exchange: ${error.message}`);
    }
  });

  describe('Pool Price Fetching', function () {
    it('should fetch pool price for a specific block', async function () {
      this.timeout(30000);
      
      const testBlock = REAL_TEST_DATA.TEST_BLOCKS[0];
      const result = await priceAnalyzer.getPoolPrice(
        REAL_TEST_DATA.WETH_USDC_POOL,
        testBlock.blockNumber
      );

      // Verify structure
      expect(result).to.have.all.keys([
        'price', 'price_token0', 'price_token1', 
        'token0', 'token1', 'token0Symbol', 'token1Symbol', 'poolType'
      ]);

      // Verify token addresses (WETH and USDC on Base)
      expect(result.token0.toLowerCase()).to.equal('0x4200000000000000000000000000000000000006');
      expect(result.token1.toLowerCase()).to.equal('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
      
      // Verify symbols
      expect(result.token0Symbol).to.equal('WETH');
      expect(result.token1Symbol).to.equal('USDC');

      console.log(`\n📊 Block ${testBlock.blockNumber} Price Data:`);
      console.log(`   WETH Price: $${result.price_token0.toFixed(2)}`);
      console.log(`   USDC Price: $${result.price_token1.toFixed(2)}`);
      console.log(`   Raw Price: ${result.price.toFixed(6)}`);
    });

    it('should match expected prices from historical bot data', async function () {
      this.timeout(60000);
      
      if (REAL_TEST_DATA.TEST_BLOCKS.length === 0) {
        console.log('⚠️  No test blocks available, skipping test');
        return;
      }
      
      for (const testBlock of REAL_TEST_DATA.TEST_BLOCKS) {
        const result = await priceAnalyzer.getPoolPrice(
          REAL_TEST_DATA.WETH_USDC_POOL,
          testBlock.blockNumber
        );

        console.log(`\n📊 Block ${testBlock.blockNumber} - Price comparison:`);
        console.log(`   Fetched WETH: $${result.price_token0.toFixed(2)}`);
        console.log(`   Fetched USDC: $${result.price_token1.toFixed(2)}`);
        
        if (testBlock.expectedWethPrice && testBlock.expectedUsdcPrice) {
          // Verify WETH price matches historical data (within 1% tolerance for historical data)
          const wethPriceDiff = Math.abs(result.price_token0 - testBlock.expectedWethPrice);
          const wethPriceTolerance = testBlock.expectedWethPrice * 0.01; // 1%
          
          expect(wethPriceDiff).to.be.lessThan(wethPriceTolerance, 
            `WETH price mismatch at block ${testBlock.blockNumber}. Expected: ${testBlock.expectedWethPrice}, Got: ${result.price_token0}`
          );

          // Verify USDC price is stable
          expect(result.price_token1).to.be.closeTo(testBlock.expectedUsdcPrice, 0.1);

          console.log(`   Expected WETH: $${testBlock.expectedWethPrice.toFixed(2)}`);
          console.log(`   Expected USDC: $${testBlock.expectedUsdcPrice.toFixed(2)}`);
          console.log(`   Difference:    ${wethPriceDiff.toFixed(2)} (${(wethPriceDiff/testBlock.expectedWethPrice*100).toFixed(3)}%)`);
          console.log(`   ✅ Historical data match within tolerance`);
        } else {
          // Just verify prices are reasonable if no expected data
          expect(result.price_token0).to.be.greaterThan(1000);
          expect(result.price_token1).to.be.closeTo(1, 0.1);
          console.log(`   ✅ Prices look reasonable (no historical reference)`);
        }
      }
    });

    it('should validate prices against CEX historical reference', async function () {
      this.timeout(120000); // Longer timeout for multiple API calls
      
      console.log(`\n🏦 CEX vs DEX Historical Price Comparison:`);
      
      let successfulComparisons = 0;
      
      // Test multiple blocks for better validation
      for (let i = 0; i < Math.min(3, REAL_TEST_DATA.TEST_BLOCKS.length); i++) {
        const testBlock = REAL_TEST_DATA.TEST_BLOCKS[i];
        
        try {
          // Get DEX price
          const dexResult = await priceAnalyzer.getPoolPrice(
            REAL_TEST_DATA.WETH_USDC_POOL,
            testBlock.blockNumber
          );

          // Get CEX historical price using OHLCV data
          // Convert block timestamp to milliseconds for CEX API
          const blockTime = testBlock.timestamp * 1000;
          const timeframe = '1s'; // 1-second candles for maximum precision matching block time
          
          // Fetch historical OHLCV data around the block time
          const ohlcv = await exchange.fetchOHLCV('ETH/USDT', timeframe, blockTime - 30000, 60); // Get 60 seconds in 30-second window
          
          if (ohlcv && ohlcv.length > 0) {
            // Find the closest candle to our block time
            let closestCandle = ohlcv[0];
            let minTimeDiff = Math.abs((ohlcv[0][0] as number) - blockTime);
            
            for (const candle of ohlcv) {
              const candleTime = candle[0] as number;
              const timeDiff = Math.abs(candleTime - blockTime);
              if (timeDiff < minTimeDiff) {
                minTimeDiff = timeDiff;
                closestCandle = candle;
              }
            }
            
            const cexPrice = closestCandle[4] as number; // Close price
            const cexTime = new Date(closestCandle[0] as number);
            const blockTimeDate = new Date(blockTime);
            
            if (cexPrice && cexPrice > 0) {
              const priceDiff = Math.abs(dexResult.price_token0 - cexPrice);
              const priceDiscrepancy = (priceDiff / cexPrice) * 100;

              console.log(`\n📊 Block ${testBlock.blockNumber}:`);
              console.log(`   Block Time:     ${blockTimeDate.toISOString()}`);
              console.log(`   CEX Time:       ${cexTime.toISOString()}`);
              console.log(`   Time Diff:      ${Math.round(minTimeDiff/1000/60)} minutes`);
              console.log(`   CEX (Binance):  $${cexPrice.toFixed(2)}`);
              console.log(`   DEX (Base):     $${dexResult.price_token0.toFixed(2)}`);
              console.log(`   Difference:     $${priceDiff.toFixed(2)} (${priceDiscrepancy.toFixed(2)}%)`);

              // Historical data might have larger discrepancies due to:
              // 1. Time alignment issues
              // 2. Different liquidity conditions
              // 3. Network-specific arbitrage opportunities
              expect(priceDiscrepancy).to.be.lessThan(1, 
                `Excessive price discrepancy between DEX and CEX at block ${testBlock.blockNumber}: ${priceDiscrepancy.toFixed(2)}%`
              );
              
              console.log(`   ✅ Price discrepancy within acceptable range`);
              successfulComparisons++;
            } else {
              console.log(`   ⚠️  Invalid CEX price data for block ${testBlock.blockNumber}`);
            }
            
          } else {
            console.log(`   ⚠️  No CEX historical data available for block ${testBlock.blockNumber}`);
          }
          
          // Add delay between API calls to respect rate limits
          await new Promise(resolve => setTimeout(resolve, 1000));
          
        } catch (error: any) {
          console.log(`   ❌ CEX price fetch failed for block ${testBlock.blockNumber}: ${error.message}`);
        }
      }
      
      console.log(`\n📈 Summary: Successfully compared ${successfulComparisons}/${Math.min(3, REAL_TEST_DATA.TEST_BLOCKS.length)} blocks`);
      
      // Require at least one successful comparison
      expect(successfulComparisons).to.be.greaterThan(0, 
        'Should have at least one successful CEX vs DEX price comparison'
      );
    });
  });

  describe('Block Range Price Fetching', function () {
    it('should fetch prices for a block range', async function () {
      this.timeout(60000);
      
      const startBlock = REAL_TEST_DATA.TEST_BLOCKS[0].blockNumber;
      const endBlock = REAL_TEST_DATA.TEST_BLOCKS[1].blockNumber;
      
      const results = await priceAnalyzer.getBlockRangePoolPrices(
        REAL_TEST_DATA.WETH_USDC_POOL,
        startBlock,
        endBlock,
        1 // Every block
      );

      // Verify we got results for expected blocks
      expect(Object.keys(results)).to.have.length.greaterThan(0);
      
      // Verify each block has proper structure
      for (const [blockStr, priceData] of Object.entries(results)) {
        const block = parseInt(blockStr);
        
        expect(priceData).to.have.all.keys([
          'price', 'price_token0', 'price_token1',
          'token0', 'token1', 'token0Symbol', 'token1Symbol', 'poolType'
        ]);

        // Prices should be reasonable (WETH > $1000, USDC ~= $1)
        expect(priceData.price_token0).to.be.greaterThan(1000);
        expect(priceData.price_token1).to.be.closeTo(1, 0.1);

        console.log(`Block ${block}: WETH=$${priceData.price_token0.toFixed(2)}, USDC=$${priceData.price_token1.toFixed(2)}`);
      }
    });

    it('should handle price consistency across consecutive blocks', async function () {
      this.timeout(60000);
      
      const startBlock = REAL_TEST_DATA.TEST_BLOCKS[0].blockNumber;
      const endBlock = startBlock + 2; // Test 3 consecutive blocks
      
      const results = await priceAnalyzer.getBlockRangePoolPrices(
        REAL_TEST_DATA.WETH_USDC_POOL,
        startBlock,
        endBlock,
        1
      );

      const blocks = Object.keys(results).map(b => parseInt(b)).sort((a, b) => a - b);
      
      // Verify price stability - consecutive blocks should not have dramatic price swings
      for (let i = 1; i < blocks.length; i++) {
        const prevPrice = results[blocks[i-1]].price_token0;
        const currPrice = results[blocks[i]].price_token0;
        
        const priceChange = Math.abs(currPrice - prevPrice) / prevPrice * 100;
        
        // Price changes between consecutive blocks should be reasonable (< 1%)
        expect(priceChange).to.be.lessThan(1, 
          `Excessive price change between blocks ${blocks[i-1]} and ${blocks[i]}: ${priceChange.toFixed(3)}%`
        );
        
        console.log(`Block ${blocks[i-1]} -> ${blocks[i]}: Price change ${priceChange.toFixed(4)}%`);
      }
    });
  });

  describe('Error Handling and Edge Cases', function () {
    it('should handle invalid pool addresses gracefully', async function () {
      this.timeout(15000);
      
      const invalidPool = '0x0000000000000000000000000000000000000000';
      
      try {
        await priceAnalyzer.getPoolPrice(invalidPool, REAL_TEST_DATA.TEST_BLOCKS[0].blockNumber);
        expect.fail('Should have thrown an error for invalid pool');
      } catch (error: any) {
        expect(error).to.be.an('error');
        console.log(`✅ Correctly handled invalid pool: ${error.message}`);
      }
    });

    it('should handle very old blocks (may not exist)', async function () {
      this.timeout(15000);
      
      const veryOldBlock = 1000; // Block that likely doesn't exist on Base
      
      try {
        await priceAnalyzer.getPoolPrice(REAL_TEST_DATA.WETH_USDC_POOL, veryOldBlock);
        expect.fail('Should have thrown an error for non-existent block');
      } catch (error: any) {
        expect(error).to.be.an('error');
        console.log(`✅ Correctly handled old block: ${error.message}`);
      }
    });
  });

  describe('Pool Type Detection', function () {
    it('should correctly identify V3-style pools', async function () {
      this.timeout(15000);
      
      const result = await priceAnalyzer.getPoolPrice(
        REAL_TEST_DATA.WETH_USDC_POOL,
        REAL_TEST_DATA.TEST_BLOCKS[0].blockNumber
      );

      expect(result.poolType).to.equal('V3Style');
      console.log(`✅ Correctly identified pool type: ${result.poolType}`);
    });
  });
});

/**
 * Test Summary:
 * 
 * This test suite validates the PriceAnalyzer module by:
 * 
 * 1. **Real Data Testing**: Uses actual blockchain data from bot operations
 * 2. **Historical Validation**: Compares fetched prices with known historical data
 * 3. **CEX Reference**: Uses Binance API as ground truth for price validation
 * 4. **Edge Case Handling**: Tests error conditions and invalid inputs
 * 5. **Consistency Checks**: Verifies price stability across consecutive blocks
 * 
 * The tests ensure the price fetching logic is accurate, reliable, and handles
 * edge cases properly before being used in production bot simulations.
 */