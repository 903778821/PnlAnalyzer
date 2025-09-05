import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { JsonRpcProvider, getAddress, Interface, Contract, TransactionResponse, Log } from 'ethers';

// Import compiled ABIs
import UniV3PoolAbi from '../../artifacts/contracts/interfaces/IUniswapV3Pool.sol/IUniswapV3Pool.json';
import AlgebraPoolAbi from '../../artifacts/contracts/interfaces/IAlgebraPool.sol/IAlgebraPool.json';
import PancakeV3PoolAbi from '../../artifacts/contracts/interfaces/IPancakeV3Pool.sol/IPancakeV3Pool.json';
import UniV4PoolManagerAbi from '../../artifacts/contracts/interfaces/IUniswapV4PoolManager.sol/IPoolManager.json';
import AerodromeClPoolAbi from '../../artifacts/contracts/interfaces/IAerodromeClPool.sol/IClPool.json';

// Interfaces
export interface IPoolConfig {
  address: string;
  type: string;
  fee: string;
}

export interface IEventConfig {
  name: string;
}

export interface IEventCounters {
  [address: string]: {
    [eventName: string]: number;
  };
}

export interface IScanTask {
  contract: string;
  eventName: string;
  topic: string;
  startBlock: number;
  endBlock: number;
}

export interface ITxEvent {
  hash: string;
  eventName: string;
}

/**
 * Base class for LP event counters across different chains
 */
export class LpEventCounter {
  protected rpcUrl: string;
  protected blockTimeSeconds: number;
  protected scanHours: number;
  protected poolConfigs: IPoolConfig[];
  protected eventConfigs: Record<string, IEventConfig[]>;
  protected chainName: string;
  protected batchSize: number; // Batch size for RPC calls
  protected blockBatchSize: number; // Batch size for block range scanning
  protected errorLogs: string[] = []; // Array to store error logs
  protected mintTopic?: string; // Fixed mint event topic
  protected burnTopic?: string; // Fixed burn event topic
  protected modifyLiquidityTopic?: string; // Fixed ModifyLiquidity event topic (Unichain)

  /**
   * Constructor
   * @param rpcUrl RPC endpoint URL
   * @param blockTimeSeconds Average block time in seconds
   * @param scanHours Hours to scan back from current block
   * @param poolConfigs Pool configurations
   * @param eventConfigs Event configurations
   * @param chainName Chain name for output file
   * @param batchSize Optional batch size for RPC calls (default: 10)
   * @param blockBatchSize Block batch size for block range scanning
   * @param mintTopic Optional fixed mint event topic
   * @param burnTopic Optional fixed burn event topic
   * @param modifyLiquidityTopic Optional fixed ModifyLiquidity event topic
   */
  constructor(
    rpcUrl: string,
    blockTimeSeconds: number,
    scanHours: number,
    poolConfigs: IPoolConfig[],
    eventConfigs: Record<string, IEventConfig[]>,
    chainName: string,
    batchSize: number = 10,
    blockBatchSize: number,
    mintTopic?: string,
    burnTopic?: string,
    modifyLiquidityTopic?: string
  ) {
    this.rpcUrl = rpcUrl;
    this.blockTimeSeconds = blockTimeSeconds;
    this.scanHours = scanHours;
    this.poolConfigs = poolConfigs;
    this.eventConfigs = eventConfigs;
    this.chainName = chainName;
    this.batchSize = batchSize;
    this.blockBatchSize = blockBatchSize;
    this.mintTopic = mintTopic;
    this.burnTopic = burnTopic;
    this.modifyLiquidityTopic = modifyLiquidityTopic;
  }

  /**
   * Get contract ABI based on pool type
   */
  protected getContractAbi(address: string): any {
    // Map of pool types to ABIs
    const abiMap: Record<string, any> = {
      "UniV3": UniV3PoolAbi.abi,
      "Algebra": AlgebraPoolAbi.abi,
      "Cake": PancakeV3PoolAbi.abi,
      "UniV4": UniV4PoolManagerAbi.abi,
      "Aerodrome": AerodromeClPoolAbi.abi,
      "Velodrome": AerodromeClPoolAbi.abi
    };
    
    // Find the corresponding pool type based on address
    const pool = this.poolConfigs.find(p => getAddress(p.address) === getAddress(address));
    if (!pool) return [];
    
    // Return the corresponding ABI
    return abiMap[pool.type] || [];
  }

