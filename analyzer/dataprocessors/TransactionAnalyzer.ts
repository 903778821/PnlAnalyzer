import { TransactionData, PoolAndTokenInfo, BLOCKCHAIN_CONFIG } from './Constants';
import { CommonUtils, TokenDecimalsCache, BaseRpcProcessor } from './SharedUtils';

export class TransactionAnalyzer extends BaseRpcProcessor {
  private tokenCache: TokenDecimalsCache;

  constructor(chainKey: string = 'base') {
    super(chainKey);
    this.tokenCache = TokenDecimalsCache.getInstance(chainKey);
  }

  /**
   * Public method to get token balance for a specific address and block
   * Used for selective wallet amount fetching
   */
  async getTokenBalance(tokenAddress: string, walletAddress: string, blockNumber: number): Promise<number> {
    return await this.tokenCache.getTokenBalance(tokenAddress, walletAddress, blockNumber);
  }

  


  async processTransactionsBatch(
    txHashes: string[],
    walletAddress: string,
    getPoolAndTokenInfo: (txHash: string) => Promise<PoolAndTokenInfo>,
    batchSize: number = BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE
  ): Promise<TransactionData[]> {
    // Reset RPS counters for this batch
    this.resetMetrics();
    
    const processor = async (hash: string): Promise<TransactionData | null> => {
      try {
        // Get basic transaction info
        const txInfo = await this.getTransactionInfo(hash);
        
        // Get pool and token info
        const poolInfo = await getPoolAndTokenInfo(hash);
        
        // Get wallet balances at transaction block

        // const wallet_amount_token0 = await this.tokenCache.getTokenBalance(poolInfo.token0_address, walletAddress, txInfo.blockNumber);
        // const wallet_amount_token1 = await this.tokenCache.getTokenBalance(poolInfo.token1_address, walletAddress, txInfo.blockNumber);
        const wallet_amount_token0 = 0; // Placeholder value
        const wallet_amount_token1 = 0; // Placeholder value

        // const eth_balance = await this.getEthBalance(walletAddress, txInfo.blockNumber);
        const eth_balance = 0; // Placeholder value
        const tx_fee_eth = await this.getTransactionFee(hash);
        
        return {
          tx_hash: hash,
          block_number: txInfo.blockNumber,
          timestamp: txInfo.timestamp,
          from_address: txInfo.from,
          to_address: txInfo.to,
          pool_address: poolInfo.pool_address,
          protocol: poolInfo.protocol || 'Unknown', // Add protocol field from poolInfo
          token0_address: poolInfo.token0_address,
          token1_address: poolInfo.token1_address,
          wallet_amount_token0,
          wallet_amount_token1,
          eth_balance,
          tx_fee_eth
        };
      } catch (error) {
        CommonUtils.logError(error, `TransactionAnalyzer.processTransactionsBatch - ${hash}`);
        console.error(`Error processing transaction ${hash}:`, error);
        return null;
      }
    };
    
    const results = await CommonUtils.processBatch(txHashes, processor, batchSize);
    
    console.log(`Successfully processed ${results.length} transactions`);
    
    return results;
  }
}