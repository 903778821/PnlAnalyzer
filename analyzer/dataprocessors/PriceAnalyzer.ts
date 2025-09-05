import * as fs from 'fs';
import * as path from 'path';
import { ethers } from 'ethers';
import Decimal from 'decimal.js';
import { ADDRESSES, BLOCKCHAIN_CONFIG } from './Constants';
import { BaseRpcProcessor, TokenDecimalsCache, CommonUtils } from './SharedUtils';

// Import ABIs
import ERC20ABI from '../../artifacts/contracts/interfaces/IERC20.sol/IERC20.json';

/**
 * Pool type enum
 */
enum PoolType {
  V3Style = 'V3Style',
  V2Style = 'V2Style'
}

// Get token addresses from shared constants
const AERO_ADDRESS = ADDRESSES.AERO;
const USDC_ADDRESS = ADDRESSES.USDC;

// Stablecoin addresses for price reference
const STABLECOIN_ADDRESSES = [
  USDC_ADDRESS, // USDC
];

// Reference token for price calculations (WETH)
const REFERENCE_TOKEN_ADDRESSES = [
  ADDRESSES.WETH  // WETH on Base
];

const DEFAULT_REFERENCE_POOL = '0xb2cc224c1c9feE385f8ad6a55b4d94E92359DC59';

const AERO_POOL_ADDRESS = '0x6cDcb1C4A4D1C3C6d054b27AC5B77e89eAFb971d';

/**
 * Block token price analyzer class
 * Used to get token prices for each block within a specified block range
 */
export class PriceAnalyzer extends BaseRpcProcessor {
  private poolTypeCache: Map<string, PoolType> = new Map();

  /**
   * Constructor
   * @param chainKey Chain key (defaults to 'base')
   */
  constructor(chainKey: string = 'base') {
    super(chainKey);
  }
  
  /**
   * Detect pool type
   * @param poolAddress Pool contract address
   * @param blockNumber Block number
   * @returns Pool type
   */
  private async detectPoolType(poolAddress: string, blockNumber: number): Promise<PoolType> {
    // Check cache
    if (this.poolTypeCache.has(poolAddress)) {
      return this.poolTypeCache.get(poolAddress)!;
    }
    
    try {
      // Try to detect V3-style pool (has slot0 function)
      const v3Interface = new ethers.Interface([
        'function slot0() external view returns (uint160, int24, uint16, uint16, uint16, bool)'
      ]);
      
      const slot0Data = v3Interface.encodeFunctionData('slot0');
      await this.provider.call({
        to: poolAddress,
        data: slot0Data,
        blockTag: blockNumber
      });
      
      // If no error, it's a V3-style pool
      this.poolTypeCache.set(poolAddress, PoolType.V3Style);
      return PoolType.V3Style;
    } catch (error) {
      CommonUtils.logError(error, `PriceAnalyzer.detectPoolType - V3 detection for ${poolAddress}`);
      try {
        const v2Interface = new ethers.Interface([
          'function getReserves() external view returns (uint112, uint112, uint32)'
        ]);
        
        const reservesData = v2Interface.encodeFunctionData('getReserves');
        await this.provider.call({
          to: poolAddress,
          data: reservesData,
          blockTag: blockNumber
        });
        
        // If no error, it's a V2-style pool
        this.poolTypeCache.set(poolAddress, PoolType.V2Style);
        return PoolType.V2Style;
      } catch (v2Error) {
        CommonUtils.logError(v2Error, `PriceAnalyzer.detectPoolType - V2 detection for ${poolAddress}`);
        // Default to standard pool type
        this.poolTypeCache.set(poolAddress, PoolType.V3Style);
        return PoolType.V3Style;
      }
    }
  }

