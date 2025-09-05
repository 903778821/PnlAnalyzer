import { ethers } from "ethers";
import Decimal from "decimal.js";
import { LiquidityPositionData, TokenAmounts, ADDRESSES, BLOCKCHAIN_CONFIG, EVENT_TOPICS } from './Constants';
import { CommonUtils, TokenDecimalsCache, BaseRpcProcessor } from './SharedUtils';

// Import ABIs
import UniV3PoolAbi from '../../artifacts/contracts/interfaces/IUniswapV3Pool.sol/IUniswapV3Pool.json';

export { LiquidityPositionData, TokenAmounts };

export class LiquidityExtractor extends BaseRpcProcessor {
  private poolAbi: any;
  private tokenCache: TokenDecimalsCache;
  
  // Constants - now using shared EVENT_TOPICS

  constructor(chainKey: string = 'base') {
    super(chainKey);
    this.poolAbi = UniV3PoolAbi.abi;
    this.tokenCache = TokenDecimalsCache.getInstance(chainKey);
  }

  /**
   * Extract both mint and burn amounts from a single transaction
   * This is specifically for add_remove_same_block events
   */
  async extractMintAndBurnAmountsFromTransaction(txHash: string): Promise<{
    mintAmounts: TokenAmounts;
    burnAmounts: TokenAmounts;
  }> {
    try {
      const receipt = await this.provider.getTransactionReceipt(txHash);
      
      if (!receipt) {
        console.error(`Receipt not found for tx ${txHash}`);
        return {
          mintAmounts: { amount0: "0", amount1: "0" },
          burnAmounts: { amount0: "0", amount1: "0" }
        };
      }
      
      let mintAmount0 = "0";
      let mintAmount1 = "0";
      let burnAmount0 = "0";
      let burnAmount1 = "0";
      
      // Process each log in the transaction
      for (const log of receipt.logs) {
        try {
          const iface = new ethers.Interface(this.poolAbi);
          const parsedLog = iface.parseLog({
            topics: log.topics,
            data: log.data
          });
          
          if (parsedLog) {
            // Handle Mint events (add liquidity)
            if (parsedLog.name === 'Mint') {
              const eventAmount0 = parsedLog.args.amount0;
              const eventAmount1 = parsedLog.args.amount1;
              
              if (eventAmount0 && eventAmount0 !== 0n) {
                mintAmount0 = eventAmount0.toString();
              }
              
              if (eventAmount1 && eventAmount1 !== 0n) {
                mintAmount1 = eventAmount1.toString();
              }
            }
            // Handle Burn events (remove liquidity)
            else if (parsedLog.name === 'Burn') {
              const eventAmount0 = parsedLog.args.amount0;
              const eventAmount1 = parsedLog.args.amount1;
              
              if (eventAmount0 && eventAmount0 !== 0n) {
                burnAmount0 = eventAmount0.toString();
              }
              
              if (eventAmount1 && eventAmount1 !== 0n) {
                burnAmount1 = eventAmount1.toString();
              }
            }
          }
        } catch (parseErr) {
          // Skip logs that can't be parsed
          continue;
        }
      }
      
      return {
        mintAmounts: { amount0: mintAmount0, amount1: mintAmount1 },
        burnAmounts: { amount0: burnAmount0, amount1: burnAmount1 }
      };
      
    } catch (error) {
      CommonUtils.logError(error, `LiquidityExtractor.extractMintAndBurnAmountsFromTransaction - ${txHash}`);
      console.error(`Error extracting mint and burn amounts for ${txHash}:`, error);
      return {
        mintAmounts: { amount0: "0", amount1: "0" },
        burnAmounts: { amount0: "0", amount1: "0" }
      };
    }
  }

