import { BotDataFetcher } from './dataprocessors/BotDataFetcher';
import { EnhancedTransactionData } from './dataprocessors/Constants';
import { SimulationPnl } from './core/SimulationPnl';
import { NonHedgeSimulationPnl } from './core/NonHedgeSimulationPnl';
import { EventRow } from './core/types';
import * as fs from 'fs';
import * as path from 'path';

/**
 * BotSimulation - Simple unified entry point
 * Combines data fetching and simulation in one call
 */
export class BotSimulation {
  private dataFetcher: BotDataFetcher;
  
  constructor(chainKey: string = 'base') {
    this.dataFetcher = new BotDataFetcher(chainKey);
  }

  async run(
    botAddress: string,
    startBlock: number,
    endBlock: number,
    chainKey: string = 'base',
    simulationParams: {
      heartbeat?: number,
      deviation?: number,
      poolAddress?: string,
      enableSimulatedHedge?: boolean
    } = {}
  ) {
    console.log(`🚀 Starting bot simulation for ${botAddress}`);
    console.log(`Block range: ${startBlock} to ${endBlock}`);
    
    // Step 1: Fetch data in memory
    const enableHedge = simulationParams.enableSimulatedHedge !== undefined ? simulationParams.enableSimulatedHedge : true;
    const fetchedData = await this.dataFetcher.fetchAndAnalyzeBotData({
      botAddress: botAddress.toLowerCase(),
      startBlock,
      endBlock,
      chainKey,
      isNonHedgeMode: !enableHedge, // Pass non-hedge mode flag for price optimization
      enableFullWalletData: enableHedge // Full wallet data for hedge mode, limited for non-hedge mode
    });
    
    console.log(`✅ Fetched ${fetchedData.transactionData.length} transactions`);
    
    // Step 2: Convert to EventRow format
    const eventRows = this.dataFetcher.convertToEventRows(fetchedData.enhancedTransactionData);
    console.log(`✅ Converted ${eventRows.length} events for simulation`);
    
    // Step 3: Run simulation with in-memory data
    
    if (enableHedge) {
      // Use original hedge simulation
      const simulation = new SimulationPnl(
        startBlock,
        endBlock,
        botAddress,
        simulationParams.heartbeat || 100, 
        simulationParams.deviation || 0.01, 
        chainKey,
        100, // blockCheckInterval
        0.0005, // priceImpactRatio
        0.0005 // hedgeCostRatio
      );
      
      await simulation.runWithData(eventRows);
      return simulation.getSummary();
    } else {
      // Use new simplified non-hedge simulation
      const logsDirectory = path.join(__dirname, 'logs', chainKey, botAddress);
      const nonHedgeSimulation = new NonHedgeSimulationPnl(
        botAddress,
        startBlock,
        endBlock,
        logsDirectory,
        chainKey, // chainName for Parser initialization
        0.0005 // priceImpactRatio for rebalance cost calculation
      );
      
      await nonHedgeSimulation.run(eventRows);
      return { message: 'Non-hedge simulation completed successfully' };
    }
  }

}

// Main execution
async function main() {
  // Configuration parameters 
  const BOT_ADDRESS = '0x9411423bf0705a1edcbaa78845f2c22950225cf9'; 
  const START_BLOCK = 34105327;
  const END_BLOCK = 34106927;
  const CHAIN_KEY = 'base';
  const HEARTBEAT = 600; // Blocks between heartbeat checks
  const DEVIATION = 0.05; // 10% deviation`on threshold
  const enable_simulated_hedge = false; // Disable hedge simulation for this bot
  
  // Initialize and run simulation
  const simulation = new BotSimulation(CHAIN_KEY);
  await simulation.run(
    BOT_ADDRESS, 
    START_BLOCK, 
    END_BLOCK, 
    CHAIN_KEY, 
    {
      heartbeat: HEARTBEAT,
      deviation: DEVIATION,
      enableSimulatedHedge: enable_simulated_hedge
    }
  );
}

if (require.main === module) {
  main();
}