  /**
   * Interpolate missing prices from adjacent blocks
   * @param prices Object containing prices for blocks that were successfully fetched
   * @param missingBlocks Array of block numbers that need interpolation
   */
  private interpolateMissingPrices(
    prices: Record<number, {
      price: number, 
      price_token0: number, 
      price_token1: number,
      token0: string,
      token1: string,
      token0Symbol: string,
      token1Symbol: string,
      poolType: PoolType
    }>,
    missingBlocks: number[]
  ): void {
    // Sort blocks for easier processing
    const availableBlocks = Object.keys(prices).map(Number).sort((a, b) => a - b);
    if (availableBlocks.length === 0) {
      console.error('Cannot interpolate prices: no valid price data available');
      return;
    }
    
    // Process each missing block
    for (const missingBlock of missingBlocks) {
      // Find closest blocks before and after
      let prevBlock = -1;
      let nextBlock = -1;
      
      for (const block of availableBlocks) {
        if (block < missingBlock) {
          prevBlock = block;
        } else if (block > missingBlock) {
          nextBlock = block;
          break;
        }
      }
      
      if (prevBlock !== -1 && nextBlock !== -1) {
        const prevPrice = prices[prevBlock];
        const nextPrice = prices[nextBlock];
        
        // Linear interpolation
        const ratio = (missingBlock - prevBlock) / (nextBlock - prevBlock);
        
        prices[missingBlock] = {
          ...prevPrice,
          price: prevPrice.price + (nextPrice.price - prevPrice.price) * ratio,
          price_token0: prevPrice.price_token0 + (nextPrice.price_token0 - prevPrice.price_token0) * ratio,
          price_token1: prevPrice.price_token1 + (nextPrice.price_token1 - prevPrice.price_token1) * ratio
        };
        
        console.log(`Interpolated price for block ${missingBlock} between blocks ${prevBlock} and ${nextBlock}`);
      }
      // Case 2: Only blocks before - use latest available
      else if (prevBlock !== -1) {
        prices[missingBlock] = { ...prices[prevBlock] };
        console.log(`Using previous block ${prevBlock} price for block ${missingBlock}`);
      }
      else if (nextBlock !== -1) {
        prices[missingBlock] = { ...prices[nextBlock] };
        console.log(`Using next block ${nextBlock} price for block ${missingBlock}`);
      }
      else {
        console.error(`Cannot interpolate price for block ${missingBlock}: no reference blocks available`);
      }
    }
  }

  /**
   * Get token information (symbol and decimals)
   */
  private async getTokenInfo(address: string): Promise<{symbol: string, decimals: number}> {
    // Use shared TokenDecimalsCache
    const decimalsCache = TokenDecimalsCache.getInstance();
    const decimals = await decimalsCache.getTokenDecimals(address);
    
    // Get symbol from contract
    const token = new ethers.Contract(address, ERC20ABI.abi, this.provider);
    const symbol = await token.symbol();
    
    return { symbol, decimals };
  }

  /**
   * Convert sqrtPriceX96 to actual price
   */
  private sqrtPriceX96ToPrice(
    sqrtPriceX96: bigint | string,
    token0Decimals: number,
    token1Decimals: number
  ): number {
    const sqrtPrice = new Decimal(sqrtPriceX96.toString());
    const numerator = sqrtPrice.mul(sqrtPrice);
    const denominator = new Decimal(2).pow(192);
    const rawPrice = numerator.div(denominator);

    const decimalAdjustment = new Decimal(10).pow(token0Decimals - token1Decimals);
    return rawPrice.mul(decimalAdjustment).toNumber();
  }

