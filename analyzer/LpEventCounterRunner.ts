import { LpEventCounter, IPoolConfig, IEventConfig } from './core/LpEventCounterBase';
import { CHAIN_CONFIGS, IChainConfig } from '../utils/chainConfigs';

const CHAIN_TO_USE = 'base'; 

/**
 * Generic LP event counter that can be used for any chain
 */
class ChainLpEventCounter extends LpEventCounter {
  /**
   * Create a new LP event counter for the specified chain
   * @param chainKey The chain key (e.g., 'base', 'uni')
   * @param batchSize Optional batch size for RPC calls (default: 10)
   * @param blockBatchSize Optional batch size for block range scanning (overrides chain config if provided)
   */
  constructor(chainKey: string, batchSize: number = 10, blockBatchSize?: number) {
    const config = CHAIN_CONFIGS[chainKey];
    if (!config) {
      throw new Error(`Chain configuration not found for: ${chainKey}`);
    }
    
    super(
      config.rpcUrl,
      config.blockTimeSeconds,
      config.scanHours,
      config.poolConfigs,
      config.eventConfigs,
      config.chainName,
      batchSize,
      blockBatchSize || config.blockBatchSize, // Use provided blockBatchSize or get from chain config
      config.mintTopic, // Pass mint topic
      config.burnTopic, // Pass burn topic
      config.modifyLiquidityTopic // Pass modifyLiquidity topic
    );
  }
}

/**
 * Function to run mint/burn bot scanning for all pools
 * @param chainKey The chain key to use (e.g., 'base', 'uni')
 * @param batchSize Optional batch size for RPC calls (default: 10)
 * @param blockBatchSize Optional batch size for block range scanning (overrides chain config if provided)
 */
async function scanMintBurnBots(chainKey: string = 'base', batchSize: number = 10, blockBatchSize?: number) {
  console.log(`Starting mint/burn bot scanning for chain: ${chainKey}`);
  console.log(`Using batch size: ${batchSize} for RPC calls`);
  
  // Get the chain config
  const config = CHAIN_CONFIGS[chainKey.toLowerCase()];
  if (!config) {
    throw new Error(`Chain configuration not found for: ${chainKey}`);
  }
  
  // Check if at least one event topic is available
  if (!config.mintTopic && !config.burnTopic && !config.modifyLiquidityTopic) {
    throw new Error(`No event topics (mint, burn, or modifyLiquidity) configured for chain: ${chainKey}`);
  }
  
  // Use provided blockBatchSize or get from chain config
  const effectiveBlockBatchSize = blockBatchSize || config.blockBatchSize;
  console.log(`Using block batch size: ${effectiveBlockBatchSize} for block range scanning`);
  
  // Create LP event counter for the specified chain
  let counter: LpEventCounter;
  
  try {
    counter = new ChainLpEventCounter(chainKey.toLowerCase(), batchSize, blockBatchSize);
  } catch (error: any) {
    console.error(`Error: ${error.message}`);
    console.error(`Available chains: ${Object.keys(CHAIN_CONFIGS).join(', ')}`);
    throw error;
  }
  
  // Execute the mint/burn scanning
  try {
    await counter.scanAllPoolsMintBurn();
    console.log(`Mint/burn bot scanning for ${chainKey} completed successfully!`);
    return counter;
  } catch (error: any) {
    console.error(`Error executing mint/burn bot scanning: ${error.message || error}`);
    throw error;
  }
}

/**
 * Main function to run the LP event counter
 * @param chainKey The chain key to use (e.g., 'base', 'uni')
 * @param batchSize Optional batch size for RPC calls (default: 10)
 * @param blockBatchSize Optional batch size for block range scanning (overrides chain config if provided)
 */
async function main(chainKey: string = 'base', batchSize: number = 10, blockBatchSize?: number) {
  console.log(`Starting LP event counter for chain: ${chainKey}`);
  console.log(`Using batch size: ${batchSize} for RPC calls`);
  // Get the chain config
  const config = CHAIN_CONFIGS[chainKey.toLowerCase()];
  if (!config) {
    throw new Error(`Chain configuration not found for: ${chainKey}`);
  }
  
  // Use provided blockBatchSize or get from chain config
  const effectiveBlockBatchSize = blockBatchSize || config.blockBatchSize;
  console.log(`Using block batch size: ${effectiveBlockBatchSize} for block range scanning`);
  
  // Create LP event counter for the specified chain
  let counter: LpEventCounter;
  
  try {
    counter = new ChainLpEventCounter(chainKey.toLowerCase(), batchSize, blockBatchSize);
  } catch (error: any) {
    console.error(`Error: ${error.message}`);
    console.error(`Available chains: ${Object.keys(CHAIN_CONFIGS).join(', ')}`);
    throw error;
  }
  
  // Execute the counter
  try {
    await counter.execute();
    console.log(`LP event counting for ${chainKey} completed successfully!`);
    return counter;
  } catch (error: any) {
    console.error(`Error executing LP event counter: ${error.message || error}`);
    throw error;
  }
}

// Run the main function if this script is executed directly
if (require.main === module) {
  // Parse command line arguments
  const args = process.argv.slice(2);
  let chainToUse = CHAIN_TO_USE;
  let batchSize = 50; // Default batch size
  let blockBatchSize: number | undefined = undefined; // Will use chain config if not specified
  let useMintBurnMode = false; // Flag for mint/burn scanning mode
  
  // Check for mint/burn mode flag
  if (args.includes('--mint-burn')) {
    useMintBurnMode = true;
  }
  
  // Check for chain argument
  if (args.length > 0 && !args[0].startsWith('--')) {
    chainToUse = args[0];
  }
  
  // Check for batch size argument (--batch 10 format)
  const batchArgIndex = args.findIndex(arg => arg === '--batch');
  if (batchArgIndex !== -1 && batchArgIndex < args.length - 1) {
    const size = parseInt(args[batchArgIndex + 1], 10);
    if (!isNaN(size) && size > 0) {
      batchSize = size;
    } else {
      console.warn(`Invalid batch size provided. Using default: ${batchSize}`);
    }
  }
  
  // Check for block batch size argument (--block-batch 2000 format)
  const blockBatchArgIndex = args.findIndex(arg => arg === '--block-batch');
  if (blockBatchArgIndex !== -1 && blockBatchArgIndex < args.length - 1) {
    const size = parseInt(args[blockBatchArgIndex + 1], 10);
    if (!isNaN(size) && size > 0) {
      blockBatchSize = size;
    } else {
      console.warn(`Invalid block batch size provided. Using default: ${blockBatchSize}`);
    }
  }
  
  // Choose which function to run based on the mode
  const executionFunction = useMintBurnMode ? scanMintBurnBots : main;
  const modeDescription = useMintBurnMode ? 'mint/burn bot scanning' : 'LP event counting';
  
  console.log(`Running ${modeDescription} mode for chain: ${chainToUse}`);
  
  executionFunction(chainToUse, batchSize, blockBatchSize).catch(err => {
    console.error(`Execution failed: ${err?.message || err}`);
    process.exit(1);
  });
}

// Export class and functions for testing
export { ChainLpEventCounter, main, scanMintBurnBots };
