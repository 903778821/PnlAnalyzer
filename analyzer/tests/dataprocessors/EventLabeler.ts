import { ethers } from "ethers";
import { EventType, TransactionEventData, EnhancedTransactionData, EVENT_TOPICS, BLOCKCHAIN_CONFIG } from './Constants';
import { CommonUtils, BaseRpcProcessor } from './SharedUtils';

// Import ABIs
import UniV3PoolAbi from '../../artifacts/contracts/interfaces/IUniswapV3Pool.sol/IUniswapV3Pool.json';

export { EventType, TransactionEventData };

export class EventLabeler extends BaseRpcProcessor {
  private poolAbi: any;

  constructor(chainKey: string = 'base') {
    super(chainKey);
    this.poolAbi = UniV3PoolAbi.abi;
  }

  /**
   * Process a single transaction to determine its event type
   */
  async processTransaction(txHash: string): Promise<EventType> {
    try {
      const receipt = await this.provider.getTransactionReceipt(txHash);
      
      if (!receipt) {
        console.error(`Receipt not found for tx ${txHash}`);
        return EventType.NONE;
      }
      
      let hasMint = false;
      let hasBurn = false;
      let hasSwap = false;
      let hasTransfer = false;
      let hasOtherEvents = false;
      
      // Process each log in the transaction
      for (const log of receipt.logs) {
        const topicHex = log.topics[0];
        
        // Check for swap events
        if (EVENT_TOPICS.SWAP.includes(topicHex)) {
          hasSwap = true;
        }
        // Check for transfer events
        else if (topicHex === EVENT_TOPICS.TRANSFER) {
          hasTransfer = true;
        }
        // Check for other events
        else {
          hasOtherEvents = true;
        }
        
        // Try to parse Uniswap V3 events
        try {
          const iface = new ethers.Interface(this.poolAbi);
          const parsedLog = iface.parseLog(log);
          
          if (parsedLog) {
            if (parsedLog.name === "Mint") {
              const amount = parsedLog.args[4];
              if (amount && amount > 0n) {
                hasMint = true;
              }
            }
            
            if (parsedLog.name === "Burn") {
              const amount = parsedLog.args[2];
              const amount0 = parsedLog.args[3];
              const amount1 = parsedLog.args[4];
              
              if ((amount && amount > 0n) ||
                  (amount0 && amount0 > 0n) ||
                  (amount1 && amount1 > 0n)) {
                hasBurn = true;
              }
            }
          }
        } catch (err) {
          // Skip logs that can't be parsed
          continue;
        }
      }
      
      // Determine event type based on priority
      if (hasSwap) {
        return EventType.SWAP;
      }
      
      if (hasTransfer && !hasOtherEvents) {
        return EventType.TRANSFER;
      }
      
      if (hasMint && !hasBurn) {
        return EventType.ADD;
      }
      
      if (!hasMint && hasBurn) {
        return EventType.REMOVE;
      }
      
      return EventType.NONE;
      
    } catch (error) {
      CommonUtils.logError(error, `EventLabeler.processTransaction - ${txHash}`);
      console.error(`Error processing transaction ${txHash}:`, error);
      return EventType.NONE;
    }
  }

  /**
   * Process multiple transactions in batches
   */
  async processTransactionsBatch(txHashes: string[], batchSize: number = BLOCKCHAIN_CONFIG.DEFAULT_PROCESS_BATCH_SIZE): Promise<Map<string, EventType>> {
    const eventTypeMap = new Map<string, EventType>();
    
    console.log(`Processing ${txHashes.length} transactions in batches of ${batchSize}...`);
    
    const processor = async (txHash: string): Promise<{ txHash: string, eventType: EventType }> => {
      const eventType = await this.processTransaction(txHash);
      return { txHash, eventType };
    };
    
    const results = await CommonUtils.processBatch(txHashes, processor, batchSize);
    
    for (const result of results) {
      if (result) {
        eventTypeMap.set(result.txHash, result.eventType);
      }
    }
    
    return eventTypeMap;
  }

  /**
   * Apply add_remove_same_block logic
   * 
   * This method can work with both TransactionEventData and EnhancedTransactionData
   * as long as they have block_number and event_type properties
   */
  applyAddRemoveSameBlockLogic<T extends { block_number: number; event_type: string }>(transactionData: T[]): T[] {
    // Group transactions by block number
    const blockTransactions = new Map<number, T[]>();
    
    for (const txData of transactionData) {
      if (!blockTransactions.has(txData.block_number)) {
        blockTransactions.set(txData.block_number, []);
      }
      blockTransactions.get(txData.block_number)!.push(txData);
    }
    
    // Check for add and remove in the same block
    for (const [blockNumber, blockTxs] of blockTransactions.entries()) {
      if (blockTxs.length <= 1) continue;
      
      const hasAdd = blockTxs.some(tx => tx.event_type === EventType.ADD);
      const hasRemove = blockTxs.some(tx => tx.event_type === EventType.REMOVE);
      
      if (hasAdd && hasRemove) {
        console.log(`Found add_remove_same_block in block ${blockNumber} with ${blockTxs.length} transactions`);
        for (const tx of blockTxs) {
          if (tx.event_type === EventType.ADD || tx.event_type === EventType.REMOVE) {
            tx.event_type = EventType.ADD_REMOVE_SAME_BLOCK;
          }
        }
      }
    }
    
    return transactionData;
  }

  /**
   * Get event type statistics
   */
  getEventTypeStatistics(transactionData: TransactionEventData[]): Record<string, number> {
    const stats: Record<string, number> = {};
    
    for (const eventType of Object.values(EventType)) {
      stats[eventType] = transactionData.filter(tx => tx.event_type === eventType).length;
    }
    
    return stats;
  }
  

}