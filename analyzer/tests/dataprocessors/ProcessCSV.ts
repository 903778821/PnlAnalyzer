import { PriceAnalyzer } from './PriceAnalyzer';
import { BLOCKCHAIN_CONFIG } from './Constants';
import { BaseRpcProcessor, CommonUtils } from './SharedUtils';

export interface BlockData {
  tx_hash: string;
  block_number: number;
  timestamp: number;
  from_address: string;
  to_address: string;
  pool_address: string;
  token0_address: string;
  token1_address: string;
  token0_symbol: string;
  token1_symbol: string;
  wallet_amount_token0: string;
  wallet_amount_token1: string;
  eth_balance: string;
  lp_position_amount_token0: string;
  lp_position_amount_token1: string;
  receive_amount_aero: string;
  tx_fee_eth: string;
  event_type: string;
  price_token0: string;
  price_token1: string;
  aero_price: string;
  add_amount_token0: string;
  add_amount_token1: string;
  remove_amount_token0: string;
  remove_amount_token1: string;
}

export class ProcessCSV extends BaseRpcProcessor {
  private priceAnalyzer: PriceAnalyzer;
  private blockTimeSeconds: number;
  private chainKey: string;
  
  constructor(chainKey: string = 'base') {
    super(chainKey);
    // PriceAnalyzer will handle getting its own RPC URL
    this.priceAnalyzer = new PriceAnalyzer(chainKey);
    this.chainKey = chainKey;
    this.blockTimeSeconds = BLOCKCHAIN_CONFIG.BLOCK_TIME_SECONDS[chainKey as keyof typeof BLOCKCHAIN_CONFIG.BLOCK_TIME_SECONDS] || 2;
  }
  
  /**
   * Get block timestamp (wrapper for BaseRpcProcessor method)
   */
  async getBlockTimestamp(blockNumber: number): Promise<number> {
    this.requestCount++;
    const block = await this.provider.getBlock(blockNumber);
    if (!block) {
      throw new Error(`Block ${blockNumber} not found`);
    }
    return block.timestamp;
  }

  /**
   * Estimate block timestamp based on a reference block and block time
   */
  estimateBlockTimestamp(blockNumber: number, referenceBlock: number, referenceTimestamp: number): number {
    const blockDiff = blockNumber - referenceBlock;
    return referenceTimestamp + (blockDiff * this.blockTimeSeconds);
  }
  
