// Interfaces
export interface IPoolConfig {
  address: string;
  type: string;
  fee: string;
}

export interface IEventConfig {
  name: string;
}

export interface IChainConfig {
  rpcUrl: string;
  blockTimeSeconds: number;
  scanHours: number;
  poolConfigs: IPoolConfig[];
  eventConfigs: Record<string, IEventConfig[]>;
  chainName: string;
  blockBatchSize: number; // Block batch size for scanning
};

// Chain configurations
export const CHAIN_CONFIGS: Record<string, IChainConfig> = {
  // Base chain configuration
  base: {
    rpcUrl: " ",
    blockTimeSeconds: 2,
    scanHours: 24, // 1 day
    poolConfigs: [
      // Aerodrome USDC/WETH
      { address: "0xb2cc224c1c9feE385f8ad6a55b4d94E92359DC59", type: "Aerodrome", fee: "CV-100" },

      // Uniswap V3 USDC/WETH 
      { address: "0x6c561B446416E1A00E8E93E221854d6eA4171372", type: "UniV3", fee: "0.3%" },
    ],
    eventConfigs: {
      "Aero": [{name: "Mint"}, {name: "Burn"}],
      "UniV3": [{name: "Mint"}, {name: "Burn"}]
    },
    chainName: "base",
    blockBatchSize: 2000 // Default block batch size for Base chain
  },
  
  // Unichain configuration
  unichain: {
    rpcUrl: " ",
    blockTimeSeconds: 1,
    scanHours: 24, // 1 day
    poolConfigs: [
      // Uniswap V3 USDC/WETH
      { address: "0x65081CB48d74A32e9CCfED75164b8c09972DBcF1", type: "UniV3", fee: "0.05%" },
      
      // Uniswap V4
      { address: "0x1F98400000000000000000000000000000000004", type: "UniV4", fee: "" }
    ],
    eventConfigs: {
      "UniV3": [{name: "Mint"}, {name: "Burn"}],
      "UniV4": [{name: "ModifyLiquidity"}]
    },
    chainName: "unichain",
    blockBatchSize: 2000 // Smaller block batch size for Unichain due to higher transaction density
  },
  
  // Arbitrum configuration
  arbitrum: {
    rpcUrl: " ",
    blockTimeSeconds: 0.25,
    scanHours: 24, // 1 day
    poolConfigs: [
      // Uniswap V3 USDC/WETH
      { address: "0xC6962004f452bE9203591991D15f6b388e09E8D0", type: "UniV3", fee: "0.05%" },
    ],
    eventConfigs: {
      "UniV3": [{name: "Mint"}, {name: "Burn"}]
    },
    chainName: "arbitrum",
    blockBatchSize: 2000 // Larger block batch size for Arbitrum due to faster block times
  },

  // Optimism configuration
  optimism: {
    rpcUrl: " ",
    blockTimeSeconds: 2,
    scanHours: 24, // 1 day
    poolConfigs: [
      // Uniswap V3 USDC/WETH
        // Uniswap V3 USDC/WETH different fee rates - Optimism
    { address: "0x1fb3cf6e48F1E7B10213E7b6d87D4c073C7Fdb7b", type: "UniV3", fee: "0.05%" },
    { address: "0xc1738D90E2E26C35784A0d3E3d8A9f795074bcA4", type: "UniV3", fee: "0.3%" },
    { address: "0xd4CB5566b5C16eF2f4A08b1438052013171212A2", type: "UniV3", fee: "1%" },
    // Velodrome (Aerodrome)
    { address: "0x478946BcD4a5a22b316470F5486fAfb928C0bA25", type: "Velodrome", fee: "" },
    ],
    eventConfigs: {
      "UniV3": [{name: "Mint"}, {name: "Burn"}],
      "Velodrome": [{name: "Mint"}, {name: "Burn"}]
    },
    chainName: "optimism",
    blockBatchSize: 2000 // Default block batch size for Optimism
  }
};