  /**
   * Get pool price for a specific block
   * @param poolAddress Pool contract address
   * @param blockNumber Block number
   * @param wethPriceInUsdc Optional WETH price in USDC for reference calculation
   * @returns Price data including token0 and token1 prices in USD
   */
  async getPoolPrice(poolAddress: string, blockNumber: number, wethPriceInUsdc?: number): Promise<{ 
    price: number, 
    price_token0: number, 
    price_token1: number, 
    token0: string, 
    token1: string, 
    token0Symbol: string, 
    token1Symbol: string, 
    poolType: PoolType 
  }> {
    try {
      const poolType = await this.detectPoolType(poolAddress, blockNumber);
      
      // Common interface for all pool types
      const tokenInterface = new ethers.Interface([
        'function token0() external view returns (address)',
        'function token1() external view returns (address)'
      ]);
      
      // Get token addresses
      const token0Data = tokenInterface.encodeFunctionData('token0');
      const token0Result = await this.provider.call({
        to: poolAddress,
        data: token0Data,
        blockTag: blockNumber
      });
      const token0Address = tokenInterface.decodeFunctionResult('token0', token0Result)[0];
      
      const token1Data = tokenInterface.encodeFunctionData('token1');
      const token1Result = await this.provider.call({
        to: poolAddress,
        data: token1Data,
        blockTag: blockNumber
      });
      const token1Address = tokenInterface.decodeFunctionResult('token1', token1Result)[0];
      
      // Get token information
      const token0Info = await this.getTokenInfo(token0Address);
      const token1Info = await this.getTokenInfo(token1Address);
      
      let price = 0;
      
      // Calculate price based on pool type
      if (poolType === PoolType.V2Style) {
        // V2-style pools use getReserves
        const v2Interface = new ethers.Interface([
          'function getReserves() external view returns (uint256, uint256, uint256)'
        ]);
        
        const reservesData = v2Interface.encodeFunctionData('getReserves');
        const reservesResult = await this.provider.call({
          to: poolAddress,
          data: reservesData,
          blockTag: blockNumber
        });
        
        const [reserve0, reserve1] = v2Interface.decodeFunctionResult('getReserves', reservesResult);
        
        // Convert to decimals with proper decimal places
        const amount0 = new Decimal(reserve0.toString()).div(new Decimal(10).pow(token0Info.decimals));
        const amount1 = new Decimal(reserve1.toString()).div(new Decimal(10).pow(token1Info.decimals));
        
        // Calculate price (token1 per token0)
        price = amount1.div(amount0).toNumber();
      } else {
        // V3-style pools use sqrtPriceX96
        const v3Interface = new ethers.Interface([
          'function slot0() external view returns (uint160, int24, uint16, uint16, uint16, bool)'
        ]);
        
        const slot0Data = v3Interface.encodeFunctionData('slot0');
        const slot0Result = await this.provider.call({
          to: poolAddress,
          data: slot0Data,
          blockTag: blockNumber
        });
        
        const slot0Decoded = v3Interface.decodeFunctionResult('slot0', slot0Result);
        const sqrtPriceX96 = slot0Decoded[0];
        
        // Convert price (token1 per token0)
        price = this.sqrtPriceX96ToPrice(sqrtPriceX96, token0Info.decimals, token1Info.decimals);
      }
      
      // Check token types
      const token0IsUsdc = STABLECOIN_ADDRESSES.includes(token0Address.toLowerCase());
      const token1IsUsdc = STABLECOIN_ADDRESSES.includes(token1Address.toLowerCase());
      const token0IsWeth = REFERENCE_TOKEN_ADDRESSES.includes(token0Address.toLowerCase());
      const token1IsWeth = REFERENCE_TOKEN_ADDRESSES.includes(token1Address.toLowerCase());
      
      let price_token0 = 0;
      let price_token1 = 0;
      
      if (token0IsUsdc) {
        price_token0 = 1;
        price_token1 = 1 / price;
      } else if (token1IsUsdc) {
        price_token0 = price;
        price_token1 = 1;
      } else if (token0IsWeth && wethPriceInUsdc) {
        // token0 is WETH, calculate prices
        price_token0 = wethPriceInUsdc;
        price_token1 = wethPriceInUsdc / price;
      } else if (token1IsWeth && wethPriceInUsdc) {
        // token1 is WETH, calculate prices
        price_token1 = wethPriceInUsdc;
        price_token0 = price * wethPriceInUsdc;
      } else {
        // Default case - use raw price ratios
        price_token0 = price;
        price_token1 = 1;
      }
      
      return {
        price,
        price_token0,
        price_token1,
        token0: token0Address,
        token1: token1Address,
        token0Symbol: token0Info.symbol,
        token1Symbol: token1Info.symbol,
        poolType
      };  
    } catch (error) {
      throw error;
    }
  }

