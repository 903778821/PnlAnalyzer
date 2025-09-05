export const BLOCKCHAIN_CONFIG = {
  TARGET_RPS: 100,
  BLOCK_RANGE_SIZE: 100,
  MAX_TX_HASHES: 16000000,
  DEFAULT_PROCESS_BATCH_SIZE: 25,
  AERO_PRICE_BATCH_SIZE: 100,
  DEFAULT_DELAY_MS: 100,
  DEFAULT_TOKEN_DECIMALS: 18,
  POOL_THRESHOLD_PERCENTAGE: 95,
  BLOCK_TIME_SECONDS: {
    base: 2,
    unichain: 1,
    arbitrum: 0.25,
    optimism: 2
  }
};

export const ADDRESSES = {
  AERO: "0x940181a94A35A4569E4529A3CDfB74e38FD98631",
  USDC: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  WETH: "0x4200000000000000000000000000000000000006"
};

export const EVENT_TOPICS = {
  TRANSFER: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
  COLLECT: "0x70935338e69775456a85ddef226c395fb668b63fa0115f5f20610b388e6ca9c0",
  SWAP: [
    "0x19b47279256b2a23a1665c810c8d55a1758940ee09377d4f8d26497a3577dc83", // Pancake V3
    "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67", // Aerodrome Concentrated, Uniswap V3
    "0x2170c741c41531aec20e7c107c24eecfdd15e69c9bb0a8dd37b1840b9e0b207b", // Balancer
    "0xb3e2773606abfd36b5bd91394b3a54d1398336c65005baf7bf7a05efeffaf75b", // Aerodrome Basic
    "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f ", // Uniswap V4
    "0x121cb44ee54098b1a04743c487e7460d8dd429b27f88b1f4d4767396e1a59f79", // Algebra
  ]
};

export const PATHS = {
  SAVE_FOLDER: "./data",
  ENV_PATH: "../../.env",
  ARTIFACTS_PATH: "../../artifacts/contracts/interfaces"
};

// Pool information interfaces
export interface PoolInfo {
  poolAddress: string;
  token0Address: string;
  token1Address: string;
  symbol0: string;
  symbol1: string;
  interactionCount: number;
  percentage: number;
  protocol?: string; // Protocol type (e.g., 'Aerodrome', 'UniswapV3')
}

export interface PoolAndTokenInfo {
  pool_address: string;
  token0_address: string;
  token1_address: string;
  protocol?: string;
}

// Shared type definitions
export interface TransactionData {
  tx_hash: string;
  block_number: number;
  timestamp: number;
  from_address: string;
  to_address: string;
  pool_address: string;
  protocol?: string; // Protocol type (e.g., 'Aerodrome', 'UniswapV3')
  token0_address: string;
  token1_address: string;
  wallet_amount_token0: number;
  wallet_amount_token1: number;
  eth_balance: number;
  tx_fee_eth: number;
}

export interface TokenAmounts {
  amount0: string;
  amount1: string;
}

export interface LiquidityPositionData {
  add_amount_token0: string;
  add_amount_token1: string;
  remove_amount_token0: string;
  remove_amount_token1: string;
  receive_amount_aero: string;
  collect_amount_token0?: string;
  collect_amount_token1?: string;
  fees_earned_token0?: string;
  fees_earned_token1?: string;
  intermediate_token0_out?: string;
  intermediate_token1_out?: string;
}

export interface TransactionEventData {
  tx_hash: string;
  block_number: number;
  event_type: EventType;
}

export enum EventType {
  ADD = "add",
  REMOVE = "remove",
  ADD_REMOVE_SAME_BLOCK = "add_remove_same_block",
  SWAP = "swap",
  TRANSFER = "transfer",
  NONE = "none"
}

export interface TransactionInfo {
  blockNumber: number;
  timestamp: number;
  from: string;
  to: string;
}

export interface BlockRange {
  start: number;
  end: number;
}

// Swap Analysis Interfaces
export interface TokenInfo {
  address: string;
  decimals: number;
}

export interface SwapResult {
  txHash: string;
  userAddress: string;
  tokenIn: TokenInfo;
  tokenOut: TokenInfo;
  amountIn: string;
  amountOut: string;
}

export interface BaseTransactionData extends TransactionData {
  event_type: string;
}

export interface EnhancedTransactionData extends BaseTransactionData {
  // Existing swap analysis fields
  swap_token_in_address?: string;
  swap_token_out_address?: string;
  swap_amount_in?: string;
  swap_amount_out?: string;
  // New liquidity and price analysis fields
  lp_position_amount_token0?: string;
  lp_position_amount_token1?: string;
  price_token0?: string;
  price_token1?: string;
  aero_price?: string;
  weth_price?: string; // WETH price in USDC
  add_amount_token0?: string;
  add_amount_token1?: string;
  remove_amount_token0?: string;
  remove_amount_token1?: string;
  receive_amount_aero?: string;
  // Collect event amounts for remove events
  collect_amount_token0?: string;
  collect_amount_token1?: string;
  // Fees earned (collect_amount - remove_amount)
  fees_earned_token0?: string;
  fees_earned_token1?: string;
  // Intermediate token out amounts
  intermediate_token0_out?: string;
  intermediate_token1_out?: string;
  // Protocol information
  protocol?: string;
}

export interface BotDataFetcherResult {
  transactionHashes: string[];
  transactionData: TransactionData[];
  enhancedTransactionData: EnhancedTransactionData[];
  eventRows?: any[]; 
  poolInteractions: PoolInfo[];
  eventTypeStatistics: Record<EventType, number>;
  liquidityStatistics: {
    totalLiquidityTransactions: number;
    totalToken0Amount: string;
    totalToken1Amount: string;
  };
}

// Configuration for BotDataFetcher
export interface BotDataFetcherConfig {
  botAddress: string;
  startBlock: number;
  endBlock: number;
  chainKey: string;
  isNonHedgeMode?: boolean;
  enableFullWalletData?: boolean; // Optional flag to enable full wallet data fetching (default: true)
}