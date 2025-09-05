import { ethers } from "ethers";
import axios from 'axios';
import { 
  BLOCKCHAIN_CONFIG, 
  ADDRESSES,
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
      const transactionHashes = await this.fetchTransactionHashes(config);

    console.log(`✅ Found ${transactionHashes.length} transaction hashes`);

      console.log(`🔄 Analyzing pool interactions for address: ${config.botAddress}`);
      const poolInfos = await this.poolAnalyzer.analyzeAddress(config.botAddress, config.startBlock, config.endBlock);
      console.log(`✅ Found ${poolInfos.length} significant pool interactions`);

      console.log(`🔄 Analyzing transaction data...`);
      const getPoolAndTokenInfo = this.poolAnalyzer.createPoolAndTokenInfoGetter(poolInfos);
      const transactionData = await this.transactionAnalyzer.processTransactionsBatch(
        transactionHashes,
        config.botAddress,
        getPoolAndTokenInfo,
        BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE
      );
      
    console.log(`✅ Processed ${transactionData.length} transactions`);

    console.log('🏷️ Processing event labels...');
  
    // Use batch processing for better performance
    const txHashes = transactionData.map(tx => tx.tx_hash);
    const eventTypeMap = await this.eventLabeler.processTransactionsBatch(txHashes);
    
    // Create enhanced transaction data with event types
    let enhancedTransactionData: EnhancedTransactionData[] = transactionData.map(tx => ({
      ...tx,
      event_type: eventTypeMap.get(tx.tx_hash) || EventType.NONE
    }));
      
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

    const enableFullWalletData = config.enableFullWalletData !== false; // Default to true
    const eventTransactions = enhancedTransactionData.filter(tx => tx.event_type && tx.event_type !== 'none');
    
    if (eventTransactions.length === 0) {
      console.log('⚠️ No transactions with event_type found, skipping wallet amount fetching');
    } else if (enableFullWalletData) {
      // Full mode: Get wallet amounts for all transactions with event_type using parallel processing
      console.log(`💰 Getting wallet amounts for all ${eventTransactions.length} transactions with event_type...`);
      
      // Create wallet balance fetching tasks
      const walletBalanceTasks = eventTransactions.map(tx => async () => {
        try {
          // Fetch both token balances in parallel for each transaction
          const [wallet_amount_token0, wallet_amount_token1] = await Promise.all([
            this.transactionAnalyzer.getTokenBalance(tx.token0_address, config.botAddress, tx.block_number),
            this.transactionAnalyzer.getTokenBalance(tx.token1_address, config.botAddress, tx.block_number)
          ]);
          
          tx.wallet_amount_token0 = wallet_amount_token0;
          tx.wallet_amount_token1 = wallet_amount_token1;
          
          return { success: true, txHash: tx.tx_hash, block: tx.block_number };
        } catch (error) {
          console.warn(`⚠️ Failed to get wallet amounts for transaction ${tx.tx_hash}:`, error);
          return { success: false, txHash: tx.tx_hash, block: tx.block_number, error };
        }
      });
      
      // Use batch processing with controlled concurrency to avoid RPC rate limits
      const results = await CommonUtils.processBatch(
        walletBalanceTasks,
        (task) => task(),
        Math.min(10, BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE), // Limit concurrent requests
        true // Show progress
      );
      
      const successCount = results.filter(r => r.success).length;
      console.log(`✅ Updated wallet amounts for ${successCount}/${eventTransactions.length} event transactions`);
    } else {
      // Limited mode: Get wallet amounts for first transaction with event_type only
      console.log('💰 Getting wallet amounts for first transaction with event_type...');
      const firstEventTransaction = eventTransactions[0];
      try {
        const wallet_amount_token0 = await this.transactionAnalyzer.getTokenBalance(
          firstEventTransaction.token0_address, 
          config.botAddress, 
          firstEventTransaction.block_number
        );
        const wallet_amount_token1 = await this.transactionAnalyzer.getTokenBalance(
          firstEventTransaction.token1_address, 
          config.botAddress, 
          firstEventTransaction.block_number
        );
        
        firstEventTransaction.wallet_amount_token0 = wallet_amount_token0;
        firstEventTransaction.wallet_amount_token1 = wallet_amount_token1;
        
        console.log(`✅ Updated wallet amounts for first event transaction (block ${firstEventTransaction.block_number}): token0=${wallet_amount_token0}, token1=${wallet_amount_token1}`);
      } catch (error) {
        console.warn(`⚠️ Failed to get wallet amounts for first event transaction:`, error);
      }
    }

    console.log('Processing liquidity extraction...');
  
    // Separate liquidity and non-liquidity transactions
    const liquidityTxs = enhancedTransactionData.filter(tx => 
      tx.event_type === EventType.ADD || 
      tx.event_type === EventType.REMOVE || 
      tx.event_type === EventType.ADD_REMOVE_SAME_BLOCK
    );
    
    // Use batch processing for liquidity transactions
    const liquidityTxInputs = liquidityTxs.map(tx => ({
      txHash: tx.tx_hash,
      eventType: tx.event_type,
      token0Address: tx.token0_address,
      token1Address: tx.token1_address,
      poolAddress: tx.pool_address
    }));
    
    const liquidityDataMap = await this.liquidityExtractor.processTransactionsBatch(liquidityTxInputs);
    
    // Calculate intermediate token out amounts for consecutive transactions
    const transactionDataForIntermediate = enhancedTransactionData.map(tx => ({
      txHash: tx.tx_hash,
      walletAmount0: (tx.wallet_amount_token0 || 0).toString(),
      walletAmount1: (tx.wallet_amount_token1 || 0).toString(),
      collectAmount0: undefined as string | undefined, // Will be set below after liquidity data is applied
      collectAmount1: undefined as string | undefined,
      addAmount0: undefined as string | undefined,
      addAmount1: undefined as string | undefined
    }));
    
    // Apply liquidity data to enhanced transaction data
    let totalToken0Amount = "0";
    let totalToken1Amount = "0";
    let liquidityTransactionCount = 0;
    
    for (let i = 0; i < enhancedTransactionData.length; i++) {
      const tx = enhancedTransactionData[i];
      const liquidityData = liquidityDataMap.get(tx.tx_hash);
      
      if (liquidityData) {
        // Apply liquidity data
        enhancedTransactionData[i] = {
          ...tx,
          lp_position_amount_token0: liquidityData.add_amount_token0 !== "0" ? liquidityData.add_amount_token0 : "0",
          lp_position_amount_token1: liquidityData.add_amount_token1 !== "0" ? liquidityData.add_amount_token1 : "0",
          add_amount_token0: liquidityData.add_amount_token0,
          add_amount_token1: liquidityData.add_amount_token1,
          remove_amount_token0: liquidityData.remove_amount_token0,
          remove_amount_token1: liquidityData.remove_amount_token1,
          receive_amount_aero: liquidityData.receive_amount_aero,
          // Add collect amounts for remove events
          collect_amount_token0: liquidityData.collect_amount_token0 || "0",
          collect_amount_token1: liquidityData.collect_amount_token1 || "0",
          fees_earned_token0: liquidityData.fees_earned_token0 || "0",
          fees_earned_token1: liquidityData.fees_earned_token1 || "0",
          // Add intermediate token out amounts
          intermediate_token0_out: liquidityData.intermediate_token0_out || "0",
          intermediate_token1_out: liquidityData.intermediate_token1_out || "0"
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
          receive_amount_aero: "0",
          collect_amount_token0: "0",
          collect_amount_token1: "0",
          fees_earned_token0: "0",
          fees_earned_token1: "0",
          intermediate_token0_out: "0",
          intermediate_token1_out: "0"
        };
      }
    }

    // Update transaction data for intermediate calculation with collect and add amounts
    for (let i = 0; i < enhancedTransactionData.length; i++) {
      const tx = enhancedTransactionData[i];
      transactionDataForIntermediate[i].collectAmount0 = tx.collect_amount_token0;
      transactionDataForIntermediate[i].collectAmount1 = tx.collect_amount_token1;
      transactionDataForIntermediate[i].addAmount0 = tx.add_amount_token0;
      transactionDataForIntermediate[i].addAmount1 = tx.add_amount_token1;
    }
    
    // Calculate intermediate token out amounts
    this.liquidityExtractor.calculateIntermediateAmounts(transactionDataForIntermediate, liquidityDataMap);

    // Apply intermediate amounts back to enhanced transaction data
    for (let i = 0; i < enhancedTransactionData.length; i++) {
      const tx = enhancedTransactionData[i];
      
      // For transactions with txHash, get from liquidityDataMap
      if (tx.tx_hash) {
        const liquidityData = liquidityDataMap.get(tx.tx_hash);
        if (liquidityData && liquidityData.intermediate_token0_out) {
          enhancedTransactionData[i].intermediate_token0_out = liquidityData.intermediate_token0_out;
          enhancedTransactionData[i].intermediate_token1_out = liquidityData.intermediate_token1_out;
        }
      } else {
        // For empty blocks, check if we have a block-based key
        const blockKey = `block_${i}`;
        const blockLiquidityData = liquidityDataMap.get(blockKey);
        if (blockLiquidityData && blockLiquidityData.intermediate_token0_out) {
          enhancedTransactionData[i].intermediate_token0_out = blockLiquidityData.intermediate_token0_out;
          enhancedTransactionData[i].intermediate_token1_out = blockLiquidityData.intermediate_token1_out;
        }
      }
    }

    console.log(`✅ Liquidity extraction completed. Found ${liquidityTransactionCount} liquidity transactions`);

    console.log('💰 Processing price analysis...');
    
    // For now, we'll add placeholder price data
    for (let i = 0; i < enhancedTransactionData.length; i++) {
      const tx = enhancedTransactionData[i];
      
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

    console.log('💰 Processing price analysis...');
    await this.addPriceDataToTransactions(enhancedTransactionData, config.isNonHedgeMode);
    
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
  public async fetchTransactionHashes(config: BotDataFetcherConfig): Promise<string[]> {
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
      chainKey,
      enableFullWalletData: true // Default to full wallet data for TestBotDataFetcher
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
   * Add price data to transactions using PriceAnalyzer with optimized parallel processing
   * MODIFIED - Only fetch prices for blocks with non-empty event_type
   */
  private async addPriceDataToTransactions(transactions: EnhancedTransactionData[], isNonHedgeMode: boolean = false): Promise<void> {
    if (transactions.length === 0) return;


    const transactionsWithEvents = transactions;
    if (transactionsWithEvents.length === 0) {
      console.log('⚠️ No transactions found, skipping price analysis');
      return;
    }

    const allBlockNumbers = [...new Set(transactionsWithEvents.map(tx => tx.block_number))].sort((a, b) => a - b);
    console.log(`💰 Fetching prices for ${allBlockNumbers.length} blocks with events (out of ${[...new Set(transactions.map(tx => tx.block_number))].length} total blocks)`);
    const minBlock = allBlockNumbers[0];
    const maxBlock = allBlockNumbers[allBlockNumbers.length - 1];
    
    // For non-hedge mode, only fetch AERO and WETH prices for the last block with events
    let aeroPrices: { [blockNumber: number]: { price: number } } = {};
    let wethPrices: { [blockNumber: number]: { price: number, token0: string, token1: string } } = {};
    
    if (isNonHedgeMode) {
      const lastBlockWithEvent = Math.max(...allBlockNumbers);
      console.log(`💰 Non-hedge mode: Only fetching AERO and WETH prices for last event block ${lastBlockWithEvent}`);
      
      // Fetch AERO price only for the last block
      const aeroPrice = await this.priceAnalyzer.getAeroPrices(lastBlockWithEvent, lastBlockWithEvent, [lastBlockWithEvent]);
      aeroPrices = aeroPrice;
      
      // Fetch WETH price only for the last block
      const referencePoolAddress = PriceAnalyzer.getDefaultReferencePool();
      const wethPrice = await this.priceAnalyzer.getBlockRangePoolPrices(
        referencePoolAddress,
        lastBlockWithEvent,
        lastBlockWithEvent,
        1,
        undefined,
        [lastBlockWithEvent]
      );
      wethPrices = wethPrice;
    } else {
      // Fetch AERO prices for all blocks with events (original behavior)
      aeroPrices = await this.priceAnalyzer.getAeroPrices(minBlock, maxBlock, allBlockNumbers);
    
      // Fetch WETH prices from the default reference pool for all blocks with events
      const referencePoolAddress = PriceAnalyzer.getDefaultReferencePool();
      wethPrices = await this.priceAnalyzer.getBlockRangePoolPrices(
        referencePoolAddress,
        minBlock,
        maxBlock,
        1, // Get price for every block
        undefined, // No reference pool needed
        allBlockNumbers // Only get prices for blocks with events
      );
    }
    
    const poolGroups = new Map<string, EnhancedTransactionData[]>();
    
    for (const tx of transactionsWithEvents) {
      if (!tx.pool_address) continue;
      
      const poolAddress = tx.pool_address;
      if (!poolGroups.has(poolAddress)) {
        poolGroups.set(poolAddress, []);
      }
      poolGroups.get(poolAddress)!.push(tx);
    }
    
    // Process pools in parallel instead of sequentially
    const poolProcessingTasks = Array.from(poolGroups.entries()).map(async ([poolAddress, poolTransactions]) => {
      if (!poolAddress || poolAddress === '') return;
      
      const blockNumbers = poolTransactions.map(tx => tx.block_number);
      const poolMinBlock = Math.min(...blockNumbers);
      const poolMaxBlock = Math.max(...blockNumbers);
      
      try {
        // Get only the block numbers for this pool's transactions
        const poolBlockNumbers = [...new Set(poolTransactions.map(tx => Number(tx.block_number)))].sort((a, b) => a - b);
        
        // Create all batch ranges first - only for blocks with events
        const batchRanges = [];
        for (let start = poolMinBlock; start <= poolMaxBlock; start += BLOCKCHAIN_CONFIG.AERO_PRICE_BATCH_SIZE) {
          const end = Math.min(start + BLOCKCHAIN_CONFIG.AERO_PRICE_BATCH_SIZE - 1, poolMaxBlock);
          batchRanges.push({ start, end, blocks: poolBlockNumbers.filter(b => b >= start && b <= end) });
        }
        
        console.log(`Processing ${batchRanges.length} batches in parallel for pool ${poolAddress}`);
        
        // Process batches with controlled concurrency to avoid RPS limits
        const batchProcessor = async ({ start, end, blocks }: { start: number, end: number, blocks: number[] }) => {
          try {
            // Get prices only for specific blocks with events in this range
            const prices = await this.priceAnalyzer.getBlockRangePoolPrices(
              poolAddress,
              start,
              end,
              1, // Always use interval of 1 to get every block
              undefined, // No reference pool needed
              blocks // Only get prices for blocks with events
            );
            
            
            return { start, end, prices };
          } catch (error) {
            console.error(`Failed to get prices for pool ${poolAddress} batch ${start}-${end}:`, error);
            return { start, end, prices: {} };
          }
        };
        
        // Use existing CommonUtils.processBatch with controlled batch size to prevent RPS issues
        const batchResults = await CommonUtils.processBatch(
          batchRanges,
          batchProcessor,
          Math.min(5, BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE), // Limit to max 5 concurrent requests
          false // Don't show progress for individual batches
        );
        
        // Now update all transactions with the fetched price data
        for (const { start, end, prices } of batchResults) {
          const priceKeys = Object.keys(prices);
          if (priceKeys.length === 0) {
            console.warn(`No prices returned for pool ${poolAddress} batch ${start}-${end}`);
            continue; // Skip this batch if no prices were returned
          }
          
          // Create a block-to-transaction map for efficient lookups
          const blockToTxMap = new Map<number, EnhancedTransactionData[]>();
          
          // Group transactions by block number
          for (const tx of poolTransactions) {
            const blockNumber = tx.block_number;
            if (blockNumber >= start && blockNumber <= end) {
              if (!blockToTxMap.has(blockNumber)) {
                blockToTxMap.set(blockNumber, []);
              }
              blockToTxMap.get(blockNumber)!.push(tx);
            }
          }
          
          // Process each block in the range to ensure we don't miss any
          for (let blockNumber = start; blockNumber <= end; blockNumber++) {
            const priceData = prices[blockNumber];
            const txsForBlock = blockToTxMap.get(blockNumber) || [];
            
            if (priceData) {
              // Update all transactions for this block
              for (const tx of txsForBlock) {
                tx.price_token0 = priceData.price_token0.toString();
                tx.price_token1 = priceData.price_token1.toString();
                
                // Add AERO price - in non-hedge mode, use last block price for all transactions
                let aeroPriceData;
                if (isNonHedgeMode) {
                  const lastBlockWithEvent = Math.max(...allBlockNumbers);
                  aeroPriceData = aeroPrices[lastBlockWithEvent];
                } else {
                  aeroPriceData = aeroPrices[blockNumber];
                }
                
                if (aeroPriceData) {
                  tx.aero_price = aeroPriceData.price.toString();
                } else {
                  tx.aero_price = '0';
                }
                
                // Add WETH price - in non-hedge mode, use last block price for all transactions
                let wethPriceData;
                if (isNonHedgeMode) {
                  const lastBlockWithEvent = Math.max(...allBlockNumbers);
                  wethPriceData = wethPrices[lastBlockWithEvent];
                } else {
                  wethPriceData = wethPrices[blockNumber];
                }
                
                if (wethPriceData) {
                  // Calculate WETH price in USDC from the reference pool
                  const { USDC } = ADDRESSES;
                  const token0IsUsdc = wethPriceData.token0.toLowerCase() === USDC.toLowerCase();
                  const token1IsUsdc = wethPriceData.token1.toLowerCase() === USDC.toLowerCase();
                  
                  let wethPriceInUsdc = 0;
                  if (token0IsUsdc) {
                    // token0 is USDC, token1 is WETH, so WETH price = 1/price
                    wethPriceInUsdc = 1 / wethPriceData.price;
                  } else if (token1IsUsdc) {
                    // token1 is USDC, token0 is WETH, so WETH price = price
                    wethPriceInUsdc = wethPriceData.price;
                  }
                  
                  tx.weth_price = wethPriceInUsdc.toString();
                } else {
                  tx.weth_price = '0';
                }
              }
            } else if (txsForBlock.length > 0) {
              // Only log warning if there are transactions for this block
              console.warn(`Missing price data for block ${blockNumber}, pool ${poolAddress}`);
            }
          }
        }
      } catch (error) {
        console.error(`Failed to process pool ${poolAddress}:`, error);
      }
    });
    
    // Wait for all pools to be processed in parallel
    console.log(`Processing ${poolProcessingTasks.length} pools in parallel...`);
    await Promise.all(poolProcessingTasks);
    
    // Note: Transactions without event_type will keep their default price values (0)
    // as set in the enhanced transaction data initialization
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
    // // Track cumulative intermediate token amounts
    // let cumulativeIntermediateToken0 = 0;
    // let cumulativeIntermediateToken1 = 0;
    
    return transactions.map(tx => {
      // // Handle intermediate token amounts - accumulate if present, otherwise inherit
      // if (tx.intermediate_token0_out && tx.intermediate_token0_out !== '0') {
      //   cumulativeIntermediateToken0 += parseFloat(tx.intermediate_token0_out);
      // }
      // if (tx.intermediate_token1_out && tx.intermediate_token1_out !== '0') {
      //   cumulativeIntermediateToken1 += parseFloat(tx.intermediate_token1_out);
      // }
      
      // Convert string values to numbers
      const eventRow: EventRow = {
        tx_hash: tx.tx_hash,
        block_number: Number(tx.block_number),
        timestamp: Number(tx.timestamp),
        from_address: tx.from_address,
        to_address: tx.to_address,
        pool_address: tx.pool_address || '',
        pool_protocol: tx.protocol || 'Unknown',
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
        weth_price: Number(tx.weth_price || 0), // WETH price in USDC
        // Add swap-related fields
        swap_token_in_address: tx.event_type === 'swap' ? tx.swap_token_in_address || '' : '',
        swap_token_out_address: tx.event_type === 'swap' ? tx.swap_token_out_address || '' : '',
        swap_amount_in: tx.event_type === 'swap' ? Number(tx.swap_amount_in || 0) : 0,
        swap_amount_out: tx.event_type === 'swap' ? Number(tx.swap_amount_out || 0) : 0,
        // Add collect event fields
        collect_amount_token0: (tx.event_type === 'remove' || tx.event_type === 'add_remove_same_block') ? Number(tx.collect_amount_token0 || 0) : undefined,
        collect_amount_token1: (tx.event_type === 'remove' || tx.event_type === 'add_remove_same_block') ? Number(tx.collect_amount_token1 || 0) : undefined,
        // Add fees earned fields
        fees_earned_token0: (tx.event_type === 'remove' || tx.event_type === 'add_remove_same_block') ? Number(tx.fees_earned_token0 || 0) : undefined,
        fees_earned_token1: (tx.event_type === 'remove' || tx.event_type === 'add_remove_same_block') ? Number(tx.fees_earned_token1 || 0) : undefined,
        // // Use cumulative intermediate token values
        // intermediate_token0_out: cumulativeIntermediateToken0,
        // intermediate_token1_out: cumulativeIntermediateToken1
        // Preserve original intermediate token values without accumulation
        intermediate_token0_out: Number(tx.intermediate_token0_out || 0),
        intermediate_token1_out: Number(tx.intermediate_token1_out || 0)
      };
      
      return eventRow;
    });
  }
}