  /**
   * Get pool prices within a block range
   * @param poolAddress Pool contract address
   * @param startBlock Starting block
   * @param endBlock Ending block
   * @param interval Block interval, defaults to 1
   * @param referencePoolAddress Optional reference pool address for price calculation
   * @param specificBlocks Optional array of specific blocks to fetch (if provided, only these blocks will be fetched)
   * @returns Mapping of block numbers to price data
   */
  async getBlockRangePoolPrices(
    poolAddress: string, 
    startBlock: number, 
    endBlock: number, 
    interval: number = 1,
    referencePoolAddress?: string,
    specificBlocks?: number[]
  ): Promise<{[block: number]: { 
    price: number, 
    price_token0: number, 
    price_token1: number, 
    token0: string, 
    token1: string, 
    token0Symbol: string, 
    token1Symbol: string, 
    poolType: PoolType 
  }}> {
    const prices: {[block: number]: { 
      price: number, 
      price_token0: number, 
      price_token1: number, 
      token0: string, 
      token1: string, 
      token0Symbol: string, 
      token1Symbol: string, 
      poolType: PoolType 
    }} = {};
  
    const blocks = specificBlocks || [];
  
    if (!specificBlocks || specificBlocks.length === 0) {
      for (let block = startBlock; block <= endBlock; block += interval) {
        blocks.push(block);
      }
    }
    
    // Get WETH price if reference pool is provided
    let wethPriceInUsdc = 0;
    if (referencePoolAddress) {
      try {
        const refPrice = await this.getPoolPrice(referencePoolAddress, endBlock);
        const refToken0IsUsdc = STABLECOIN_ADDRESSES.includes(refPrice.token0.toLowerCase());
        const refToken1IsUsdc = STABLECOIN_ADDRESSES.includes(refPrice.token1.toLowerCase());
        
        if (refToken0IsUsdc) {
          wethPriceInUsdc = 1 / refPrice.price;
        } else if (refToken1IsUsdc) {
          wethPriceInUsdc = refPrice.price;
        }
      } catch (error) {
        console.error('Failed to get reference price:', error);
      }
    }
    
    // Batch process blocks with retry mechanism
    const BATCH_SIZE = BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE;
    const MAX_RETRIES = 3;
    
    for (let i = 0; i < blocks.length; i += BATCH_SIZE) {
      const batch = blocks.slice(i, i + BATCH_SIZE);
      
      // First pass - try to get prices for all blocks
      const batchPromises = batch.map(async (block) => {
        try {
          const priceData = await this.getPoolPrice(poolAddress, block, wethPriceInUsdc);
          return { block, priceData, success: true };
        } catch (error) {
          console.warn(`Failed to get price for block ${block}, pool ${poolAddress} - will retry`);
          return { block, priceData: null, success: false, error };
        }
      });
      
      const batchResults = await Promise.all(batchPromises);
      
      // Store successful results
      batchResults.forEach(result => {
        if (result.success && result.priceData) {
          prices[result.block] = result.priceData;
        }
      });
      
      // Retry failed blocks with exponential backoff
      const failedBlocks = batchResults.filter(r => !r.success).map(r => r.block);
      
      if (failedBlocks.length > 0) {
        console.log(`Retrying price fetch for ${failedBlocks.length} blocks`);
        
        for (let retry = 0; retry < MAX_RETRIES && failedBlocks.length > 0; retry++) {
          // Add delay with exponential backoff
          await new Promise(resolve => setTimeout(resolve, BLOCKCHAIN_CONFIG.DEFAULT_DELAY_MS * Math.pow(2, retry)));
          
          // Try again for failed blocks
          const retryPromises = failedBlocks.map(async (block) => {
            try {
              const priceData = await this.getPoolPrice(poolAddress, block, wethPriceInUsdc);
              return { block, priceData, success: true };
            } catch (error) {
              return { block, priceData: null, success: false };
            }
          });
          
          const retryResults = await Promise.all(retryPromises);
          
          // Update prices with successful retries
          retryResults.forEach(result => {
            if (result.success && result.priceData) {
              prices[result.block] = result.priceData;
              // Remove from failed blocks list
              const index = failedBlocks.indexOf(result.block);
              if (index > -1) failedBlocks.splice(index, 1);
            }
          });
          
          if (failedBlocks.length === 0) break;
        }
        
        if (failedBlocks.length > 0) {
          console.warn(`Still failed to get prices for ${failedBlocks.length} blocks after retries, attempting interpolation`);
          this.interpolateMissingPrices(prices, failedBlocks);
        }
      }
      
      if (i + BATCH_SIZE < blocks.length) {
        await new Promise(resolve => setTimeout(resolve, BLOCKCHAIN_CONFIG.DEFAULT_DELAY_MS));
      }
    }
    
    return prices;
  }



