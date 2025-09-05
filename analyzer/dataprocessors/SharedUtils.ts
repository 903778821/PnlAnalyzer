import { ethers } from 'ethers';
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { BLOCKCHAIN_CONFIG, PATHS, TransactionInfo, BlockRange, EnhancedTransactionData } from './Constants';
import IERC20Abi from '../../artifacts/contracts/interfaces/IERC20.sol/IERC20.json';

// Load environment variables
dotenv.config();
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
console.log(path.resolve(__dirname, '../../.env'));
console.log(process.env.BASE_RPC_URL);
console.log(process.env.ETHERSCAN_V2_API_KEY);

// Common utility class
export class CommonUtils {
  
  /**
   * Simple error logging to dataprocessors_errors.logs
   */
  static logError(error: any, context: string): void {
    const timestamp = new Date().toISOString();
    const errorMessage = error instanceof Error ? error.message : String(error);
    const logEntry = `[${timestamp}] ${context}: ${errorMessage}\n`;
    
    const logPath = path.join(__dirname, '../dataprocessors_errors.logs');
    fs.appendFileSync(logPath, logEntry);
  }

  /**
   * Generate per-block data for transactions with events only
   * MODIFIED - Only returns blocks that have actual transactions with event_type
   * Empty blocks are no longer included to optimize data size and processing
   */
  static generatePerBlockData(
    enhancedTransactionData: EnhancedTransactionData[],
    startBlock: number,
    endBlock: number,
    chainKey: string
  ): EnhancedTransactionData[] {
    console.log(`Generating per-block data from block ${startBlock} to ${endBlock}`);
    
    // Group transactions by block number to handle multiple transactions per block
    const blockTransactionsMap = new Map<number, EnhancedTransactionData[]>();
    for (const tx of enhancedTransactionData) {
      const blockNumber = tx.block_number;
      if (!blockTransactionsMap.has(blockNumber)) {
        blockTransactionsMap.set(blockNumber, []);
      }
      blockTransactionsMap.get(blockNumber)!.push(tx);
    }
    
    const perBlockData: EnhancedTransactionData[] = [];
    let lastValidData: EnhancedTransactionData | null = null;
    
    // No longer tracking cumulative intermediate token amounts - using original values
    
    const blockTimeSeconds = BLOCKCHAIN_CONFIG.BLOCK_TIME_SECONDS[chainKey as keyof typeof BLOCKCHAIN_CONFIG.BLOCK_TIME_SECONDS] || 2;
    
    // Process each block in the range
    for (let blockNumber = startBlock; blockNumber <= endBlock; blockNumber++) {
      
      if (blockTransactionsMap.has(blockNumber)) {
        // Process all transactions for this block
        const blockTransactions = blockTransactionsMap.get(blockNumber)!;
        
        // For add_remove_same_block events, determine operation order at block level
        const isAddRemoveSameBlock = blockTransactions.some(tx => tx.event_type === 'add_remove_same_block');
        let blockOperationOrder: 'burn_first' | 'mint_first' | 'unknown' = 'unknown';
        
        if (isAddRemoveSameBlock && blockTransactions.length === 2) {
          // Determine operation order by checking which transaction has which operation
          const firstTx = blockTransactions[0];
          const secondTx = blockTransactions[1];
          
          const firstHasRemove = parseFloat(firstTx.remove_amount_token0 || '0') > 0 || parseFloat(firstTx.remove_amount_token1 || '0') > 0;
          const firstHasAdd = parseFloat(firstTx.add_amount_token0 || '0') > 0 || parseFloat(firstTx.add_amount_token1 || '0') > 0;
          
          if (firstHasRemove && !firstHasAdd) {
            blockOperationOrder = 'burn_first';
          } else if (firstHasAdd && !firstHasRemove) {
            blockOperationOrder = 'mint_first';
          }
        }
        
        for (let txIndex = 0; txIndex < blockTransactions.length; txIndex++) {
          const tx = blockTransactions[txIndex];
          const blockData = { ...tx };
          lastValidData = blockData;
          
          // Store the original receive_amount_aero value
          const originalReceiveAmountAero = blockData.receive_amount_aero || '0';
          
          // Process LP position amounts according to user requirements
          if (blockData.event_type === 'add') {
            // For add events: lp_position_amount = add_amount
            const addAmountToken0 = blockData.add_amount_token0 || '0';
            const addAmountToken1 = blockData.add_amount_token1 || '0';
            
            blockData.lp_position_amount_token0 = addAmountToken0;
            blockData.lp_position_amount_token1 = addAmountToken1;
            
            blockData.remove_amount_token0 = '0';
            blockData.remove_amount_token1 = '0';
          } else if (blockData.event_type === 'remove') {
            // For remove events: lp_position_amount = "0"
            blockData.lp_position_amount_token0 = '0';
            blockData.lp_position_amount_token1 = '0';
            
            blockData.add_amount_token0 = '0';
            blockData.add_amount_token1 = '0';
            // remove_amount_token0/1 keep their parsed values
          } else if (blockData.event_type === 'add_remove_same_block') {
            // For add_remove_same_block: use the same logic as individual add/remove events
            // The add_amount_token0/1 and remove_amount_token0/1 should already be set from LiquidityExtractor
            const addAmountToken0 = parseFloat(blockData.add_amount_token0 || '0');
            const addAmountToken1 = parseFloat(blockData.add_amount_token1 || '0');
            const removeAmountToken0 = parseFloat(blockData.remove_amount_token0 || '0');
            const removeAmountToken1 = parseFloat(blockData.remove_amount_token1 || '0');
            
            // For add_remove_same_block events that have add amounts: treat like add events
            // For add_remove_same_block events that only have remove amounts: treat like remove events
            if (addAmountToken0 > 0 || addAmountToken1 > 0) {
              // Has add operation - set lp_position_amount = add_amount (like add events)
              blockData.lp_position_amount_token0 = blockData.add_amount_token0 || '0';
              blockData.lp_position_amount_token1 = blockData.add_amount_token1 || '0';
            } else if (removeAmountToken0 > 0 || removeAmountToken1 > 0) {
              // Only has remove operation - set lp_position_amount = "0" (like remove events)
              blockData.lp_position_amount_token0 = '0';
              blockData.lp_position_amount_token1 = '0';
            } else {
              // No add or remove amounts - inherit from previous valid data
              let prevLpToken0 = '0';
              let prevLpToken1 = '0';
              if (perBlockData.length > 0) {
                for (let i = perBlockData.length - 1; i >= 0; i--) {
                  const prevTx = perBlockData[i];
                  if (prevTx.event_type === 'add' || prevTx.event_type === 'remove' || prevTx.event_type === 'add_remove_same_block') {
                    prevLpToken0 = prevTx.lp_position_amount_token0 || '0';
                    prevLpToken1 = prevTx.lp_position_amount_token1 || '0';
                    break;
                  }
                }
              }
              blockData.lp_position_amount_token0 = prevLpToken0;
              blockData.lp_position_amount_token1 = prevLpToken1;
            }
            
          } else if (blockData.event_type !== 'swap') {
            // For non-swap event types, set add/remove amounts to 0
            blockData.add_amount_token0 = '0';
            blockData.add_amount_token1 = '0';
            blockData.remove_amount_token0 = '0';
            blockData.remove_amount_token1 = '0';
            // lp_position_amount inherits from previous valid data (handled below)
          }
          
          // For events other than add, remove, and add_remove_same_block, inherit lp_position from previous
          if (blockData.event_type !== 'add' && blockData.event_type !== 'remove' && blockData.event_type !== 'add_remove_same_block') {
            // Find the most recent valid lp_position values
            let prevLpToken0 = '0';
            let prevLpToken1 = '0';
            if (perBlockData.length > 0) {
              // Look backwards for the last transaction with valid lp_position
              for (let i = perBlockData.length - 1; i >= 0; i--) {
                const prevTx = perBlockData[i];
                if (prevTx.event_type === 'add' || prevTx.event_type === 'remove' || prevTx.event_type === 'add_remove_same_block') {
                  prevLpToken0 = prevTx.lp_position_amount_token0 || '0';
                  prevLpToken1 = prevTx.lp_position_amount_token1 || '0';
                  break;
                }
              }
            }
            blockData.lp_position_amount_token0 = prevLpToken0;
            blockData.lp_position_amount_token1 = prevLpToken1;
          }
          
          // Always ensure swap fields exist for all blocks
          if (!blockData.swap_token_in_address) blockData.swap_token_in_address = '';
          if (!blockData.swap_token_out_address) blockData.swap_token_out_address = '';
          if (!blockData.swap_amount_in) blockData.swap_amount_in = '0';
          if (!blockData.swap_amount_out) blockData.swap_amount_out = '0';
          
          // Handle receive_amount_aero separately - preserve original data
          blockData.receive_amount_aero = originalReceiveAmountAero;
          
          // Preserve original intermediate token values without accumulation
          // No processing needed - original values are kept as is
          
          perBlockData.push(blockData);
        }
      } 
      // COMMENTED OUT - Empty block processing logic (only keep blocks with events)
      // else {
      //   // Create new data for this block using last valid data
      //   if (!lastValidData) {
      //     console.warn(`No previous data available for block ${blockNumber}, skipping`);
      //     continue;
      //   }
      //   
      //   // Find the most recent valid lp_position values from previous transactions
      //   let prevLpToken0 = '0';
      //   let prevLpToken1 = '0';
      //   if (perBlockData.length > 0) {
      //     // Look backwards for the last transaction with valid lp_position
      //     for (let i = perBlockData.length - 1; i >= 0; i--) {
      //       const prevTx = perBlockData[i];
      //       if (prevTx.event_type === 'add' || prevTx.event_type === 'remove' || prevTx.event_type === 'add_remove_same_block') {
      //         prevLpToken0 = prevTx.lp_position_amount_token0 || '0';
      //         prevLpToken1 = prevTx.lp_position_amount_token1 || '0';
      //         break;
      //       }
      //     }
      //   }
      //   
      //   const blockData = {
      //     tx_hash: '',
      //     block_number: blockNumber,
      //     timestamp: 0, // Will be estimated
      //     from_address: lastValidData.from_address,
      //     to_address: lastValidData.to_address,
      //     pool_address: lastValidData.pool_address,
      //     token0_address: lastValidData.token0_address,
      //     token1_address: lastValidData.token1_address,
      //     // MODIFIED - Set wallet amounts to 0 for empty blocks (reflecting our optimization)
      //     wallet_amount_token0: 0,
      //     wallet_amount_token1: 0,
      //     eth_balance: lastValidData.eth_balance,
      //     tx_fee_eth: 0,
      //     event_type: '',
      //     lp_position_amount_token0: prevLpToken0,
      //     lp_position_amount_token1: prevLpToken1,
      //     // MODIFIED - Set prices to 0 for empty blocks (reflecting our optimization)
      //     price_token0: '0',
      //     price_token1: '0',
      //     aero_price: '0',
      //     weth_price: '0', // WETH price in USDC
      //     add_amount_token0: '0',
      //     add_amount_token1: '0',
      //     remove_amount_token0: '0',
      //     remove_amount_token1: '0',
      //     collect_amount_token0: '0',
      //     collect_amount_token1: '0',
      //     fees_earned_token0: '0',
      //     fees_earned_token1: '0',
      //     intermediate_token0_out: '0',
      //     intermediate_token1_out: '0',
      //     receive_amount_aero: '0', // For blocks without transactions, receive_amount_aero should be 0
      //     // Always include swap fields for all blocks
      //     swap_token_in_address: '',
      //     swap_token_out_address: '',
      //     swap_amount_in: '0',
      //     swap_amount_out: '0'
      //   };
      //   
      //   // Estimate timestamp based on block difference
      //   if (lastValidData.timestamp) {
      //     const blockDiff = blockNumber - lastValidData.block_number;
      //     blockData.timestamp = lastValidData.timestamp + (blockDiff * blockTimeSeconds);
      //   }
      //   
      //   perBlockData.push(blockData);
      // }
    }
    
    console.log(`Generated ${perBlockData.length} per-block records`);
    return perBlockData;
  }