  /**
   * Extract token amounts from a single transaction's mint/burn events
   */
  async extractTokenAmountsFromTransaction(txHash: string): Promise<TokenAmounts> {
    try {
      const receipt = await this.provider.getTransactionReceipt(txHash);
      
      if (!receipt) {
        console.error(`Receipt not found for tx ${txHash}`);
        return { amount0: "0", amount1: "0" };
      }
      
      let amount0 = "0";
      let amount1 = "0";
      
      // Process each log in the transaction
      for (const log of receipt.logs) {
        try {
          const iface = new ethers.Interface(this.poolAbi);
          const parsedLog = iface.parseLog(log);
          
          if (parsedLog) {
            // Extract from Mint events
            if (parsedLog.name === "Mint") {
              if (parsedLog.args.length >= 7) {
                const eventAmount0 = parsedLog.args[5];
                const eventAmount1 = parsedLog.args[6];
                
                if (eventAmount0 && eventAmount0 !== 0n) {
                  amount0 = eventAmount0.toString();
                }
                
                if (eventAmount1 && eventAmount1 !== 0n) {
                  amount1 = eventAmount1.toString();
                }
              }
            }
            
            // Extract from Burn events
            if (parsedLog.name === "Burn") {
              if (parsedLog.args.length >= 6) {
                const eventAmount0 = parsedLog.args[4];
                const eventAmount1 = parsedLog.args[5];
                
                if (eventAmount0 && eventAmount0 !== 0n) {
                  amount0 = eventAmount0.toString();
                }
                
                if (eventAmount1 && eventAmount1 !== 0n) {
                  amount1 = eventAmount1.toString();
                }
              }
            }
          }
        } catch (parseErr) {
          // Skip logs that can't be parsed
          continue;
        }
      }
      
      return { amount0, amount1 };
      
    } catch (error) {
      CommonUtils.logError(error, `LiquidityExtractor.extractTokenAmountsFromTransaction - ${txHash}`);
      console.error(`Error extracting token amounts for ${txHash}:`, error);
      return { amount0: "0", amount1: "0" };
    }
  }

  /**
   * Extract AERO token transfers from a single transaction
   */
  async extractAeroAmountFromTransaction(txHash: string): Promise<string> {
    try {
      const receipt = await this.provider.getTransactionReceipt(txHash);
      
      if (!receipt) {
        console.error(`Receipt not found for tx ${txHash}`);
        return "0";
      }
      
      let totalAeroAmount = BigInt(0);
      
      // Process each log in the transaction
      for (const log of receipt.logs) {
        try {
          // Check if this log is from the AERO token contract and is a Transfer event
          if (
            log.address.toLowerCase() === ADDRESSES.AERO.toLowerCase() && 
            log.topics[0] === EVENT_TOPICS.TRANSFER
          ) {
            // Parse the Transfer event data
            const value = BigInt(log.data);
            totalAeroAmount += value;
          }
        } catch (err) {
          // Skip logs that can't be parsed
          continue;
        }
      }
      
      return totalAeroAmount > 0n ? totalAeroAmount.toString() : "0";
      
    } catch (error) {
      CommonUtils.logError(error, `LiquidityExtractor.extractAeroAmountFromTransaction - ${txHash}`);
      console.error(`Error extracting AERO amount for ${txHash}:`, error);
      return "0";
    }
  }

  /**
   * Get token decimals from contract
   */
  async getTokenDecimals(tokenAddress: string): Promise<number> {
    return await this.tokenCache.getTokenDecimals(tokenAddress);
  }