  /**
   * Calculate prices using a reference pool
   * @param prices Original price data
   * @param referencePoolAddress Reference pool address (should contain USDC)
   * @param blockNumber Block number to use for reference price
   * @returns Updated price data with USDC base prices
   */
  async calculatePricesWithReference(
    prices: {[block: number]: { 
      price: number, 
      price_token0: number, 
      price_token1: number, 
      token0: string, 
      token1: string, 
      token0Symbol: string, 
      token1Symbol: string, 
      poolType: PoolType 
    }},
    referencePoolAddress: string,
    blockNumber: number
  ): Promise<{[block: number]: { 
    price: number, 
    price_token0: number, 
    price_token1: number, 
    token0: string, 
    token1: string, 
    token0Symbol: string, 
    token1Symbol: string, 
    poolType: PoolType 
  }}> {
    // Get WETH price from reference pool (WETH/USDC)
    const refPrice = await this.getPoolPrice(referencePoolAddress, blockNumber);
    
    // Determine WETH price in USDC
    let wethPriceInUsdc = 0;
    const refToken0IsUsdc = STABLECOIN_ADDRESSES.includes(refPrice.token0.toLowerCase());
    const refToken1IsUsdc = STABLECOIN_ADDRESSES.includes(refPrice.token1.toLowerCase());
    
    if (refToken0IsUsdc) {
      // token0 is USDC, token1 is WETH
      wethPriceInUsdc = 1 / refPrice.price;
    } else if (refToken1IsUsdc) {
      // token1 is USDC, token0 is WETH  
      wethPriceInUsdc = refPrice.price;
    } else {
      throw new Error('Reference pool must contain USDC');
    }
    
    // Clone prices object
    const updatedPrices = JSON.parse(JSON.stringify(prices));
    
    // Update prices for each block
    for (const block of Object.keys(updatedPrices).map(Number)) {
      const priceData = updatedPrices[block];
      
      // Skip if already calculated
      if (priceData.price_token0 !== -1 && priceData.price_token1 !== -1) {
        continue;
      }
      
      const token0IsWeth = REFERENCE_TOKEN_ADDRESSES.includes(priceData.token0.toLowerCase());
      const token1IsWeth = REFERENCE_TOKEN_ADDRESSES.includes(priceData.token1.toLowerCase());
      
      if (token0IsWeth) {
        // token0 is WETH
        priceData.price_token0 = wethPriceInUsdc;
        priceData.price_token1 = wethPriceInUsdc / priceData.price;
      } else if (token1IsWeth) {
        // token1 is WETH
        priceData.price_token1 = wethPriceInUsdc;
        priceData.price_token0 = priceData.price * wethPriceInUsdc;
      } else {
        // Neither token is WETH or USDC, set default values
        priceData.price_token0 = priceData.price;
        priceData.price_token1 = 1;
      }
    }
    
    return updatedPrices;
  }

  /**
   * Get default reference pool address
   */
  static getDefaultReferencePool(): string {
    return DEFAULT_REFERENCE_POOL;
  }

  /**
   * Get AERO pool address
   */
  static getAeroPoolAddress(): string {
    return AERO_POOL_ADDRESS;
  }
  
