import { ethers } from "ethers";
import axios from 'axios';
import { 
  BLOCKCHAIN_CONFIG, 
  TransactionData, 
  PoolInfo, 
  EventType, 
  EnhancedTransactionData,
  PoolAndTokenInfo,
  BotDataFetcherResult,
  BotDataFetcherConfig
} from './Constants';
import { EventRow } from '../core/types';
import { CommonUtils, BaseRpcProcessor } from './SharedUtils';
import { PoolInteractionAnalyzer } from './PoolInteractionAnalyzer';
import { TransactionAnalyzer } from './TransactionAnalyzer';
import { EventLabeler } from './EventLabeler';
import { LiquidityExtractor } from './LiquidityExtractor';
import { PriceAnalyzer } from './PriceAnalyzer';
import { SwapAnalyzer } from './SwapAnalyzer';

/**
 * BotDataFetcher - Handles in-memory data processing for bot transaction analysis
 */
export class BotDataFetcher extends BaseRpcProcessor {
  private poolAnalyzer: PoolInteractionAnalyzer;
  private transactionAnalyzer: TransactionAnalyzer;
  private eventLabeler: EventLabeler;
  private liquidityExtractor: LiquidityExtractor;
  private priceAnalyzer: PriceAnalyzer;
  private swapAnalyzer: SwapAnalyzer;
  private blockTimeSeconds: number;

  constructor(chainKey: string = 'base') {
    super(chainKey);
    this.poolAnalyzer = new PoolInteractionAnalyzer(chainKey);
    this.transactionAnalyzer = new TransactionAnalyzer(chainKey);
    this.eventLabeler = new EventLabeler(chainKey);
    this.liquidityExtractor = new LiquidityExtractor(chainKey);
    this.priceAnalyzer = new PriceAnalyzer(chainKey);
    this.swapAnalyzer = new SwapAnalyzer(chainKey);
    this.blockTimeSeconds = BLOCKCHAIN_CONFIG.BLOCK_TIME_SECONDS[chainKey as keyof typeof BLOCKCHAIN_CONFIG.BLOCK_TIME_SECONDS] || 2;
  }