  static ensureDirectoryExists(filePath: string): void {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  // Generic method for batch processing data
  static async processBatch<T>(
    items: T[],
    processor: (item: T) => Promise<any>,
    batchSize: number = BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE,
    showProgress: boolean = true
  ): Promise<any[]> {
    const results: any[] = [];
    
    for (let i = 0; i < items.length; i += batchSize) {
      const batch = items.slice(i, i + batchSize);
      
      if (showProgress) {
        console.log(`Processing batch ${Math.floor(i/batchSize) + 1}/${Math.ceil(items.length/batchSize)} (${batch.length} items)`);
      }
      
      const batchPromises = batch.map(processor);
      const batchResults = await Promise.all(batchPromises);
      results.push(...batchResults.filter(result => result !== null));
      
      if (i + batchSize < items.length) {
        if (showProgress) {
          console.log(`Waiting ${BLOCKCHAIN_CONFIG.DEFAULT_DELAY_MS}ms before processing next batch...`);
        }
        await new Promise(resolve => setTimeout(resolve, BLOCKCHAIN_CONFIG.DEFAULT_DELAY_MS));
      }
    }
    
    return results;
  }

  // Create block ranges
  static createBlockRanges(startBlock: number, endBlock: number): BlockRange[] {
    const blockRanges: BlockRange[] = [];
    for (let rangeStart = startBlock; rangeStart <= endBlock; rangeStart += BLOCKCHAIN_CONFIG.BLOCK_RANGE_SIZE) {
      const rangeEnd = Math.min(rangeStart + BLOCKCHAIN_CONFIG.BLOCK_RANGE_SIZE - 1, endBlock);
      blockRanges.push({ start: rangeStart, end: rangeEnd });
    }
    return blockRanges;
  }
}

// Global Token decimals cache - Singleton pattern
export class TokenDecimalsCache {
  private static instance: TokenDecimalsCache;
  private cache: Map<string, number> = new Map();
  private provider: ethers.JsonRpcProvider;
  private erc20Abi: any;

