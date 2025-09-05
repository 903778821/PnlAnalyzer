import { EventRow } from './types';
import { ethers } from 'ethers';
import * as path from 'path';
import dotenv from 'dotenv';
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

// Import IERC20 ABI
import IERC20_JSON from '../../artifacts/contracts/interfaces/IERC20.sol/IERC20.json';
const IERC20_ABI = IERC20_JSON.abi;

export class Parser {
  private provider!: ethers.Provider;
  private chainName!: string;

  constructor(chainName: string) {
    this.chainName = chainName;
    this.initializeProvider();
  }

  private initializeProvider(): void {
    const rpcUrlKey = `${this.chainName.toUpperCase()}_RPC_URL`;
    const rpcUrl = process.env[rpcUrlKey];
    
    if (!rpcUrl) {
      throw new Error(`RPC URL not found in environment variables for chain: ${this.chainName}. Expected key: ${rpcUrlKey}`);
    }
    
    this.provider = new ethers.JsonRpcProvider(rpcUrl);
  }

  public async getTokenSymbol(tokenAddress: string): Promise<string> {
    // Create contract instance and call symbol() function
    const contract = new ethers.Contract(tokenAddress, IERC20_ABI, this.provider);
    const symbol = await contract.symbol();
    return symbol;
  }

  public getTokenPrice(tokenAddress: string, row: EventRow): number {
    if (tokenAddress === row.token0_address) {
      return row.price_token0;
    } else if (tokenAddress === row.token1_address) {
      return row.price_token1;
    } else {
      return 0;
    }
  }

  public calculateTotalAeroSinceBlock(
    eventRows: EventRow[], 
    pool: string, 
    lastBlock: number, 
    currentBlock: number
  ): number {
    return eventRows
      .filter(row => 
        row.pool_address === pool && 
        row.block_number > lastBlock && 
        row.block_number <= currentBlock
      )
      .reduce((sum, row) => sum + (row.amount_aero || 0), 0);
  }

  public calculateTotalTxFeesSinceBlock(
    eventRows: EventRow[], 
    pool: string, 
    lastBlock: number, 
    currentBlock: number
  ): number {
    return eventRows
      .filter(row => 
        row.pool_address === pool && 
        row.block_number > lastBlock && 
        row.block_number <= currentBlock
      )
      .reduce((sum, row) => sum + (row.tx_fee_eth || 0), 0);
  }

  public async discoverAndInitializePools(eventRows: any[], state: any, startBlock: number): Promise<void> {
    const pools = new Set<string>();

    eventRows.forEach(row => {
      if (row.pool_address) {
        pools.add(row.pool_address);
      }
    });

    for (const pool of pools) {
      const firstRowForPool = eventRows.find(row => row.pool_address === pool);
      if (firstRowForPool) {
        await this.setupPoolState(pool, firstRowForPool, state, startBlock);
      }
    }


  }

  public async setupPoolState(pool: string, row: any, state: any, startBlock: number): Promise<void> {
    state.poolTokenMap[pool] = {
      token0: row.token0_address,
      token1: row.token1_address
    };

    state.lpPosition[pool] = {
      [row.token0_address]: 0,
      [row.token1_address]: 0
    };

    state.hedgePosition[pool] = {
      [row.token0_address]: 0,
      [row.token1_address]: 0
    };

    state.lastHedgeBlock[pool] = startBlock;
    state.lastHedgePrice[pool] = {
      [row.token0_address]: 0,
      [row.token1_address]: 0
    };
    state.lastHedgeAeroAmount[pool] = 0;
    state.lastHedgeTxFeeAmount[pool] = 0;

    state.cumulativeAeroEarned[pool] = 0;
    state.cumulativeTxFeesEth[pool] = 0;

    state.tokenSymbols[row.token0_address] = await this.getTokenSymbol(row.token0_address);
    state.tokenSymbols[row.token1_address] = await this.getTokenSymbol(row.token1_address);

    state.wallet[row.token0_address] = 0;
    state.wallet[row.token1_address] = 0;
  }

  public async initializePoolState(
    eventRows: EventRow[], 
    startBlock: number, 
    botContract: string, 
    state: any
  ): Promise<void> {
    // Filter and process the first event to initialize state
    const filteredRows = eventRows.filter(row => 
      row.block_number >= startBlock && row.to_address === botContract
    );

    if (filteredRows.length === 0) {
      throw new Error('No valid events found for initialization');
    }

    const firstRow = filteredRows[0];
    const pool = firstRow.pool_address;

    // Initialize pool state
    state.poolTokenMap[pool] = {
      token0: firstRow.token0_address,
      token1: firstRow.token1_address
    };

    state.lpPosition[pool] = {
      [firstRow.token0_address]: 0,
      [firstRow.token1_address]: 0
    };

    state.hedgePosition[pool] = {
      [firstRow.token0_address]: 0,
      [firstRow.token1_address]: 0
    };

    state.lastHedgeBlock[pool] = startBlock;
    state.lastHedgePrice[pool] = {
      [firstRow.token0_address]: 0,
      [firstRow.token1_address]: 0
    };
    state.lastHedgeAeroAmount[pool] = 0;
    state.lastHedgeTxFeeAmount[pool] = 0;

    state.cumulativeAeroEarned[pool] = 0;
    state.cumulativeTxFeesEth[pool] = 0;

    state.tokenSymbols[firstRow.token0_address] = await this.getTokenSymbol(firstRow.token0_address);
    state.tokenSymbols[firstRow.token1_address] = await this.getTokenSymbol(firstRow.token1_address);

    state.wallet[firstRow.token0_address] = 0;
    state.wallet[firstRow.token1_address] = 0;
  }
}