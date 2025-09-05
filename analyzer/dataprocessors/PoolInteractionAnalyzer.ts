import { JsonRpcProvider, Contract, Log } from "ethers";
import fs from "fs";
import path from "path";
import { BLOCKCHAIN_CONFIG, PoolInfo, PoolAndTokenInfo } from './Constants';
import { CommonUtils } from './SharedUtils';

// Import compiled ABIs
import IERC20Abi from '../../artifacts/contracts/interfaces/IERC20.sol/IERC20.json';
import UniV3PoolAbi from '../../artifacts/contracts/interfaces/IUniswapV3Pool.sol/IUniswapV3Pool.json';

/**
 * PoolInteractionAnalyzer class
 * Analyzes blockchain data to determine which pools a specific address interacts with most frequently
 */

export class PoolInteractionAnalyzer {
  private provider: JsonRpcProvider;
  private chainKey: string;
  private startBlock: number = 0;
  private endBlock: number = 0;
  private readonly MINT_TOPIC0 = "0x7a53080ba414158be7ec69b987b5fb7d07dee101fe85488f0853ae16239d0bde";
  private readonly POOL_ABI = UniV3PoolAbi.abi;
  private readonly ERC20_ABI = IERC20Abi.abi;

  /**
   * Constructor
   * @param chainKey - The blockchain to analyze (e.g., "base")
   */
  constructor(chainKey: string = "base") {
    this.chainKey = chainKey;
    const rpcUrl = this.getRpcUrlFromEnv(chainKey);
    this.provider = new JsonRpcProvider(rpcUrl);
  }

  private getRpcUrlFromEnv(chainKey: string): string {
    const envKey = `${chainKey.toUpperCase()}_RPC_URL`;
    const rpcUrl = process.env[envKey];
    
    if (!rpcUrl) {
      throw new Error(`RPC URL not found for chain: ${chainKey}. Please set ${envKey} in .env file`);
    }
    
    return rpcUrl;
  }

  /**
   * Analyze pool interactions for a specific address
   * @param targetAddress - The address to analyze
   * @param startBlock - Start block for analysis
   * @param endBlock - End block for analysis
   * @returns Array of significant pool interactions
   */
  async analyzeAddress(targetAddress: string, startBlock: number, endBlock: number): Promise<PoolInfo[]> {
    targetAddress = targetAddress.toLowerCase();
    console.log(`Analyzing address: ${targetAddress}`);
    
    this.startBlock = startBlock;
    this.endBlock = endBlock;
    console.log(`Scanning blocks ${this.startBlock} to ${this.endBlock}`);
    
    const logs: Log[] = [];
    let currentChunk = 0;
    let totalChunks = Math.ceil((this.endBlock - this.startBlock + 1) / BLOCKCHAIN_CONFIG.BLOCK_RANGE_SIZE);
    const maxLogsNeeded = 100;
    
    for (let chunkStart = this.startBlock; chunkStart <= this.endBlock && logs.length < maxLogsNeeded; chunkStart += BLOCKCHAIN_CONFIG.BLOCK_RANGE_SIZE) {
      currentChunk++;
      const chunkEnd = Math.min(chunkStart + BLOCKCHAIN_CONFIG.BLOCK_RANGE_SIZE - 1, this.endBlock);
      console.log(`Scanning chunk ${currentChunk}/${totalChunks}: blocks ${chunkStart}-${chunkEnd}`);
      
      try {
        const chunkLogs = await this.provider.getLogs({
          fromBlock: chunkStart,
          toBlock: chunkEnd,
          topics: [this.MINT_TOPIC0],
        });
        logs.push(...chunkLogs);
        console.log(`  Found ${chunkLogs.length} logs in this chunk, total: ${logs.length}`);
        
        // Early exit if we have enough logs
        if (logs.length >= maxLogsNeeded) {
          console.log(`✓ Collected ${logs.length} logs, stopping scan early to save time`);
          break;
        }
      } catch (err: any) {
        CommonUtils.logError(err, `PoolInteractionAnalyzer.analyzeAddress - blocks ${chunkStart}-${chunkEnd}`);
      }
    }
    
    // Map transaction hashes to pool addresses
    const txPoolMap = new Map<string, string>();
    for (const log of logs) {
      txPoolMap.set(log.transactionHash, log.address.toLowerCase());
    }
    
    const poolCountMap = new Map<string, number>();
    const txHashes = [...txPoolMap.keys()];
    console.log(`Processing ${txHashes.length} transactions in batches of ${BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE}`);
    
    let foundPool = false;
    for (let i = 0; i < txHashes.length && !foundPool; i += BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE) {
      const batch = txHashes.slice(i, i + BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE);
      console.log(`Processing batch ${Math.floor(i / BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE) + 1}/${Math.ceil(txHashes.length / BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE)}: ${i + 1}-${Math.min(i + BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE, txHashes.length)} of ${txHashes.length}`);
      const results = await Promise.allSettled(batch.map(hash => this.provider.getTransaction(hash)));

      let batchMatches = 0;
      for (let j = 0; j < batch.length; j++) {
        const result = results[j];
        if (result.status === "fulfilled" && result.value?.to) {
          const to = result.value.to.toLowerCase();
          if (to === targetAddress) {
            batchMatches++;
            const pool = txPoolMap.get(batch[j])!;
            poolCountMap.set(pool, (poolCountMap.get(pool) || 0) + 1);
            
            foundPool = true;
            console.log(`✓ Found ${batchMatches} pool interaction(s) in this batch, stopping early to save time`);
            break;
          }
        }
      }
      
      if (batchMatches === 0) {
        console.log(`  No matching transactions found in this batch`);
      }
    }
    
    // Get significant pools
    const sortedPools = [...poolCountMap.entries()].sort((a, b) => b[1] - a[1]);
    const totalInteractions = sortedPools.reduce((sum, [_, count]) => sum + count, 0);
    console.log(`Found ${totalInteractions} total interactions across ${sortedPools.length} pools`);
    
    if (totalInteractions === 0) return [];
    
    const poolInfos: PoolInfo[] = [];
    let cumulativePercentage = 0;
    
    for (const [poolAddress, count] of sortedPools) {
      const percentage = (count / totalInteractions) * 100;
      cumulativePercentage += percentage;
      
      try {
        const poolContract = new Contract(poolAddress, this.POOL_ABI, this.provider);
        
        // First get token addresses
        const [token0Addr, token1Addr] = await Promise.all([
          poolContract.token0(),
          poolContract.token1()
        ]);

        const token0 = new Contract(token0Addr, this.ERC20_ABI, this.provider);
        const token1 = new Contract(token1Addr, this.ERC20_ABI, this.provider);
        const [symbol0, symbol1, protocol] = await Promise.all([
          token0.symbol().catch(() => "UNKNOWN"),
          token1.symbol().catch(() => "UNKNOWN"),
          this.detectPoolProtocol(poolAddress)
        ]);

        poolInfos.push({
          poolAddress,
          token0Address: token0Addr,
          token1Address: token1Addr,
          symbol0, symbol1,
          interactionCount: count,
          percentage,
          protocol
        });
      } catch (e: any) {
        CommonUtils.logError(e, `PoolInteractionAnalyzer.analyzeAddress - ${poolAddress}`);
      }
      
      if (cumulativePercentage >= BLOCKCHAIN_CONFIG.POOL_THRESHOLD_PERCENTAGE) break;
    }
    
    return poolInfos;
  }
  