  /**
   * Extract liquidity position data for a single transaction
   */
  async extractLiquidityPositionData(
    txHash: string,
    eventType: string,
    token0Address: string,
    token1Address: string
  ): Promise<LiquidityPositionData> {
    // Initialize result with default values
    const result: LiquidityPositionData = {
      add_amount_token0: "0",
      add_amount_token1: "0",
      remove_amount_token0: "0",
      remove_amount_token1: "0",
      receive_amount_aero: "0"
    };

    try {
      // Get token decimals
      const token0Decimals = await this.getTokenDecimals(token0Address);
      const token1Decimals = await this.getTokenDecimals(token1Address);
      const aeroDecimals = await this.getTokenDecimals(ADDRESSES.AERO);
      
      // For add_remove_same_block, we need to extract both add and remove amounts
      if (eventType === "add_remove_same_block") {
        // Extract both mint and burn amounts from the transaction
        const { mintAmounts, burnAmounts } = await this.extractMintAndBurnAmountsFromTransaction(txHash);
        
        // Set add amounts from mint events
        if (mintAmounts.amount0 !== "0" || mintAmounts.amount1 !== "0") {
          const amount0Decimal = new Decimal(mintAmounts.amount0).div(new Decimal(10).pow(token0Decimals));
          const amount1Decimal = new Decimal(mintAmounts.amount1).div(new Decimal(10).pow(token1Decimals));
          
          result.add_amount_token0 = amount0Decimal.toString();
          result.add_amount_token1 = amount1Decimal.toString();
        }
        
        // Set remove amounts from burn events
        if (burnAmounts.amount0 !== "0" || burnAmounts.amount1 !== "0") {
          const amount0Decimal = new Decimal(burnAmounts.amount0).div(new Decimal(10).pow(token0Decimals));
          const amount1Decimal = new Decimal(burnAmounts.amount1).div(new Decimal(10).pow(token1Decimals));
          
          result.remove_amount_token0 = amount0Decimal.toString();
          result.remove_amount_token1 = amount1Decimal.toString();
        }
      }
      // Extract token amounts for regular add events
      else if (eventType === "add") {
        const tokenAmounts = await this.extractTokenAmountsFromTransaction(txHash);
        
        if (tokenAmounts.amount0 !== "0" || tokenAmounts.amount1 !== "0") {
          // Convert from raw amounts to decimal amounts
          const amount0Decimal = new Decimal(tokenAmounts.amount0).div(new Decimal(10).pow(token0Decimals));
          const amount1Decimal = new Decimal(tokenAmounts.amount1).div(new Decimal(10).pow(token1Decimals));
          
          result.add_amount_token0 = amount0Decimal.toString();
          result.add_amount_token1 = amount1Decimal.toString();
        }
      }
      // Extract token amounts for regular remove events
      else if (eventType === "remove") {
        const tokenAmounts = await this.extractTokenAmountsFromTransaction(txHash);
        
        if (tokenAmounts.amount0 !== "0" || tokenAmounts.amount1 !== "0") {
          // Convert from raw amounts to decimal amounts
          const amount0Decimal = new Decimal(tokenAmounts.amount0).div(new Decimal(10).pow(token0Decimals));
          const amount1Decimal = new Decimal(tokenAmounts.amount1).div(new Decimal(10).pow(token1Decimals));
          
          result.remove_amount_token0 = amount0Decimal.toString();
          result.remove_amount_token1 = amount1Decimal.toString();
        }
      }

      // Extract AERO amount for remove events
      if (eventType === "remove" || eventType === "add_remove_same_block") {
        const aeroAmount = await this.extractAeroAmountFromTransaction(txHash);
        // Format with correct decimals and clean up any whitespace/newlines
        const formattedAmount = ethers.formatUnits(aeroAmount, aeroDecimals);
        result.receive_amount_aero = formattedAmount.replace(/[\r\n\t]/g, '').trim();
      }

      return result;
      
    } catch (error) {
      console.error(`Error extracting liquidity position data for ${txHash}:`, error);
      return result;
    }
  }

  /**
   * Process multiple transactions in batches
   */
  async processTransactionsBatch(
    transactions: Array<{txHash: string, eventType: string, token0Address: string, token1Address: string}>,
    batchSize: number = BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE
  ): Promise<Map<string, LiquidityPositionData>> {
    const resultMap = new Map<string, LiquidityPositionData>();
    
    console.log(`Processing ${transactions.length} transactions in batches of ${batchSize}...`);
    
    const processor = async (tx: {txHash: string, eventType: string, token0Address: string, token1Address: string}) => {
      const liquidityData = await this.extractLiquidityPositionData(tx.txHash, tx.eventType, tx.token0Address, tx.token1Address);
      return { txHash: tx.txHash, liquidityData };
    };
    
    const results = await CommonUtils.processBatch(transactions, processor, batchSize);
    
    for (const result of results) {
      if (result) {
        resultMap.set(result.txHash, result.liquidityData);
      }
    }
    
    return resultMap;
  }



  /**
   * Get statistics about extracted data
   */
  getStatistics(dataMap: Map<string, LiquidityPositionData>): {
    totalTransactions: number;
    withToken0: number;
    withToken1: number;
    withAero: number;
  } {
    let withToken0 = 0;
    let withToken1 = 0;
    let withAero = 0;
    
    for (const data of dataMap.values()) {
      if (data.add_amount_token0 !== "0" || data.remove_amount_token0 !== "0") withToken0++;
      if (data.add_amount_token1 !== "0" || data.remove_amount_token1 !== "0") withToken1++;
      if (data.receive_amount_aero !== "0") withAero++;
    }
    
    return {
      totalTransactions: dataMap.size,
      withToken0,
      withToken1,
      withAero
    };
  }
}