  /**
   * Process CSV file and expand block data
   */
  async processInputCsv(inputCsvPath: string, outputCsvPath: string): Promise<void> {
    console.time('Total processing time');
    
    console.log('Reading and parsing CSV file...');
    console.time('CSV parsing time');
    // Use CommonUtils for CSV parsing
    const rows = CommonUtils.parseCsvToObjects(inputCsvPath);
    console.timeEnd('CSV parsing time');
    
    if (rows.length === 0) {
      throw new Error('No transactions found in input file');
    }
    
    console.log('Extracting block numbers...');
    console.time('Block number extraction time');
    // Get all block numbers and sort them
    const blockNumbers = rows.map(row => parseInt(row.block_number))
      .filter(block => !isNaN(block))
      .sort((a, b) => a - b);
    console.timeEnd('Block number extraction time');
    
    if (blockNumbers.length === 0) {
      throw new Error('No valid block numbers found in input file');
    }
    
    const minBlock = blockNumbers[0];
    const maxBlock = blockNumbers[blockNumbers.length - 1];
    
    console.log(`Processing blocks from ${minBlock} to ${maxBlock}`);
    
    console.log('Creating block data map...');
    console.time('Block data mapping time');
    // Create a map of existing data by block number
    const blockDataMap = new Map<number, any>();
    for (const row of rows) {
      const blockNumber = parseInt(row.block_number);
      if (!isNaN(blockNumber)) {
        blockDataMap.set(blockNumber, row);
      }
    }
    console.timeEnd('Block data mapping time');
    
    // Create expanded block data
    const expandedData: BlockData[] = [];
    let lastValidData: any = null;
    
    // Track LP position amounts
    let currentLpPositionToken0 = '0';
    let currentLpPositionToken1 = '0';
    
    // Progress tracking
    const totalBlocks = maxBlock - minBlock + 1;
    let processedBlocks = 0;
    const logInterval = Math.max(1, Math.floor(totalBlocks / 20)); // Log progress ~20 times
    
    console.log(`Total blocks to process: ${totalBlocks}`);    
    
    console.log('Starting block expansion...');
    console.time('Block expansion time');
    
    // Get timestamp for first block to use as reference
    console.log(`Getting reference timestamp for block ${minBlock}...`);
    let referenceTimestamp: number;
    try {
      referenceTimestamp = await this.getBlockTimestamp(minBlock);
      console.log(`Reference timestamp for block ${minBlock}: ${referenceTimestamp}`);
    } catch (error) {
      console.error(`Failed to get reference timestamp, will attempt to get timestamps individually:`, error);
      referenceTimestamp = 0;
    }
    
    // Process each block in the range
    for (let blockNumber = minBlock; blockNumber <= maxBlock; blockNumber++) {
      let blockData: any;
      
      if (blockDataMap.has(blockNumber)) {
        // Use existing data for this block
        blockData = blockDataMap.get(blockNumber);
        lastValidData = blockData;
        
        // Store the original receive_amount_aero value from input CSV
        const originalReceiveAmountAero = blockData.receive_amount_aero || '';
        
        // Process add/remove amounts and update LP position
        if (blockData.event_type === 'add') {
          // For add events, update LP position by adding the add amounts
          const addAmountToken0 = blockData.add_amount_token0 || '0';
          const addAmountToken1 = blockData.add_amount_token1 || '0';
          
          // Update current LP position
          currentLpPositionToken0 = (parseFloat(currentLpPositionToken0) + parseFloat(addAmountToken0)).toString();
          currentLpPositionToken1 = (parseFloat(currentLpPositionToken1) + parseFloat(addAmountToken1)).toString();
          
          // Ensure remove amounts are 0
          blockData.remove_amount_token0 = '0';
          blockData.remove_amount_token1 = '0';
        } else if (blockData.event_type === 'remove') {
          // For remove events, set LP position to zero
          // Set LP position to zero after remove
          currentLpPositionToken0 = '0';
          currentLpPositionToken1 = '0';
          
          // Ensure add amounts are 0
          blockData.add_amount_token0 = '0';
          blockData.add_amount_token1 = '0';
        } else {
          // For other events, set all add/remove amounts to 0
          blockData.add_amount_token0 = '0';
          blockData.add_amount_token1 = '0';
          blockData.remove_amount_token0 = '0';
          blockData.remove_amount_token1 = '0';
        }
        
        // Set the current LP position
        blockData.lp_position_amount_token0 = currentLpPositionToken0;
        blockData.lp_position_amount_token1 = currentLpPositionToken1;
        
        // Handle receive_amount_aero separately - preserve original data from input CSV
        blockData.receive_amount_aero = originalReceiveAmountAero;
      } else {
        // Create new data for this block using last valid data
        if (!lastValidData) {
          console.warn(`No previous data available for block ${blockNumber}, skipping`);
          continue;
        }
        
        blockData = {
          tx_hash: '',
          block_number: blockNumber.toString(),
          timestamp: '',
          from_address: lastValidData.from_address,
          to_address: lastValidData.to_address,
          pool_address: lastValidData.pool_address,
          token0_address: lastValidData.token0_address,
          token1_address: lastValidData.token1_address,
          token0_symbol: lastValidData.token0_symbol,
          token1_symbol: lastValidData.token1_symbol,
          wallet_amount_token0: lastValidData.wallet_amount_token0,
          wallet_amount_token1: lastValidData.wallet_amount_token1,
          eth_balance: lastValidData.eth_balance,
          lp_position_amount_token0: currentLpPositionToken0,
          lp_position_amount_token1: currentLpPositionToken1,
          receive_amount_aero: '0', // For blocks without transactions, receive_amount_aero should be 0
          tx_fee_eth: '',
          event_type: '',
          price_token0: '',
          price_token1: '',
          aero_price: '',
          add_amount_token0: '0',
          add_amount_token1: '0',
          remove_amount_token0: '0',
          remove_amount_token1: '0'
        };
      }
      
      // Get block timestamp if not already present
      if (!blockData.timestamp || blockData.timestamp === '') {
        // If we have a reference timestamp, estimate the timestamp
        if (referenceTimestamp > 0) {
          const estimatedTimestamp = this.estimateBlockTimestamp(blockNumber, minBlock, referenceTimestamp);
          blockData.timestamp = estimatedTimestamp.toString();
          
          // Log timestamp estimation every 10000 blocks
          if (blockNumber % 10000 === 0) {
            console.log(`Estimated timestamp for block ${blockNumber}: ${estimatedTimestamp}`);
          }
        } else {
          // Fallback to fetching timestamp from RPC
          try {
            if (blockNumber % 1000 === 0) {
              console.log(`Getting timestamp for block ${blockNumber} from RPC...`);
            }
            const timestamp = await this.getBlockTimestamp(blockNumber);
            blockData.timestamp = timestamp.toString();
          } catch (error) {
            console.error(`Failed to get timestamp for block ${blockNumber}:`, error);
            blockData.timestamp = '';
          }
        }
      }
      
      expandedData.push(blockData as BlockData);
      
      // Log progress
      processedBlocks++;
      if (processedBlocks % logInterval === 0 || processedBlocks === totalBlocks) {
        const progressPercent = Math.floor((processedBlocks / totalBlocks) * 100);
        console.log(`Block expansion progress: ${processedBlocks}/${totalBlocks} (${progressPercent}%)`);  
      }
    }
    console.timeEnd('Block expansion time');
    
    // Get price data for all blocks
    console.log('Getting price data for all blocks...');
    console.time('Price data retrieval time');
    await this.addPriceData(expandedData);
    console.timeEnd('Price data retrieval time');
    
    console.log('Creating output CSV...');
    console.time('CSV creation time');
    // Create output CSV with specific column order
    const newHeaders = [
      'tx_hash',
      'block_number',
      'timestamp',
      'from_address',
      'to_address',
      'pool_address',
      'token0_address',
      'token1_address',
      'eth_balance',
      'tx_fee_eth',
      'event_type',
      'wallet_amount_token0',
      'wallet_amount_token1',
      'lp_position_amount_token0',
      'lp_position_amount_token1',
      'add_amount_token0',
      'add_amount_token1',
      'remove_amount_token0',
      'remove_amount_token1',
      'receive_amount_aero',
      'price_token0',
      'price_token1',
      'aero_price'
    ];
    
    // Use CommonUtils for directory creation and CSV writing
    CommonUtils.ensureDirectoryExists(outputCsvPath);
    CommonUtils.writeCsv(expandedData, outputCsvPath, newHeaders);
    
    console.timeEnd('CSV creation time');
    console.timeEnd('Total processing time');
    console.log(`Processed ${expandedData.length} blocks, output saved to ${outputCsvPath}`);
  }
  
