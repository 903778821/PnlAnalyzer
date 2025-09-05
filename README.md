# EVM LP Bot Analyzer

A  tool for analyzing liquidity pool bot activity on EVM-compatible blockchains. This project provides simulation capabilities to analyze LP bot performance with and without hedging strategies.

## Overview

The EVM LP Bot Analyzer is designed to fetch historical transaction data for liquidity pool bots, process the data, and run simulations to analyze performance. The project supports two simulation modes:

1. **Hedge Simulation**: Analyzes bot performance with parameterized hedging strategies based on heartbeat and deviation triggers
2. **Non-Hedge Simulation**: Analyzes bot performance using rebalance-based position balancing without external hedging strategies

## Project Structure

### Core Components

#### Entry Point
- `BotSimulation.ts`: The unified entry point that orchestrates data fetching and simulation execution

#### Simulation Modules

**Hedge Simulation Files:**
- `EventHandler.ts`: Processes events and manages event flow in the simulation
- `HedgeManager.ts`: Implements hedging logic and triggers
- `Logger.ts`: Handles structured logging across the application
- `PnlCalculator.ts`: Calculates profit and loss metrics
- `RebalanceManager.ts`: Manages rebalancing operations
- `ReportPrinter.ts`: Generates detailed reports and logs for hedge simulation
- `SimulationPnl.ts`: Core hedge simulation class that coordinates all components

**Non-Hedge Simulation Files:**
- `NonHedgeReportPrinter.ts`: Generates reports for non-hedge simulation
- `NonHedgeRebalanceManager.ts`: Manages rebalancing logic specific to non-hedge simulation
- `NonHedgeSimulationPnl.ts`: Implements simplified simulation without hedging

**Common/Shared Files:**
- `Parser.ts`: Handles data parsing and initialization
- `types.ts`: Defines TypeScript interfaces and types used across the project

#### Data Processing Files
- `BotDataFetcher.ts`: Core orchestrator for data fetching and processing pipeline
- `Constants.ts`: Defines shared configuration constants and interfaces
- `EventLabeler.ts`: Analyzes transaction logs to determine event types
- `LiquidityExtractor.ts`: Extracts liquidity position data from transactions
- `PoolInteractionAnalyzer.ts`: Identifies pool interactions by address
- `PriceAnalyzer.ts`: Calculates token prices at specific blocks
- `SharedUtils.ts`: Provides common utility functions and base classes
- `SwapAnalyzer.ts`: Analyzes swap events to determine token flow
- `TransactionAnalyzer.ts`: Processes transaction data for balances and costs

### Data Flow

1. `BotSimulation` initiates the process by configuring parameters
2. `BotDataFetcher` retrieves and processes transaction data
3. Data is converted to `EventRow` format for simulation
4. Either `SimulationPnl` (hedge) or `NonHedgeSimulationPnl` (non-hedge) runs the simulation
5. Results are logged and reported via the respective report printers

## Setup

### Prerequisites

- PRC Node Access to EVM blockchain RPC endpoints

### Installation

```bash
# Install dependencies
npm install

# Set up environment variables (optional)
cp .env.example .env
# Edit .env with your API keys and RPC URLs
```

## Usage

### Finding Active LP Bots

Before running simulations, you may want to identify active LP bots on a specific chain. The `LpEventCounterRunner` tool scans the blockchain for addresses that frequently add or remove liquidity.

#### Standard Mode 

The standard mode uses the configured pool ABIs to parse events based on the `poolConfigs` and `eventConfigs` in `chainConfigs.ts`:

```bash
# Scan for active LP bots on Base chain using ABI parsing
npx ts-node analyzer/LpEventCounterRunner.ts base
```

This mode:
1. Uses the pool configurations defined in `chainConfigs.ts`
2. Loads the appropriate ABIs for each pool type (UniV3, Velodrome, etc.)
3. Parses events according to the event configurations for each pool type
4. Outputs results to `analyzer/data/lp_event_counter_[chain].csv`

#### Topic Hash Mode (Direct Event Scanning)

For faster scanning, you can use the `--mint-burn` flag which directly scans for event topic hashes:

```bash
# Scan for active LP bots on Base chain using topic hashes
npx ts-node analyzer/LpEventCounterRunner.ts base --mint-burn
```

This mode:
1. Scans all liquidity pools on the specified chain
2. Counts Mint (add liquidity), Burn (remove liquidity) and ModifyLiquidity events for each address over a 24-hour period
   - For Unichain, it tracks ModifyLiquidity events for UniV4 pools
3. Outputs results to `analyzer/data/mint_burn_bot_stats_[chain].csv` with columns:
   - Bot address
   - Number of mint/burn/modifyLiquidity events
   - Total event count

Both modes help identify the most active LP bots for further analysis with the simulation tools.

## Getting Started with the Code

### Understanding the Business Logic

Here's a recommended reading path:

1. **Start with the entry point**:
   - `BotSimulation.ts` - The main orchestrator that shows how data fetching and simulation are connected

2. **Data processing pipeline**:
   - `dataprocessors/BotDataFetcher.ts` - Understand how transaction data is retrieved and processed

3. **Core simulation logic**:
   - `core/NonHedgeSimulationPnl.ts` - The parallel implementation for non-hedge simulation
   - `core/SimulationPnl.ts` - The central class for hedge simulation that coordinates all components

4. **Key business logic components**:
   - `core/NonHedgeRebalanceManager.ts` - Manages rebalancing logic specific to non-hedge simulation
   - `core/NonHedgeReportPrinter.ts` - Handles logging, PnL calculation and reporting for non-hedge simulation mode
   - `core/HedgeManager.ts` - Contains the core hedging strategy implementation
   - `core/EventHandler.ts` - Shows how different events are processed in the hedge-mode simulation
   - `core/PnlCalculator.ts` - Implements the PnL calculation methodology


### Hedge vs Non-Hedge Implementation

The codebase maintains a separation between hedge and non-hedge simulation logic:

- **Hedge simulation** is implemented in the core files (`SimulationPnl.ts`, `HedgeManager.ts`, etc.)
- **Non-hedge simulation** is implemented in dedicated files with the `NonHedge` prefix

This separation allows for independent development and testing of both simulation modes while sharing common utilities and data structures.


### Running the Simulation

The main entry point for running simulations is `BotSimulation.ts`. You can run it with various parameters to configure the simulation:

```typescript
// Example usage

async function main() {
  // Configuration parameters 
  const BOT_ADDRESS = '0x03a520b32256EBa39998e246cdF6f2B50e4EacBc';
  const START_BLOCK = 34105327;
  const END_BLOCK = 34148527;
  const CHAIN_KEY = 'base';
  const HEARTBEAT = 1000; // Blocks between heartbeat checks
  const DEVIATION = 0.1; // 10% deviation`on threshold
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

