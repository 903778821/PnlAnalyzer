export interface EventRow {
  tx_hash: string;
  block_number: number;
  timestamp: number;
  from_address: string;
  to_address: string;
  pool_address: string;
  pool_protocol: string;
  token0_address: string;
  token1_address: string;
  wallet_amount_token0: number;
  wallet_amount_token1: number;
  add_amount_token0: number;
  add_amount_token1: number;
  remove_amount_token0: number;
  remove_amount_token1: number;
  lp_position_amount_token0: number;
  lp_position_amount_token1: number;
  eth_balance: number;
  tx_fee_eth: number;
  price_token0: number;
  price_token1: number;
  event_type: string;
  amount_aero: number;
  aero_price: number;
  weth_price: number; // WETH price in USDC
  // Swap-related fields
  swap_token_in_address?: string;
  swap_token_out_address?: string;
  swap_amount_in: number;
  swap_amount_out: number;
  // Collect event fields
  collect_amount_token0?: number;
  collect_amount_token1?: number;
  // Fees earned fields (collect_amount - remove_amount)
  fees_earned_token0?: number;
  fees_earned_token1?: number;
  // Intermediate token out amounts
  intermediate_token0_out?: number;
  intermediate_token1_out?: number;
}

export interface TokenBalance {
  [token: string]: number;
}

export interface PoolTokenBalance {
  [pool: string]: TokenBalance;
}

export interface PoolTokenPair {
  token0: string;
  token1: string;
}

export interface HedgeLog {
  block: number;
  pool: string;
  delta_token0: number;
  delta_token1: number;
  cost_usd_equiv: number;
  hedge_pnl_usd_since_last: number;
  deviation_token0_pct: number;
  deviation_token1_pct: number;
  trigger_reason: string;
}

// Rebalance strategy classification types
export type RebalanceReason = 'inventory_rebalance' | 'hedge_match' | 'external_swap' | 'unknown' | 'intermediate_token_outflow' | 'no_intermediate_outflow' | 'insignificant_outflow' | 'intermediate_token_outflow_rebalance' | 'not_lp_event' | 'initial_rebalance' | 'inventory_imbalance' | 'within_threshold' | 'initial_inventory_set' | 'inventory_deviation' | 'no_report_printer';

export interface RebalanceLog {
  block: number;
  pool: string;
  token0: string;
  token1: string;
  swap_delta_token0: number;
  swap_delta_token1: number;
  swap_notional: number;
  cost_usd_equiv: number;
  reason: RebalanceReason;
}

export interface IntermediateTokenOutflowLog {
  block: number;
  pool: string;
  token0: string;
  token1: string;
  intermediate_token0_out: number;
  intermediate_token1_out: number;
  hedge_reduction_token0: number;
  hedge_reduction_token1: number;
  notional_value: number;
  cost_usd_equiv: number;
}

export interface DetailedInventorySnapshot {
  // Block and time info
  block_number: number;
  timestamp: number;
  tx_hash: string;
  event_type: string;
  
  // Pool and token info
  pool_address: string;
  token0_address: string;
  token1_address: string;
  token0_symbol: string;
  token1_symbol: string;
  
  // Bot total inventory (wallet + LP positions across all pools)
  bot_total_inventory_token0: number;
  bot_total_inventory_token1: number;
  
  // Wallet holdings (free tokens not in LP)
  wallet_token0: number;
  wallet_token1: number;
  wallet_eth_balance: number;
  
  // Active LP position in this specific pool
  active_lp_token0_amount: number;
  active_lp_token1_amount: number;
  active_lp_pool_address: string;
  
  // Hedge position for this pool
  hedge_position_token0: number;
  hedge_position_token1: number;
  hedge_last_update_block: number;
  
  // Deviation tracking
  current_deviation_token0_pct: number;
  current_deviation_token1_pct: number;
  deviation_threshold_pct: number;
  
  // Price information
  token0_price_usd: number;
  token1_price_usd: number;
  eth_price_usd: number;
  aero_price_usd: number;
  
  // AERO rewards tracking
  cumulative_aero_earned: number;
  aero_earned_since_last_hedge: number;
  
  // Transaction fees tracking
  cumulative_tx_fees_eth: number;
  tx_fees_eth_since_last_hedge: number;
  current_tx_fee_eth: number;
  
  // Event specific amounts (for this transaction)
  event_amount_token0: number;
  event_amount_token1: number;
  event_add_amount_token0: number;
  event_add_amount_token1: number;
  event_remove_amount_token0: number;
  event_remove_amount_token1: number;
  
  // Intermediate token outflow
  intermediate_token0_out: number;
  intermediate_token1_out: number;
  
  // LP position changes
  lp_position_change_token0: number;
  lp_position_change_token1: number;
  
  // Total value calculations
  total_inventory_value_usd_current_prices: number;
  wallet_value_usd_current_prices: number;
  lp_value_usd_current_prices: number;
  hedge_value_usd_current_prices: number;
  
  // Status flags
  is_hedge_triggered: boolean;
  hedge_trigger_reason: string;
  blocks_since_last_hedge: number;
}

export interface SimulationState {
  poolTokenMap: { [pool: string]: PoolTokenPair };
  wallet: TokenBalance;
  lpPosition: PoolTokenBalance;
  hedgePosition: PoolTokenBalance;
  initialHedgePosition: TokenBalance; // T0 hedge position for ratio calculations
  lastHedgeBlock: { [pool: string]: number };
  initialHedgeBlock: { [pool: string]: number };
  lastHedgePrice: { [pool: string]: TokenBalance };
  initialHedgePrice: { [pool: string]: TokenBalance }; // Initial hedge prices for floating PnL calculation
  lastHedgeTokenAmount: { [pool: string]: { token0: number, token1: number } };
  initialInventory: PoolTokenBalance;
  lastHedgeAeroAmount: { [pool: string]: number };
  lastHedgeTxFeeAmount: { [pool: string]: number };
  lastHedgeValue: { [pool: string]: number };
  cumulativeAeroEarned: { [pool: string]: number };
  cumulativeTxFeesEth: { [pool: string]: number };
  tokenSymbols: { [address: string]: string };
  
  // NEW: Historical state snapshots for weighted average price calculation
  historicalSnapshots?: { [blockNumber: number]: { [pool: string]: { wallet0: number, wallet1: number, lp0: number, lp1: number } } };
}

export interface PositionChange {
  delta0: number;
  delta1: number;
}

export interface HedgeContext {
  pool: string;
  block: number;
  delta0: number;
  delta1: number;
  price0: number;
  price1: number;
  row: EventRow;
  currentTotal0: number;
  currentTotal1: number;
  beforeHedge0: number;
  beforeHedge1: number;
  deviation0Pct: number;
  deviation1Pct: number;
  state: SimulationState;
  triggerReason: string;
}