  /**
   * Get AERO prices for a range of blocks by directly calling getReserves on the AERO pool contract
   * @param startBlock Start block number
   * @param endBlock End block number
   * @param specificBlocks Optional array of specific blocks to fetch (if provided, only these blocks will be fetched)
   * @param batchSize Size of each batch (default: AERO_PRICE_BATCH_SIZE)
   * @returns Object mapping block numbers to AERO price data
   */
  async getAeroPrices(startBlock: number, endBlock: number, specificBlocks?: number[], batchSize: number = BLOCKCHAIN_CONFIG.AERO_PRICE_BATCH_SIZE): Promise<{[block: number]: {price: number}}> {
    const blocks: number[] = specificBlocks || [];
    
    if (!specificBlocks || specificBlocks.length === 0) {
      // If no specific blocks provided, use the full range
      console.log(`Fetching AERO prices from pool ${AERO_POOL_ADDRESS} for blocks ${startBlock} to ${endBlock}`);
      for (let block = startBlock; block <= endBlock; block += 1) {
        blocks.push(block);
      }
    } else {
      console.log(`Fetching AERO prices from pool ${AERO_POOL_ADDRESS} for ${specificBlocks.length} specific blocks`);
    }
    
    const aeroPrices: {[block: number]: {price: number}} = {};
    
    // Process in batches to avoid memory issues
    for (let i = 0; i < blocks.length; i += batchSize) {
      const batchBlocks = blocks.slice(i, i + batchSize);
      console.log(`Fetching AERO prices for batch ${i/batchSize + 1}/${Math.ceil(blocks.length/batchSize)} (blocks ${batchBlocks[0]}-${batchBlocks[batchBlocks.length-1]})`);
      
      const PARALLEL_CHUNK = BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE;
      let successCount = 0;
      
      for (let j = 0; j < batchBlocks.length; j += PARALLEL_CHUNK) {
        const chunkBlocks = batchBlocks.slice(j, j + PARALLEL_CHUNK);
        
        const chunkPromises = chunkBlocks.map(async (blockNumber) => {
          try {
            // Use getPoolPrice to get price information
            const poolPrice = await this.getPoolPrice(AERO_POOL_ADDRESS, blockNumber);
            
            // Determine which token is AERO
            const aeroIsToken0 = poolPrice.token0.toLowerCase() === AERO_ADDRESS.toLowerCase();
            
            // Get AERO price in USDC
            let aeroPrice = 0;
            if (aeroIsToken0) {
              aeroPrice = poolPrice.price_token0;
            } else {
              aeroPrice = poolPrice.price_token1;
            }
            
            return { blockNumber, price: aeroPrice };
          } catch (error) {
            console.error(`Failed to get AERO price for block ${blockNumber}:`, error);
            return { blockNumber, price: null };
          }
        });
        
        const results = await Promise.all(chunkPromises);
        
        // Add successful results to aeroPrices
        for (const result of results) {
          if (result.price !== null) {
            aeroPrices[result.blockNumber] = { price: result.price };
            successCount++;
          }
        }
        
        if (j + PARALLEL_CHUNK < batchBlocks.length) {
          await new Promise(resolve => setTimeout(resolve, BLOCKCHAIN_CONFIG.DEFAULT_DELAY_MS));
        }
      }
      
      console.log(`Successfully fetched AERO prices for ${successCount}/${batchBlocks.length} blocks in batch ${batchBlocks[0]}-${batchBlocks[batchBlocks.length-1]}`);
      
      // Add a small delay between batches
      if (i + batchSize < blocks.length) {
        await new Promise(resolve => setTimeout(resolve, BLOCKCHAIN_CONFIG.DEFAULT_DELAY_MS * 2));
      }
    }
    
    console.log(`Successfully fetched AERO prices for ${Object.keys(aeroPrices).length}/${blocks.length} blocks total`);
    return aeroPrices;
  }
}

export { PoolType, DEFAULT_REFERENCE_POOL, AERO_POOL_ADDRESS };