  async fetchAndAnalyzeBotData(config: BotDataFetcherConfig): Promise<BotDataFetcherResult> {
    console.log(`🚀 Starting unified bot data fetching and analysis for ${config.botAddress}`);
    console.log(`Block range: ${config.startBlock} to ${config.endBlock}`);
    console.log(`Chain: ${config.chainKey}`);

    try {
      // Step 1: Fetch transaction hashes
      const transactionHashes = await this.fetchTransactionHashes(config);

    console.log(`✅ Found ${transactionHashes.length} transaction hashes`);

      // Step 2: Analyze pool interactions
      console.log(`🔄 Analyzing pool interactions for address: ${config.botAddress}`);
      const poolInfos = await this.poolAnalyzer.analyzeAddress(config.botAddress);
      console.log(`✅ Found ${poolInfos.length} significant pool interactions`);

      // Step 3: Analyze transaction data
      console.log(`🔄 Analyzing transaction data...`);
      const getPoolAndTokenInfo = this.poolAnalyzer.createPoolAndTokenInfoGetter(poolInfos);
      const transactionData = await this.transactionAnalyzer.processTransactionsBatch(
        transactionHashes,
        config.botAddress,
        getPoolAndTokenInfo,
        BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE
      );

    console.log(`✅ Processed ${transactionData.length} transactions`);

    // Step 3: Event Labeling - Add event type labels to transactions
    console.log('🏷️ Processing event labels...');
    let enhancedTransactionData: EnhancedTransactionData[] = [];
    
    // First, label each transaction individually
    for (const tx of transactionData) {
      const eventType = await this.eventLabeler.processTransaction(tx.tx_hash);
      
      enhancedTransactionData.push({
        ...tx,
        event_type: eventType
      });
    }
    
    // Then apply the add_remove_same_block logic to identify transactions in the same block
    console.log('🔍 Checking for add/remove events in the same block...');
    enhancedTransactionData = this.eventLabeler.applyAddRemoveSameBlockLogic(enhancedTransactionData);
    
    // Calculate statistics after applying the same-block logic
    const eventTypeStatistics: Record<EventType, number> = {
      [EventType.ADD]: 0,
      [EventType.REMOVE]: 0,
      [EventType.ADD_REMOVE_SAME_BLOCK]: 0,
      [EventType.SWAP]: 0,
      [EventType.TRANSFER]: 0,
      [EventType.NONE]: 0
    };
    
    for (const tx of enhancedTransactionData) {
      eventTypeStatistics[tx.event_type as EventType]++;
    }

    console.log(`✅ Event labeling completed. Statistics:`, eventTypeStatistics);

    // Step 4: Liquidity Extraction - Extract liquidity position data
    console.log('Processing liquidity extraction...');
    let totalToken0Amount = "0";
    let totalToken1Amount = "0";
    let liquidityTransactionCount = 0;

    for (let i = 0; i < enhancedTransactionData.length; i++) {
      const tx = enhancedTransactionData[i];
      if (tx.event_type === EventType.ADD || tx.event_type === EventType.REMOVE || tx.event_type === EventType.ADD_REMOVE_SAME_BLOCK) {
        // Use extractLiquidityPositionData to get all liquidity data including receive_amount_aero
        const liquidityData = await this.liquidityExtractor.extractLiquidityPositionData(
          tx.tx_hash,
          tx.event_type,
          tx.token0_address,
          tx.token1_address
        );
        
        enhancedTransactionData[i] = {
          ...tx,
          lp_position_amount_token0: liquidityData.add_amount_token0 !== "0" ? liquidityData.add_amount_token0 : liquidityData.remove_amount_token0,
          lp_position_amount_token1: liquidityData.add_amount_token1 !== "0" ? liquidityData.add_amount_token1 : liquidityData.remove_amount_token1,
          add_amount_token0: liquidityData.add_amount_token0,
          add_amount_token1: liquidityData.add_amount_token1,
          remove_amount_token0: liquidityData.remove_amount_token0,
          remove_amount_token1: liquidityData.remove_amount_token1,
          receive_amount_aero: liquidityData.receive_amount_aero
        };

        // Accumulate totals
        const amount0 = liquidityData.add_amount_token0 !== "0" ? liquidityData.add_amount_token0 : liquidityData.remove_amount_token0;
        const amount1 = liquidityData.add_amount_token1 !== "0" ? liquidityData.add_amount_token1 : liquidityData.remove_amount_token1;
        totalToken0Amount = (parseFloat(totalToken0Amount) + parseFloat(amount0)).toString();
        totalToken1Amount = (parseFloat(totalToken1Amount) + parseFloat(amount1)).toString();
        liquidityTransactionCount++;
      } else {
        // For non-liquidity transactions, set default values
        enhancedTransactionData[i] = {
          ...tx,
          add_amount_token0: "0",
          add_amount_token1: "0",
          remove_amount_token0: "0",
          remove_amount_token1: "0",
          receive_amount_aero: "0"
        };
      }
    }

    console.log(`✅ Liquidity extraction completed. Found ${liquidityTransactionCount} liquidity transactions`);

    // Step 5: Price Analysis and Enhanced Processing
    console.log('💰 Processing price analysis...');
    
    // For now, we'll add placeholder price data
    for (let i = 0; i < enhancedTransactionData.length; i++) {
      const tx = enhancedTransactionData[i];
      
      // TODO: Integrate price analysis from 
      enhancedTransactionData[i] = {
        ...tx,
        price_token0: "0", // Will be populated by price analysis
        price_token1: "0", // Will be populated by price analysis
        aero_price: "0"    // Will be populated by price analysis
        // Preserve the add/remove amounts that were already set from liquidityData
        // Don't overwrite them with wrong logic
      };
    }

    console.log(`✅ Enhanced processing completed for ${enhancedTransactionData.length} transactions`);

    // Step 6: Price Analysis - Add price data using PriceAnalyzer
    console.log('💰 Processing price analysis...');
    await this.addPriceDataToTransactions(enhancedTransactionData);
    
    // Step 7: Swap Analysis - Process swap events
    console.log('🔄 Processing swap analysis...');
    await this.processSwapEvents(enhancedTransactionData);
    
    console.log(`✅ All processing completed for ${enhancedTransactionData.length} transactions`);

      // Convert enhancedTransactionData to EventRow format
      const eventRows = this.convertToEventRows(enhancedTransactionData);
      
      return {
        transactionHashes,
        transactionData,
        enhancedTransactionData,
        eventRows,
        poolInteractions: poolInfos,
        eventTypeStatistics,
        liquidityStatistics: {
          totalLiquidityTransactions: liquidityTransactionCount,
          totalToken0Amount,
          totalToken1Amount
        }
      };
    } catch (error) {
      CommonUtils.logError(error, 'BotDataFetcher.fetchAndAnalyzeBotData');
      throw error;
    }
  }