main().catch(console.error);
```

You can run this directly with:

```bash
npx ts-node analyzer/BotSimulation.ts
```

### Configuration Parameters

- **botAddress**: The address of the LP bot to analyze
- **startBlock**: The block number to start analysis from
- **endBlock**: The block number to end analysis at
- **chainKey**: The blockchain to analyze (e.g., 'base', 'arbitrum')
- **simulationParams**:
  - **heartbeat**: Number of blocks between hedge checks
  - **deviation**: Threshold percentage that triggers hedging
  - **poolAddress**: Optional specific pool address to analyze
  - **enableSimulatedHedge**: Toggle between hedge and non-hedge simulation

### Environment Variables

The following environment variables may be required:

- `ETHERSCAN_V2_API_KEY`: For transaction data fetching
- `RPC_URL_BASE`, `RPC_URL_ARBITRUM`, etc.: RPC endpoints for different chains

## Parameterized Simulation Methodology

### Simulation Methodologies

#### Hedge Simulation

The hedge simulation is based on the assumption that active LP bots should maintain delta-neutrality. The simulation uses two key parameters:

- **Heartbeat**: Number of blocks since the previous hedge operation
- **Deviation**: Maximum percentage change in the bot wallet's LP token holdings, measured against its holdings at the time of the previous hedge operation

#### Non-Hedge Simulation

The non-hedge simulation performs an initial hedge based on the starting position, then tracks bot performance without any subsequent external hedging operations.

### PnL Calculation Methodology

#### Net PnL Formula

The core Net PnL calculation formula used in the simulation is:

```
Net PnL = Total Value Change + Hedge Floating PnL + AERO Rewards - Tx Fees - Rebalance Cost - Hedge Cost
```

#### Component Breakdown

- **Total Value Change**: The difference in portfolio value between current and initial positions at current market prices
- **Hedge Floating PnL**: Profit/loss from hedge positions (difference between hedge entry price and current market price)
- **AERO Rewards**: Value of AERO tokens earned as liquidity provider rewards
- **Tx Fees**: Gas costs for all transactions executed during the simulation period
- **Rebalance Cost**: Trading fees incurred during rebalancing operations (typically 0.05% of trade volume)
- **Hedge Cost**: Initial cost to establish hedge positions (typically 0.05% of hedged amount, excluding stablecoins)

#### Calculation Process of Hedge Simulation

The PnL calculation follows these steps:

1. **Initialization**: At a starting block T, record the contract's token0 and token1 balance
   - Assume token1 exposure is fully hedged at this point (delta = 0)

2. **Event Simulation**: Replay all actual events that change token0/token1 balances:
   - LP additions/removals
   - External swaps affecting the pool
   - Rebalancing between assets
   - Track token0/token1/AERO prices at block-level granularity

3. **Hedge Triggering**: Based on heartbeat and deviation parameters:
   - When conditions are met, trigger a hedge action
   - After hedging, token1 delta should return to zero
   - Calculate realized PnL based on the effective average exchange rate within the window
   - Convert AERO rewards at the time of hedging

4. **State Management**: Throughout simulation, maintain state information:
   - Current delta
   - Last hedge block
   - Token balances
   - Cumulative PnL


### Simulation Logs

The simulation generates several log files:

- **Hedge Mode**:
  - `state_transitions_[timestamp].log`: Detailed state changes and hedge triggers
  - `pnl_results_[timestamp].log`: PnL calculations at each hedge point

- **Non-Hedge Mode**:
  - `nonhedge_state_[timestamp].log`: State transitions without hedging
  - `nonhedge_pnl_[timestamp].log`: PnL calculations for non-hedge simulation

#### Sample Non-Hedge Mode Logs

For reference, sample 24-hour Non-Hedge Mode logs are available for different market conditions:
- Rising market conditions
- Falling market conditions  
- Sideways market conditions

These logs demonstrate the simulation output format and can be found at: https://drive.google.com/drive/folders/1Z7QlZD6z_tMtENxqhjLZtOARM_rcOtdK?usp=drive_link


## Development

### Running Tests

```bash
npx mocha --require ts-node/register analyzer/tests/SwapAnalyzer.test.ts analyzer/tests/LiquidityExtractor.test.ts analyzer/tests/PriceAnalyzer.test.ts analyzer/tests/BotDataFetcher.test.ts
```

### Adding Support for New Chains

Update `chainConfigs.ts` in the utils directory to add support for additional EVM chains.


## Known Issues and Limitations

The project is actively under development and has several known limitations:

### 1. Multi-Chain Compatibility
The current implementation is primarily optimized for the Base chain. Although configurations exist for Arbitrum, Optimism, and Unichain, full compatibility and testing remain to be completed.

### 2. Rebalance Logic Optimization
The rebalance handling logic between hedge and non-hedge simulation modes requires further optimization. 

### 3. Event Data Architecture
The codebase still relies on a CSV-backed EventRow abstraction that aggregates all parsed event data. A cleaner design would model state-transition actions (add, remove, swap, etc.) as first-class types instead of routing everything through EventRow.

### 4. Test Coverage
Comprehensive automated test files are currently missing. While some individual component tests exist (e.g., SwapAnalyzer.test.ts, PriceAnalyzer.test.ts), full end-to-end integration tests and systematic test coverage across all simulation modes are needed.

## Tech Stack

- TypeScript
- Ethers.js (v6.15.0)
- Hardhat (for contract interactions)
- Winston (for logging)