  private constructor(chainKey: string = 'base') {
    const rpcUrl = this.getRpcUrlFromEnv(chainKey);
    this.provider = new ethers.JsonRpcProvider(rpcUrl);
    this.erc20Abi = IERC20Abi.abi;
  }

  private getRpcUrlFromEnv(chainKey: string): string {
    const envKey = `${chainKey.toUpperCase()}_RPC_URL`;
    const rpcUrl = process.env[envKey];
    
    if (!rpcUrl) {
      throw new Error(`RPC URL not found for chain: ${chainKey}. Please set ${envKey} in .env file`);
    }
    
    return rpcUrl;
  }

  static getInstance(chainKey?: string): TokenDecimalsCache {
    if (!TokenDecimalsCache.instance) {
      TokenDecimalsCache.instance = new TokenDecimalsCache(chainKey);
    }
    return TokenDecimalsCache.instance;
  }

  async getTokenDecimals(tokenAddress: string): Promise<number> {
    const normalizedAddress = tokenAddress.toLowerCase();
    
    if (this.cache.has(normalizedAddress)) {
      return this.cache.get(normalizedAddress)!;
    }
    
    try {
      const tokenContract = new ethers.Contract(tokenAddress, this.erc20Abi, this.provider);
      const decimals = await tokenContract.decimals();
      
      this.cache.set(normalizedAddress, decimals);
      return decimals;
    } catch (error) {
      console.error(`Error getting decimals for token ${tokenAddress}:`, error);
      const defaultDecimals = BLOCKCHAIN_CONFIG.DEFAULT_TOKEN_DECIMALS;
      
      this.cache.set(normalizedAddress, defaultDecimals);
      return defaultDecimals;
    }
  }