  /**
   * Get event topics for all pools
   */
  protected async getEventTopics(): Promise<Record<string, Record<string, string>>> {
    const result: Record<string, Record<string, string>> = {};
    
    for (const pool of this.poolConfigs) {
      const address = getAddress(pool.address);
      result[address] = {};
      
      // Get ABI
      const abi = this.getContractAbi(address);
      if (!abi || !abi.length) {
        console.warn(`No ABI found for pool: ${address} (type: ${pool.type})`);
        this.errorLogs.push(`Warning: No ABI found for pool: ${address} (type: ${pool.type})`);
        continue;
      }
      
      try {
        const iface = new Interface(abi);
        const events = this.eventConfigs[pool.type] || [];
        
        if (events.length === 0) {
          console.warn(`No events configured for pool type: ${pool.type}`);
          this.errorLogs.push(`Warning: No events configured for pool type: ${pool.type}`);
        }
        
        for (const event of events) {
          try {
            const eventName = event.name;
            const fullEventName = `${pool.type}_${pool.fee}_${eventName}`;
            const fragment = iface.getEvent(eventName);
            if (fragment) {
              result[address][fullEventName] = fragment.topicHash;
            } else {
              console.warn(`Event ${eventName} not found in ABI for pool: ${address} (type: ${pool.type})`);
              this.errorLogs.push(`Warning: Event ${eventName} not found in ABI for pool: ${address} (type: ${pool.type})`);
            }
          } catch (err: any) {
            console.warn(`Error getting event topic: ${err?.message || String(err)}`);
            this.errorLogs.push(`Warning: Error getting event topic: ${err?.message || String(err)}`);
          }
        }
      } catch (ifaceError: any) {
        const errorMsg = `Error creating interface for pool ${address} (${pool.type}): ${ifaceError?.message || String(ifaceError)}`;
        console.error(`  ${errorMsg}`);
        this.errorLogs.push(errorMsg);
      }
    }
    
    return result;
  }

  /**
   * Get all pool addresses for scanning all pools with fixed topics
   */
  protected getAllPoolAddresses(): string[] {
    return this.poolConfigs.map(pool => pool.address);
  }

