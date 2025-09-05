import dotenv from 'dotenv';
dotenv.config();

import { BotDataFetcher } from '../dataprocessors/BotDataFetcher';
import { EventRow } from '../core/types';

/**
 * Test script to verify the BotDataFetcher's ability to directly return EventRow data
 */
async function testEventRowFetcher() {
  console.log('🧪 Testing BotDataFetcher EventRow conversion...');
  
  // Test parameters
  const botAddress = '0x7a16fF8270133F063aAb6C9977183D9e72835428';
  const startBlock = 7550000;
  const endBlock = 7551000;
  const chainKey = 'base';
  
  try {
    // Create fetcher instance
    const fetcher = new BotDataFetcher(chainKey);
    
    // Fetch data directly as EventRow[]
    console.log(`Fetching data for bot ${botAddress} from block ${startBlock} to ${endBlock}...`);
    const eventRows = await fetcher.fetchEventRows(botAddress, startBlock, endBlock, chainKey);
    
    // Log results
    console.log(`✅ Successfully fetched ${eventRows.length} EventRow records`);
    
    // Verify data types
    if (eventRows.length > 0) {
      const sample = eventRows[0];
      console.log('\n📊 Sample EventRow data types:');
      
      // Check numeric fields
      console.log(`block_number: ${typeof sample.block_number} (${sample.block_number})`);
      console.log(`timestamp: ${typeof sample.timestamp} (${sample.timestamp})`);
      console.log(`add_amount_token0: ${typeof sample.add_amount_token0} (${sample.add_amount_token0})`);
      console.log(`amount_aero: ${typeof sample.amount_aero} (${sample.amount_aero})`);
      console.log(`price_token0: ${typeof sample.price_token0} (${sample.price_token0})`);
      
      // Check string fields
      console.log(`tx_hash: ${typeof sample.tx_hash} (${sample.tx_hash.substring(0, 10)}...)`);
      console.log(`event_type: ${typeof sample.event_type} (${sample.event_type})`);
      
      // Print full sample for reference
      console.log('\n📝 Full sample EventRow:');
      console.log(JSON.stringify(sample, null, 2));
    }
    
  } catch (error) {
    console.error('❌ Error testing EventRow fetcher:', error);
  }
}

// Run the test
testEventRowFetcher().catch(console.error);