  async getTokenBalance(tokenAddress: string, walletAddress: string, blockTag: number): Promise<number> {
    const decimals = await this.getTokenDecimals(tokenAddress);
    const tokenContract = new ethers.Contract(tokenAddress, this.erc20Abi, this.provider);
    const raw = await tokenContract.balanceOf(walletAddress, { blockTag });
    return Number(ethers.formatUnits(raw, decimals));
  }

  getCacheSize(): number {
    return this.cache.size;
  }

  clearCache(): void {
    this.cache.clear();
  }
}

// Common RPC processor
export class BaseRpcProcessor {
  protected provider: ethers.JsonRpcProvider;
  public requestCount: number = 0;
  public startTime: number = Date.now();

  constructor(chainKey: string = 'base') {
    const rpcUrl = this.getRpcUrlFromEnv(chainKey);
    this.provider = new ethers.JsonRpcProvider(rpcUrl);
  }

  private getRpcUrlFromEnv(chainKey: string): string {
    const envKey = `${chainKey.toUpperCase()}_RPC_URL`;
    const rpcUrl = process.env[envKey];
    
    if (!rpcUrl) {
      throw new Error(`RPC URL not found for chain: ${chainKey}. Please set ${envKey} in .env file`);
    }
    
    return rpcUrl;
  }