  /**
   * Scan all pools for mint and burn events using fixed topics
   */
  public async scanAllPoolsMintBurn(): Promise<void> {
    // Reset error logs for this execution
    this.errorLogs = [];
    
    if (!this.mintTopic && !this.burnTopic && !this.modifyLiquidityTopic) {
      throw new Error("At least one event topic (mint, burn, or modifyLiquidity) must be provided");
    }
    
    const provider = new JsonRpcProvider(this.rpcUrl);
    
    console.log("Getting current block height...");
    const endBlock = await provider.getBlockNumber();
    const startBlock = endBlock - Math.floor(this.scanHours * 60 * 60 / this.blockTimeSeconds);
    console.log(`Scanning block range: ${startBlock} - ${endBlock}`);
    
    const allPoolAddresses = this.getAllPoolAddresses();
    console.log(`Scanning ${allPoolAddresses.length} pools for mint/burn events`);
    
    const addressEventCounters: Record<string, { mint_count: number; burn_count: number; modify_liquidity_count: number; total_count: number }> = {};
    
    // Build scanning tasks for all pools
    const tasks: IScanTask[] = [];
    
    // Check if this is Unichain with ModifyLiquidity topic
    if (this.modifyLiquidityTopic) {
      // For Unichain, use ModifyLiquidity topic
      for (const poolAddress of allPoolAddresses) {
        for (let start = startBlock; start <= endBlock; start += this.blockBatchSize) {
          tasks.push({
            contract: poolAddress,
            eventName: "ModifyLiquidity",
            topic: this.modifyLiquidityTopic,
            startBlock: start,
            endBlock: Math.min(start + this.blockBatchSize - 1, endBlock)
          });
        }
      }
    } else {
      // For other chains, use mint and burn topics
      if (this.mintTopic) {
        // Add mint events for all pools
        for (const poolAddress of allPoolAddresses) {
          for (let start = startBlock; start <= endBlock; start += this.blockBatchSize) {
            tasks.push({
              contract: poolAddress,
              eventName: "Mint",
              topic: this.mintTopic,
              startBlock: start,
              endBlock: Math.min(start + this.blockBatchSize - 1, endBlock)
            });
          }
        }
      }
      
      if (this.burnTopic) {
        // Add burn events for all pools
        for (const poolAddress of allPoolAddresses) {
          for (let start = startBlock; start <= endBlock; start += this.blockBatchSize) {
            tasks.push({
              contract: poolAddress,
              eventName: "Burn",
              topic: this.burnTopic,
              startBlock: start,
              endBlock: Math.min(start + this.blockBatchSize - 1, endBlock)
            });
          }
        }
      }
    }
    
    console.log(`Created ${tasks.length} scanning tasks in total`);
    
    // Step 1: Collect all transaction hashes from events
    console.log("Step 1: Collecting all transaction hashes from mint/burn events...");
    const txEvents: ITxEvent[] = [];
    let completedTasks = 0;
    const totalTasks = tasks.length;
    
    for (const task of tasks) {
      const { contract, eventName, topic, startBlock: start, endBlock: end } = task;
      try {
        const logs = await provider.getLogs({
          address: contract,
          topics: [topic],
          fromBlock: start,
          toBlock: end
        });
        
        for (const log of logs) {
          txEvents.push({
            hash: log.transactionHash,
            eventName
          });
        }
      } catch (err: any) {
        const errorMsg = `Error getting logs for ${contract}, event ${eventName}: ${err?.message || String(err)}`;
        console.error(errorMsg);
        this.errorLogs.push(errorMsg);
      }
      
      // Update and show progress
      completedTasks++;
      if (completedTasks % 50 === 0 || completedTasks === totalTasks) {
        const percent = Math.round(completedTasks / totalTasks * 100);
        console.log(`Progress: ${completedTasks}/${totalTasks} tasks (${percent}%)`);
      }
    }
    
    // Get unique transaction hashes
    const uniqueTxHashes = new Set(txEvents.map(item => item.hash));
    console.log(`Collected ${txEvents.length} events from ${uniqueTxHashes.size} unique transaction hashes`);
    
    // Count events by type for logging
    const eventTypeCounts: Record<string, number> = {};
    for (const txEvent of txEvents) {
      const { eventName } = txEvent;
      eventTypeCounts[eventName] = (eventTypeCounts[eventName] || 0) + 1;
    }
    console.log('Event distribution in logs:');
    Object.entries(eventTypeCounts).forEach(([eventName, count]) => 
      console.log(`  ${eventName}: ${count} events`)
    );
    
    // Step 2: Processing transactions in batches
    console.log(`Step 2: Processing transactions in batches of ${this.batchSize}...`);
    const txHashes = Array.from(uniqueTxHashes);
    console.log(`Processing ${txHashes.length} unique transactions`);
    
    // Create a map for quick lookup of events by transaction hash
    const txEventMap: Map<string, string[]> = new Map();
    for (const txEvent of txEvents) {
      const { hash, eventName } = txEvent;
      if (!txEventMap.has(hash)) {
        txEventMap.set(hash, []);
      }
      txEventMap.get(hash)!.push(eventName);
    }
    
    for (let i = 0; i < txHashes.length; i += this.batchSize) {
      const batch = txHashes.slice(i, i + this.batchSize);
      const batchNum = Math.floor(i / this.batchSize) + 1;
      if (batchNum === 1 || batchNum % 10 === 0 || batchNum === Math.ceil(txHashes.length / this.batchSize)) {
        console.log(`Processing batch ${batchNum}/${Math.ceil(txHashes.length / this.batchSize)} (${batch.length} txs)`);
      }
      
      // Fetch transactions in batch
      const txs = await Promise.all(batch.map(hash => provider.getTransaction(hash).catch(e => {
        console.error(`Error fetching tx ${hash}: ${e?.message || String(e)}`);
        this.errorLogs.push(`Error fetching tx ${hash}: ${e?.message || String(e)}`);
        return null;
      })));
      
      // Process each transaction
      for (let j = 0; j < txs.length; j++) {
        const tx = txs[j];
        if (!tx?.to) continue; // Skip if transaction is null or missing to address
        
        const txHash = batch[j];
        const eventNames = txEventMap.get(txHash) || [];
        
        // Initialize counters for this address if needed
        if (!addressEventCounters[tx.to]) {
          addressEventCounters[tx.to] = {
            mint_count: 0,
            burn_count: 0,
            modify_liquidity_count: 0,
            total_count: 0
          };
        }
        
        // Process each event for this transaction
        for (const eventName of eventNames) {
          if (eventName === "Mint") {
            addressEventCounters[tx.to].mint_count++;
            addressEventCounters[tx.to].total_count++;
          } else if (eventName === "Burn") {
            addressEventCounters[tx.to].burn_count++;
            addressEventCounters[tx.to].total_count++;
          } else if (eventName === "ModifyLiquidity") {
            // For Unichain, count ModifyLiquidity separately
            addressEventCounters[tx.to].modify_liquidity_count++;
            addressEventCounters[tx.to].total_count++;
          }
        }
      }
    }
    
    // Generate CSV file
    const sortedAddresses = Object.entries(addressEventCounters)
      .sort((a, b) => b[1].total_count - a[1].total_count);
    
    // Determine which columns to include based on the chain
    let csvHeader: string;
    let csvRows: string[];
    
    if (this.modifyLiquidityTopic) {
      // For Unichain, show modify_liquidity_count
      csvHeader = 'address,modify_liquidity_count,total_count';
      csvRows = sortedAddresses.map(([address, counts]) => 
        `${address},${counts.modify_liquidity_count},${counts.total_count}`
      );
    } else {
      // For other chains, show mint and burn counts
      csvHeader = 'address,mint_count,burn_count,total_count';
      csvRows = sortedAddresses.map(([address, counts]) => 
        `${address},${counts.mint_count},${counts.burn_count},${counts.total_count}`
      );
    }
    
    const outputPath = path.join(__dirname, '../data', `mint_burn_bot_stats_${this.chainName}.csv`);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, [csvHeader, ...csvRows].join('\n'));
    console.log(`Completed! Results saved to ${outputPath}`);
    