  /**
   * Extract target address from filename
   * @param filePath - Path to the file
   * @returns Extracted address
   */
  extractTargetAddressFromFilename(filePath: string): string {
    const fileName = path.basename(filePath, '.csv');
    const match = fileName.match(/^(0x[a-fA-F0-9]{40})/);
    if (match) {
      return match[1];
    }
    throw new Error(`Could not extract address from filename: ${fileName}`);
  }

  /**
   * Create a function that returns pool and token information for a transaction
   * @param poolInfos - Array of pool information objects
   * @returns Function that returns pool and token information
   */
  createPoolAndTokenInfoGetter(poolInfos: PoolInfo[]): (txHash: string) => Promise<PoolAndTokenInfo> {
    return async (txHash: string) => {
      // Use the most significant pool if available
      if (poolInfos.length > 0) {
        const mainPool = poolInfos[0];
        return {
          pool_address: mainPool.poolAddress,
          token0_address: mainPool.token0Address,
          token1_address: mainPool.token1Address,
          protocol: mainPool.protocol || 'Unknown'
        };
      } else {
        throw new Error(`No pool information found for transaction: ${txHash}`);
      }
    };
  }

  /**
   * Get statistics for pool information
   * @param poolInfos - Array of pool information objects
   * @returns Object with statistics
   */
  getPoolStatistics(poolInfos: PoolInfo[]): { totalPercentage: number } {
    let totalPercentage = 0;
    for (const pool of poolInfos) {
      totalPercentage += pool.percentage;
    }
    return { totalPercentage };
  }

  /**
   * Detect the protocol of a pool by checking its factory address
   * @param poolAddress - The address of the pool contract
   * @returns The protocol name (e.g., 'Aerodrome', 'UniswapV3') or 'Unknown'
   */
  async detectPoolProtocol(poolAddress: string): Promise<string> {
    try {
      const PROTOCOL_FACTORIES = {
        AERODROME: "0x5e7BB104d84c7CB9B682AaC2F3d509f5F406809A",
        UNISWAP_V3: "0x33128a8fC17869897dcE68Ed026d694621f6FDfD"
      };
      
      // Create a contract instance with the pool ABI
      const poolContract = new Contract(poolAddress, this.POOL_ABI, this.provider);
      
      const factoryAddress = await poolContract.factory();
      
      // Convert to lowercase for comparison
      const factoryAddressLower = factoryAddress.toLowerCase();
      
      // Check against known factory addresses
      if (factoryAddressLower === PROTOCOL_FACTORIES.AERODROME.toLowerCase()) {
        return 'Aerodrome';
      } else if (factoryAddressLower === PROTOCOL_FACTORIES.UNISWAP_V3.toLowerCase()) {
        return 'UniswapV3';
      }
      
      // Return Unknown if no match
      return 'Unknown';
    } catch (error) {
      CommonUtils.logError(error, `PoolInteractionAnalyzer.detectPoolProtocol - ${poolAddress}`);
      return 'Unknown';
    }
  }
}