  /**
   * Fetch transaction hashes using Etherscan API (from testFetchTx.ts)
   */
  private async fetchTransactionHashes(config: BotDataFetcherConfig): Promise<string[]> {
    console.log("⏳ Fetching transaction hashes using Etherscan API...");
    
    const etherscanApiKey = process.env.ETHERSCAN_V2_API_KEY;
    const etherscanBaseUrl = 'https://api.etherscan.io/v2/api';
    
    if (!etherscanApiKey) {
      throw new Error('ETHERSCAN_V2_API_KEY environment variable is required');
    }
    
    // Set chain ID based on chain key
    const chainIds: { [key: string]: number } = {
      'base': 8453,
      'arbitrum': 42161,
      'optimism': 10,
      'unichain': 1301
    };
    const chainId = chainIds[config.chainKey];
    
    let page = 1;
    const offset = 100;
    let allTxHashes: string[] = [];
    
    while (true) {
      const url = `${etherscanBaseUrl}?module=account&action=txlist` +
        `&address=${config.botAddress}` +
        `&startblock=${config.startBlock}&endblock=${config.endBlock}` +
        `&page=${page}&offset=${offset}` +
        `&sort=asc&chainid=${chainId}&apikey=${etherscanApiKey}`;
      
      try {
        const response = await axios.get(url);
        const data = response.data;
        
        if (data.status !== '1' || !data.result?.length) {
          console.log(`📄 Finished fetching transactions. Total: ${allTxHashes.length}`);
          break;
        }
        
        // Extract transaction hashes
        const txHashes = data.result.map((tx: any) => tx.hash);
        allTxHashes = allTxHashes.concat(txHashes);
        
        console.log(`✅ Fetched page ${page}, tx count: ${txHashes.length}`);
        
        if (data.result.length < offset) break;
        page++;
        
        // Add delay to respect rate limits
        await new Promise(resolve => setTimeout(resolve, 200));
      } catch (error) {
        CommonUtils.logError(error, `BotDataFetcher.fetchTransactionHashes - page ${page}`);
        console.error(`❌ Error fetching page ${page}:`, error);
        break;
      }
    }
    
    console.log(`🔍 Found ${allTxHashes.length} transactions`);
    return allTxHashes;
  }

  /**
   * Convenience method with default configuration (matches testFetchTx.ts)
   */
  async fetchBotDataWithDefaults(
    botAddress: string,
    startBlock: number,
    endBlock: number,
    chainKey: string = 'base'
  ): Promise<BotDataFetcherResult> {
    const config: BotDataFetcherConfig = {
      botAddress: botAddress.toLowerCase(),
      startBlock,
      endBlock,
      chainKey
    };

    return this.fetchAndAnalyzeBotData(config);
  }
  
  /**
   * Convenience method to directly fetch EventRow[] data for SimulationPnl
   * This simplifies integration with SimulationPnl by returning data in the expected format
   */
  async fetchEventRows(
    botAddress: string,
    startBlock: number,
    endBlock: number,
    chainKey: string = 'base'
  ): Promise<EventRow[]> {
    console.log(`🚀 Fetching EventRow data for ${botAddress} from block ${startBlock} to ${endBlock}`);
    const result = await this.fetchBotDataWithDefaults(botAddress, startBlock, endBlock, chainKey);
    console.log(`✅ Converted ${result.eventRows?.length || 0} transactions to EventRow format`);
    return result.eventRows || [];
  }

  /**
   * Add price data to transactions using PriceAnalyzer
   * Extracted from ProcessCSV core logic
   */
  private async addPriceDataToTransactions(transactions: EnhancedTransactionData[]): Promise<void> {
    if (transactions.length === 0) return;

    const allBlockNumbers = [...new Set(transactions.map(tx => tx.block_number))].sort((a, b) => a - b);
    const minBlock = allBlockNumbers[0];
    const maxBlock = allBlockNumbers[allBlockNumbers.length - 1];
    
    // Fetch AERO prices for all blocks (using default batch size from config)
    const aeroPrices = await this.priceAnalyzer.getAeroPrices(minBlock, maxBlock);
    
    // Group transactions by pool address
    const poolGroups = new Map<string, EnhancedTransactionData[]>();
    
    for (const tx of transactions) {
      if (!tx.pool_address) continue;
      
      const poolAddress = tx.pool_address;
      if (!poolGroups.has(poolAddress)) {
        poolGroups.set(poolAddress, []);
      }
      poolGroups.get(poolAddress)!.push(tx);
    }
    
    // Process each pool group
    for (const [poolAddress, poolTransactions] of poolGroups.entries()) {
      if (!poolAddress || poolAddress === '') continue;
      
      const blockNumbers = poolTransactions.map(tx => tx.block_number);
      const poolMinBlock = Math.min(...blockNumbers);
      const poolMaxBlock = Math.max(...blockNumbers);
      
      try {
        // Process in batches to avoid memory issues
        for (let start = poolMinBlock; start <= poolMaxBlock; start += BLOCKCHAIN_CONFIG.AERO_PRICE_BATCH_SIZE) {
          const end = Math.min(start + BLOCKCHAIN_CONFIG.AERO_PRICE_BATCH_SIZE - 1, poolMaxBlock);
          
          try {
            const prices = await this.priceAnalyzer.getBlockRangePoolPrices(
              poolAddress,
              start,
              end,
              1
            );
            
            // Update transactions with price information
            for (const tx of poolTransactions) {
              const blockNumber = tx.block_number;
              if (blockNumber >= start && blockNumber <= end) {
                const priceData = prices[blockNumber];
                
                if (priceData) {
                  tx.price_token0 = priceData.price_token0.toString();
                  tx.price_token1 = priceData.price_token1.toString();
                }
                
                // Add AERO price
                const aeroPriceData = aeroPrices[blockNumber];
                if (aeroPriceData) {
                  tx.aero_price = aeroPriceData.price.toString();
                } else {
                  tx.aero_price = '0';
                }
              }
            }
          } catch (error) {
            console.error(`Failed to get prices for pool ${poolAddress} batch ${start}-${end}:`, error);
          }
        }
      } catch (error) {
        console.error(`Failed to process pool ${poolAddress}:`, error);
      }
    }
  }