    // Save error logs if any
    if (this.errorLogs.length > 0) {
      const errorLogPath = path.join(__dirname, '../data', `mint_burn_bot_stats_${this.chainName}_errors.log`);
      fs.writeFileSync(errorLogPath, this.errorLogs.join('\n'));
      console.log(`Warning: ${this.errorLogs.length} errors occurred during execution.`);
      console.log(`Error logs saved to ${errorLogPath}`);
    } else {
      console.log('Execution completed without errors.');
    }
  }

  /**
   * Main execution method
   */
  public async execute(): Promise<void> {
    // Reset error logs for this execution
    this.errorLogs = [];
    
    const provider = new JsonRpcProvider(this.rpcUrl);
    
    console.log("Getting current block height...");
    const endBlock = await provider.getBlockNumber();
    const startBlock = endBlock - Math.floor(this.scanHours * 60 * 60 / this.blockTimeSeconds);
    console.log(`Scanning block range: ${startBlock} - ${endBlock}`);
    
    const eventTopics = await this.getEventTopics();
    const addressEventCounters: IEventCounters = {};
    
    // Collect all event names
    const allEventNames = new Set<string>();
    for (const [_, events] of Object.entries(eventTopics)) {
      for (const eventName of Object.keys(events)) {
        allEventNames.add(eventName);
      }
    }
    
    // Build scanning tasks
    const tasks: IScanTask[] = [];
    for (const [contract, events] of Object.entries(eventTopics)) {
      for (const [fullEventName, topic] of Object.entries(events)) {
        for (let start = startBlock; start <= endBlock; start += this.blockBatchSize) {
          tasks.push({
            contract,
            eventName: fullEventName,
            topic,
            startBlock: start,
            endBlock: Math.min(start + this.blockBatchSize - 1, endBlock)
          });
        }
      }
    }
    
    console.log(`Created ${tasks.length} scanning tasks in total`);
    
    // Step 1: Collect all transaction hashes from events
    console.log("Step 1: Collecting all transaction hashes from events...");
    // Store transaction hash and event name pairs to avoid overwriting events with same hash
    const txEvents: ITxEvent[] = [];
    let completedTasks = 0;
    const totalTasks = tasks.length;
    
    for (const task of tasks) {
      const { contract, eventName, topic, startBlock: start, endBlock: end } = task;
      try {
        const logs = await provider.getLogs({
          address: contract,
          topics: [topic],
          fromBlock: start,
          toBlock: end
        });
        
        for (const log of logs) {
          // Store each event separately, allowing multiple events per transaction
          txEvents.push({
            hash: log.transactionHash,
            eventName
          });
        }
      } catch (err: any) {
        const errorMsg = `Error getting logs for ${contract}, event ${eventName}: ${err?.message || String(err)}`;
        console.error(errorMsg);
        this.errorLogs.push(errorMsg);
      }
      
      // Update and show progress
      completedTasks++;
      if (completedTasks % 50 === 0 || completedTasks === totalTasks) {
        const percent = Math.round(completedTasks / totalTasks * 100);
        console.log(`Progress: ${completedTasks}/${totalTasks} tasks (${percent}%)`);
      }
    }
    
    // Get unique transaction hashes
    const uniqueTxHashes = new Set(txEvents.map(item => item.hash));
    console.log(`Collected ${txEvents.length} events from ${uniqueTxHashes.size} unique transaction hashes`);
    
    // Step 2: Processing transactions in batches
    console.log(`Step 2: Processing transactions in batches of ${this.batchSize}...`);
    const txHashes = Array.from(uniqueTxHashes);
    console.log(`Processing ${txHashes.length} unique transactions`);
    
    // Count events by type for logging
    const eventTypeCounts: Record<string, number> = {};
    for (const txEvent of txEvents) {
      const { eventName } = txEvent;
      eventTypeCounts[eventName] = (eventTypeCounts[eventName] || 0) + 1;
    }
    console.log('Event distribution in logs:');
    Object.entries(eventTypeCounts).forEach(([eventName, count]) => 
      console.log(`  ${eventName}: ${count} events`)
    );
    
    // Create a map for quick lookup of events by transaction hash
    const txEventMap: Map<string, string[]> = new Map();
    for (const txEvent of txEvents) {
      const { hash, eventName } = txEvent;
      if (!txEventMap.has(hash)) {
        txEventMap.set(hash, []);
      }
      txEventMap.get(hash)!.push(eventName);
    }
    
    for (let i = 0; i < txHashes.length; i += this.batchSize) {
      const batch = txHashes.slice(i, i + this.batchSize);
      const batchNum = Math.floor(i / this.batchSize) + 1;
      if (batchNum === 1 || batchNum % 10 === 0 || batchNum === Math.ceil(txHashes.length / this.batchSize)) {
        console.log(`Processing batch ${batchNum}/${Math.ceil(txHashes.length / this.batchSize)} (${batch.length} txs)`);
      }
      
      // Fetch transactions in batch
      const txs = await Promise.all(batch.map(hash => provider.getTransaction(hash).catch(e => {
        console.error(`Error fetching tx ${hash}: ${e?.message || String(e)}`);
        this.errorLogs.push(`Error fetching tx ${hash}: ${e?.message || String(e)}`);
        return null;
      })));
      
      // Process each transaction
      for (let j = 0; j < txs.length; j++) {
        const tx = txs[j];
        if (!tx?.from) continue; // Skip if transaction is null or missing from address
        
        const txHash = batch[j];
        const eventNames = txEventMap.get(txHash) || ["unknown"];
        
        // Initialize counters for this address if needed
        if (!addressEventCounters[tx.from]) {
          addressEventCounters[tx.from] = {"event_total_count": 0};
          allEventNames.forEach(e => addressEventCounters[tx.from][e] = 0);
        }
        
        // Process each event for this transaction
        for (const fullEventName of eventNames) {
          // Make sure the event counter exists for this event type
          if (fullEventName !== "unknown" && addressEventCounters[tx.from][fullEventName] === undefined) {
            addressEventCounters[tx.from][fullEventName] = 0;
            // Also add to allEventNames to ensure it's included in CSV
            allEventNames.add(fullEventName);
          }
          
          // Update counters
          if (fullEventName !== "unknown") {
            addressEventCounters[tx.from][fullEventName]++;
            addressEventCounters[tx.from]["event_total_count"]++;
          }
        }
      }
    }
    
    // Generate CSV file
    const sortedAddresses = Object.entries(addressEventCounters)
      .sort((a, b) => b[1]["event_total_count"] - a[1]["event_total_count"]);
    
    // Sort event names
    const eventColumns = [...allEventNames].sort().concat(["event_total_count"]);
    const csvHeader = ['address', ...eventColumns].join(',');
    const csvRows = sortedAddresses.map(([address, counts]) => 
      [address, ...eventColumns.map(event => (counts as Record<string, number>)[event] || 0)].join(',')
    );
    
    const outputPath = path.join(__dirname, '../data', `lp_event_counter_${this.chainName}.csv`);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, [csvHeader, ...csvRows].join('\n'));
    console.log(`Completed! Results saved to ${outputPath}`);
    
    // Save error logs if any
    if (this.errorLogs.length > 0) {
      const errorLogPath = path.join(__dirname, '../data', `lp_event_counter_${this.chainName}_errors.log`);
      fs.writeFileSync(errorLogPath, this.errorLogs.join('\n'));
      console.log(`Warning: ${this.errorLogs.length} errors occurred during execution.`);
      console.log(`Error logs saved to ${errorLogPath}`);
    } else {
      console.log('Execution completed without errors.');
    }
  }
}