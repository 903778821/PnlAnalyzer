import { ethers } from 'ethers';
import { BaseRpcProcessor, CommonUtils, TokenDecimalsCache } from './SharedUtils';
import { EVENT_TOPICS, TokenInfo, SwapResult, BaseTransactionData, EnhancedTransactionData } from './Constants';

export class SwapAnalyzer extends BaseRpcProcessor {
  private tokenCache: TokenDecimalsCache;

  constructor(chainKey: string = 'base') {
    super(chainKey);
    this.tokenCache = TokenDecimalsCache.getInstance(chainKey);
  }

  async getTokenInfo(tokenAddress: string): Promise<TokenInfo> {
    try {
      const decimals = await this.tokenCache.getTokenDecimals(tokenAddress);
      return {
        address: tokenAddress,
        decimals
      };
    } catch (error) {
      console.warn(`Failed to get token info for ${tokenAddress}:`, error);
      return {
        address: tokenAddress,
        decimals: 18
      };
    }
  }

  async parseSwapTransaction(txHash: string, userAddress: string): Promise<SwapResult | null> {
    try {
      console.log(`Parsing transaction: ${txHash}`);
      
      // Get transaction receipt using inherited provider
      const receipt = await this.provider.getTransactionReceipt(txHash);
      this.requestCount++;

      if (!receipt) {
        throw new Error('Transaction not found');
      }

      return await this.parseTransferBasedSwap(receipt, userAddress, txHash);

    } catch (error) {
      CommonUtils.logError(error, `SwapAnalyzer.parseSwapTransaction - ${txHash}`);
      console.error(`Error parsing swap transaction ${txHash}:`, error);
      return null;
    }
  }

  private async parseTransferBasedSwap(receipt: ethers.TransactionReceipt, userAddress: string, txHash: string): Promise<SwapResult | null> {
    const transfers: Array<{
      token: string;
      from: string;
      to: string;
      amount: bigint;
    }> = [];

    // Collect all transfer events using constant from Constants.ts
    for (const log of receipt.logs) {
      if (log.topics[0] === EVENT_TOPICS.TRANSFER && log.topics.length === 3) {
        try {
          const from = ethers.getAddress('0x' + log.topics[1].slice(26));
          const to = ethers.getAddress('0x' + log.topics[2].slice(26));
          const amount = BigInt(log.data);
          
          transfers.push({
            token: log.address,
            from,
            to,
            amount
          });
        } catch (error) {
          // Skip invalid transfers
        }
      }
    }
    
    // Normalize user address for comparison
    const normalizedUserAddress = userAddress.toLowerCase();
    
    // Find transfers where user address is in topics[1] (from) or topics[2] (to)
    let tokenOut: TokenInfo | null = null;
    let tokenIn: TokenInfo | null = null;
    let amountOut = '0';
    let amountIn = '0';
    
    for (const transfer of transfers) {
      // If user address is in topics[1] (from), this is the token being sold
      if (transfer.from.toLowerCase() === normalizedUserAddress) {
        tokenOut = await this.getTokenInfo(transfer.token);
        amountOut = ethers.formatUnits(transfer.amount, tokenOut.decimals);
      }
      
      // If user address is in topics[2] (to), this is the token being received
      if (transfer.to.toLowerCase() === normalizedUserAddress) {
        tokenIn = await this.getTokenInfo(transfer.token);
        amountIn = ethers.formatUnits(transfer.amount, tokenIn.decimals);
      }
    }
    
    // If we found both tokens, return the swap result
    if (tokenOut && tokenIn) {
      return {
        txHash,
        userAddress,
        tokenIn: tokenOut, // What user sold
        tokenOut: tokenIn, // What user received
        amountIn: amountOut, // Amount sold
        amountOut: amountIn // Amount received
      };
    }

    return null;
  }


}