  /**
   * Process swap events using SwapAnalyzer
   * Extracted from ProcessCSV core logic
   */
  private async processSwapEvents(transactions: EnhancedTransactionData[]): Promise<void> {
    const swapTransactions = transactions.filter(tx => tx.event_type === 'swap');
    
    if (swapTransactions.length === 0) {
      return;
    }

    for (const tx of swapTransactions) {
      try {
        const swapResult = await this.swapAnalyzer.parseSwapTransaction(tx.tx_hash, tx.to_address);
        
        if (swapResult) {
          // Add swap analysis data to transaction
          tx.swap_token_in_address = swapResult.tokenIn.address;
          tx.swap_token_out_address = swapResult.tokenOut.address;
          tx.swap_amount_in = swapResult.amountIn;
          tx.swap_amount_out = swapResult.amountOut;
        }
      } catch (error) {
        CommonUtils.logError(error, `BotDataFetcher.processSwapEvents - ${tx.tx_hash}`);
        console.error(`Failed to analyze swap for tx ${tx.tx_hash}:`, error);
      }
    }
  }

  /**
   * Convert EnhancedTransactionData array to EventRow array
   * This handles type conversion (string -> number) and field name mapping
   */
  public convertToEventRows(transactions: EnhancedTransactionData[]): EventRow[] {
    return transactions.map(tx => {
      // Convert string values to numbers
      const eventRow: EventRow = {
        tx_hash: tx.tx_hash,
        block_number: Number(tx.block_number),
        timestamp: Number(tx.timestamp),
        from_address: tx.from_address,
        to_address: tx.to_address,
        pool_address: tx.pool_address || '',
        token0_address: tx.token0_address || '',
        token1_address: tx.token1_address || '',
        wallet_amount_token0: Number(tx.wallet_amount_token0 || 0),
        wallet_amount_token1: Number(tx.wallet_amount_token1 || 0),
        add_amount_token0: Number(tx.add_amount_token0 || 0),
        add_amount_token1: Number(tx.add_amount_token1 || 0),
        remove_amount_token0: Number(tx.remove_amount_token0 || 0),
        remove_amount_token1: Number(tx.remove_amount_token1 || 0),
        lp_position_amount_token0: Number(tx.lp_position_amount_token0 || 0),
        lp_position_amount_token1: Number(tx.lp_position_amount_token1 || 0),
        eth_balance: Number(tx.eth_balance || 0),
        tx_fee_eth: Number(tx.tx_fee_eth || 0),
        price_token0: Number(tx.price_token0 || 0),
        price_token1: Number(tx.price_token1 || 0),
        event_type: tx.event_type,
        // Map receive_amount_aero to amount_aero
        amount_aero: Number(tx.receive_amount_aero || 0),
        aero_price: Number(tx.aero_price || 0),
        // Add swap-related fields
        swap_token_in_address: tx.event_type === 'swap' ? tx.swap_token_in_address || '' : '',
        swap_token_out_address: tx.event_type === 'swap' ? tx.swap_token_out_address || '' : '',
        swap_amount_in: tx.event_type === 'swap' ? Number(tx.swap_amount_in || 0) : 0,
        swap_amount_out: tx.event_type === 'swap' ? Number(tx.swap_amount_out || 0) : 0
      };
      
      return eventRow;
    });
  }
}
