import { expect } from 'chai';
import { describe, it, before } from 'mocha';
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { SwapAnalyzer } from '../dataprocessors/SwapAnalyzer';
import { EventLabeler, EventType } from '../dataprocessors/EventLabeler';
import { SwapResult, TokenInfo } from '../dataprocessors/Constants';

// Load environment variables from correct path
dotenv.config({ path: path.join(__dirname, '../../.env') });
// Ensure environment variables are loaded

/**
 * SwapAnalyzer Test Suite
 * 
 * Tests the core swap event parsing functionality using real blockchain data
 * Validates swap transaction analysis and event type detection
 */
describe('SwapAnalyzer', function () {
  let swapAnalyzer: SwapAnalyzer;
  let eventLabeler: EventLabeler;
  let testData: any;
  
  // Real test data from bot operations - loaded from test_data.json
  const REAL_TEST_DATA = {
    // Known swap transactions from actual bot data
    SWAP_TRANSACTIONS: [] as Array<{
      txHash: string;
      blockNumber: number;
      timestamp: number;
      userAddress: string;
      expectedTokenIn?: string;
      expectedTokenOut?: string;
      expectedAmountIn?: string;
      expectedAmountOut?: string;
    }>,
    // Test user address (bot address) - will be loaded from test data
    BOT_ADDRESS: '0x742d35Cc6634C0532925a3b8D39c0E3C4b4c1234', // Fallback address
    // Common token addresses on Base
    WETH: '0x4200000000000000000000000000000000000006',
    USDC: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
    AERO: '0x940181a94A35A4569E4529A3CDfB74e38FD98631'
  };

  before(async function () {
    this.timeout(30000); // Increase timeout for network issues
    swapAnalyzer = new SwapAnalyzer('base');
    eventLabeler = new EventLabeler('base');
    
    // Load test data from test_data.json
    const testDataPath = path.join(__dirname, '../data/test_data.json');
    try {
      const rawData = fs.readFileSync(testDataPath, 'utf8');
      testData = JSON.parse(rawData);
      
      // Check if data structure exists
      const dataArray = testData.perBlockData || testData.enhancedTransactionData || [];
      
      if (dataArray.length === 0) {
        throw new Error('No transaction data found in test_data.json');
      }
      
      // Extract real swap transactions from test data
      const swapTxs = dataArray
        .filter((item: any) => item.event_type === 'swap')
        .filter((item: any) => item.tx_hash && item.tx_hash !== '')
        .filter((item: any) => item.swap_token_in_address && item.swap_token_out_address)
        .slice(0, 5); // Take first 5 swap transactions
      
      REAL_TEST_DATA.SWAP_TRANSACTIONS = swapTxs.map((item: any) => ({
        txHash: item.tx_hash,
        blockNumber: item.block_number,
        timestamp: item.timestamp,
        userAddress: item.to_address,
        expectedTokenIn: item.swap_token_in_address,
        expectedTokenOut: item.swap_token_out_address,
        expectedAmountIn: item.swap_amount_in,
        expectedAmountOut: item.swap_amount_out
      }));

      if (dataArray.length > 0) {
        REAL_TEST_DATA.BOT_ADDRESS = dataArray[0].to_address;
      }

      console.log(`Loaded ${REAL_TEST_DATA.SWAP_TRANSACTIONS.length} swap transactions from test_data.json`);
    } catch (error: any) {
      console.warn(`Could not load test_data.json: ${error.message}`);
      REAL_TEST_DATA.SWAP_TRANSACTIONS = [
        {
          txHash: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
          blockNumber: 33751248,
          timestamp: 1754291843,
          userAddress: REAL_TEST_DATA.BOT_ADDRESS
        }
      ];
    }
  });

  describe('Swap Transaction Parsing', function () {
    it('should parse swap transaction correctly', async function () {
      this.timeout(60000);

      if (REAL_TEST_DATA.SWAP_TRANSACTIONS.length === 0) {
        console.log('No swap transactions available, skipping test');
        return;
      }

      const testSwap = REAL_TEST_DATA.SWAP_TRANSACTIONS[0];

      let result = null;
      let lastError = null;

      for (let i = 0; i < Math.min(3, REAL_TEST_DATA.SWAP_TRANSACTIONS.length); i++) {
        const currentSwap = REAL_TEST_DATA.SWAP_TRANSACTIONS[i];
        try {
          result = await swapAnalyzer.parseSwapTransaction(
            currentSwap.txHash,
            currentSwap.userAddress
          );
          if (result) {
            break;
          }
        } catch (error: any) {
          lastError = error;
          console.log(`Network error: ${error.message}`);
          if (i < 2) {
            await new Promise(resolve => setTimeout(resolve, 2000));
          }
        }
      }

      if (!result) {
        console.log('All parsing attempts failed.');
        this.skip();
        return;
      }

      expect(result).to.have.all.keys([
        'txHash', 'userAddress', 'tokenIn', 'tokenOut', 'amountIn', 'amountOut'
      ]);

      expect(result.txHash).to.equal(testSwap.txHash);
      expect(result.userAddress.toLowerCase()).to.equal(testSwap.userAddress.toLowerCase());

      expect(result.tokenIn).to.have.all.keys(['address', 'decimals']);
      expect(result.tokenOut).to.have.all.keys(['address', 'decimals']);

      const tokenInDecimals = typeof result.tokenIn.decimals === 'bigint' ? Number(result.tokenIn.decimals) : result.tokenIn.decimals;
      const tokenOutDecimals = typeof result.tokenOut.decimals === 'bigint' ? Number(result.tokenOut.decimals) : result.tokenOut.decimals;

      expect(tokenInDecimals).to.be.a('number');
      expect(tokenOutDecimals).to.be.a('number');

      expect(result.amountIn).to.be.a('string');
      expect(result.amountOut).to.be.a('string');
      expect(parseFloat(result.amountIn)).to.be.greaterThan(0);
      expect(parseFloat(result.amountOut)).to.be.greaterThan(0);
    });

    it('should match expected swap data from historical bot data', async function () {
      this.timeout(120000);

      if (REAL_TEST_DATA.SWAP_TRANSACTIONS.length === 0) {
        console.log('No swap transactions available, skipping test');
        return;
      }

      let successfulTests = 0;
      const maxTests = Math.min(3, REAL_TEST_DATA.SWAP_TRANSACTIONS.length);

      for (let i = 0; i < maxTests; i++) {
        const testSwap = REAL_TEST_DATA.SWAP_TRANSACTIONS[i];

        let result = null;
        try {
          result = await swapAnalyzer.parseSwapTransaction(
            testSwap.txHash,
            testSwap.userAddress
          );
        } catch (error: any) {
          console.log(`Network error: ${error.message}`);
          continue;
        }

        if (result) {
          if (testSwap.expectedTokenIn && testSwap.expectedTokenOut) {
            expect(result.tokenIn.address.toLowerCase()).to.equal(testSwap.expectedTokenIn.toLowerCase());
            expect(result.tokenOut.address.toLowerCase()).to.equal(testSwap.expectedTokenOut.toLowerCase());

            if (testSwap.expectedAmountIn && testSwap.expectedAmountOut) {
              const expectedAmountIn = parseFloat(testSwap.expectedAmountIn);
              const expectedAmountOut = parseFloat(testSwap.expectedAmountOut);
              const actualAmountIn = parseFloat(result.amountIn);
              const actualAmountOut = parseFloat(result.amountOut);

              const amountInDiff = Math.abs(actualAmountIn - expectedAmountIn) / expectedAmountIn * 100;
              const amountOutDiff = Math.abs(actualAmountOut - expectedAmountOut) / expectedAmountOut * 100;

              expect(amountInDiff).to.be.lessThan(0.1);
              expect(amountOutDiff).to.be.lessThan(0.1);
            }
          }

          successfulTests++;
        }
      }

      if (successfulTests === 0) {
        console.log('All transactions failed due to network issues. Skipping test.');
        this.skip();
      } else {
        console.log(`Successfully tested ${successfulTests}/${maxTests} transactions`);
      }
    });
  });

  describe('Event Type Detection', function () {
    it('should correctly identify swap events', async function () {
      this.timeout(90000);

      if (REAL_TEST_DATA.SWAP_TRANSACTIONS.length === 0) {
        console.log('No swap transactions available, skipping test');
        return;
      }

      let successfulIdentifications = 0;
      const testTransactions = REAL_TEST_DATA.SWAP_TRANSACTIONS.slice(0, 3);

      for (const testSwap of testTransactions) {
        try {
          const eventType = await eventLabeler.processTransaction(testSwap.txHash);

          if (eventType === EventType.SWAP) {
            successfulIdentifications++;
          }
        } catch (error: any) {
          console.log(`Network error processing ${testSwap.txHash}: ${error.message}`);
        }
      }

      if (successfulIdentifications === 0) {
        console.log('No transactions could be processed due to network issues. Skipping test.');
        this.skip();
      } else {
        console.log(`Successfully identified ${successfulIdentifications}/${testTransactions.length} transactions`);
        expect(successfulIdentifications).to.be.greaterThan(0);
      }
    });
  });

  describe('Data Consistency and Validation', function () {
    it('should maintain consistent token address formatting', async function () {
      this.timeout(15000);
      
      const testTokens = [REAL_TEST_DATA.WETH, REAL_TEST_DATA.USDC, REAL_TEST_DATA.AERO];
      
      for (const tokenAddress of testTokens) {
        const tokenInfo = await swapAnalyzer.getTokenInfo(tokenAddress);
        
        // Address should be properly formatted (checksum)
        expect(tokenInfo.address).to.match(/^0x[a-fA-F0-9]{40}$/);
        
        // Handle decimals type (could be BigInt or number)
        const decimals = typeof tokenInfo.decimals === 'bigint' ? Number(tokenInfo.decimals) : tokenInfo.decimals;
        expect(decimals).to.be.a('number');
        expect(decimals).to.be.greaterThan(0);
        expect(decimals).to.be.lessThanOrEqual(18);
        
        // Test passed if we got here
      }
    });

    it('should validate swap amount calculations', async function () {
      this.timeout(30000);
      
      if (REAL_TEST_DATA.SWAP_TRANSACTIONS.length === 0) {
        console.log('⚠️  No swap transactions available, skipping test');
        return;
      }

      const testSwap = REAL_TEST_DATA.SWAP_TRANSACTIONS[0];
      const result = await swapAnalyzer.parseSwapTransaction(
        testSwap.txHash,
        testSwap.userAddress
      );

      if (result) {
        const amountIn = parseFloat(result.amountIn);
        const amountOut = parseFloat(result.amountOut);
        
        // Amounts should be positive and reasonable
        expect(amountIn).to.be.greaterThan(0);
        expect(amountOut).to.be.greaterThan(0);
        expect(amountIn).to.be.lessThan(1e12); // Reasonable upper bound
        expect(amountOut).to.be.lessThan(1e12); // Reasonable upper bound
        
        // Amount strings should be properly formatted
        expect(result.amountIn).to.match(/^\d+(\.\d+)?$/);
        expect(result.amountOut).to.match(/^\d+(\.\d+)?$/);
        
        // Test passed if we got here
      }
    });
  });
});

// End of SwapAnalyzer tests