  getRps(): string {
    const seconds = (Date.now() - this.startTime) / 1000;
    if (seconds < 0.1) return "0.00";
    return (this.requestCount / seconds).toFixed(2);
  }

  resetMetrics(): void {
    this.requestCount = 0;
    this.startTime = Date.now();
  }

  async getTransactionInfo(txHash: string): Promise<TransactionInfo> {
    this.requestCount += 2;
    const tx = await this.provider.getTransaction(txHash);
    const block = await this.provider.getBlock(tx?.blockNumber!);
    
    if (!tx || !block) {
      throw new Error(`Transaction or block not found for ${txHash}`);
    }
    
    return {
      blockNumber: tx.blockNumber!,
      timestamp: block.timestamp,
      from: tx.from,
      to: tx.to || ''
    };
  }

  async getTransactionFee(txHash: string): Promise<number> {
    this.requestCount += 1;

    const receipt = await this.provider.getTransactionReceipt(txHash);
    if (!receipt) {
        throw new Error(`Transaction receipt not found for ${txHash}`);
    }

    const gasUsed = BigInt(receipt.gasUsed);
    const gasPrice = (receipt as any).effectiveGasPrice ?? receipt.gasPrice;

    if (!gasPrice) {
        throw new Error(`Neither effectiveGasPrice nor gasPrice found in receipt for ${txHash}`);
    }

    const gasPriceBigInt = BigInt(gasPrice);
    return Number(ethers.formatEther(gasUsed * gasPriceBigInt));
}

  async getEthBalance(walletAddress: string, blockTag: number): Promise<number> {
    this.requestCount++;
    const raw = await this.provider.getBalance(walletAddress, blockTag);
    return Number(ethers.formatEther(raw));
  }

  async getLatestBlock(): Promise<ethers.Block> {
    this.requestCount++;
    const latestBlock = await this.provider.getBlock("latest");
    if (!latestBlock) {
      throw new Error("Failed to fetch latest block");
    }
    return latestBlock;
  }

  async getLogsForRange(filter: any): Promise<ethers.Log[]> {
    this.requestCount++;
    return await this.provider.getLogs(filter);
  }

  async getTransactionReceipt(txHash: string): Promise<ethers.TransactionReceipt | null> {
    this.requestCount++;
    return await this.provider.getTransactionReceipt(txHash);
  }
}