  /**
   * Add price data to block data using chunked processing
   */
  private async addPriceData(blockData: BlockData[]): Promise<void> {
    const BATCH_SIZE = 1000; // Size of each batch
    const allBlockNumbers = [...new Set(blockData.map(data => parseInt(data.block_number.toString())))].sort((a, b) => a - b);
    const minBlock = allBlockNumbers[0];
    const maxBlock = allBlockNumbers[allBlockNumbers.length - 1];
    
    // Get AERO prices using the dedicated method in PriceAnalyzer
    console.log(`Getting AERO prices for blocks ${minBlock} to ${maxBlock}`);
    const aeroPrices = await this.priceAnalyzer.getAeroPrices(minBlock, maxBlock, BATCH_SIZE);
    
    // Group blocks by pool address
    const poolGroups = new Map<string, BlockData[]>();
    
    for (const data of blockData) {
      if (!data.pool_address) continue;
      
      const poolAddress = data.pool_address;
      if (!poolGroups.has(poolAddress)) {
        poolGroups.set(poolAddress, []);
      }
      poolGroups.get(poolAddress)!.push(data);
    }
    
    // Process each pool group in chunks
    let poolCount = 0;
    const totalPools = poolGroups.size;
    console.log(`Processing prices for ${totalPools} unique pools`);
    
    for (const [poolAddress, blocks] of poolGroups.entries()) {
      if (!poolAddress || poolAddress === '') continue;
      
      const blockNumbers = blocks.map(b => parseInt(b.block_number.toString()));
      const minBlock = Math.min(...blockNumbers);
      const maxBlock = Math.max(...blockNumbers);
      
      try {
        poolCount++;
        console.log(`[${poolCount}/${totalPools}] Getting prices for pool ${poolAddress} from blocks ${minBlock} to ${maxBlock}`);
        
        // Process in batches to avoid memory issues
        for (let start = minBlock; start <= maxBlock; start += BATCH_SIZE) {
          const end = Math.min(start + BATCH_SIZE - 1, maxBlock);
          console.log(`Fetching prices for pool ${poolAddress} blocks ${start} to ${end}`);
          
          try {
            const prices = await this.priceAnalyzer.getBlockRangePoolPrices(
              poolAddress,
              start,
              end,
              1
            );
            
            // Update block data with price information
            for (const block of blocks) {
              const blockNumber = parseInt(block.block_number.toString());
              if (blockNumber >= start && blockNumber <= end) {
                const priceData = prices[blockNumber];
                
                if (priceData) {
                  block.price_token0 = priceData.price_token0.toString();
                  block.price_token1 = priceData.price_token1.toString();
                }
                
                // Add AERO price from pre-fetched data
                const aeroPriceData = aeroPrices[blockNumber];
                if (aeroPriceData) {
                  block.aero_price = aeroPriceData.price.toString();
                } else {
                  block.aero_price = '';
                }
              }
            }
            
            console.log(`Successfully fetched prices for pool ${poolAddress} batch ${start}-${end}: ${Object.keys(prices).length} blocks`);
          } catch (error) {
            console.error(`Failed to get prices for pool ${poolAddress} batch ${start}-${end}:`, error);
          }
          
          // Add a small delay between batches to avoid rate limiting
          if (start + BATCH_SIZE <= maxBlock) {
            await new Promise(resolve => setTimeout(resolve, 100));
          }
        }
      } catch (error) {
        console.error(`Failed to get prices for pool ${poolAddress}:`, error);
      }
    }
  }
}
