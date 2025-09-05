import winston from 'winston';
import path from 'path';
import { appendFileSync } from 'fs';

export enum LogLevel {
  ERROR = 'error',           // Critical errors
  WARN = 'warn',             // Warning messages
  SYSTEM = 'system',         // System-level information (initialization, data loading, etc.)
  HEDGE = 'hedge',           // Hedge operation related
  LP = 'lp',                 // LP operation related (add/remove liquidity)
  STATE = 'state',           // State transitions
  REPORT = 'report'          // Reports and summaries
}

export class Logger {
  private static instance: Logger;
  private logger: winston.Logger;
  private simulationLogFile?: string;
  private detailedLogFile?: string;
  private stateLogFile?: string;

  // Add custom logging methods
  public system: (message: string, meta?: any) => winston.Logger;
  public hedge: (message: string, meta?: any) => winston.Logger;
  public lp: (message: string, meta?: any) => winston.Logger;
  public state: (message: string, meta?: any) => winston.Logger;
  public report: (message: string, meta?: any) => winston.Logger;

  private constructor() {
    // Create Winston logger instance with only console output
    this.logger = winston.createLogger({
      level: 'info',
      format: winston.format.combine(
        winston.format.errors({ stack: true }),
        winston.format.printf(info => {
          // Only output message content, without any metadata
          return `${info.level}: ${info.message}`;
        })
      ),
      transports: [
        // Console output with colors
        new winston.transports.Console({
          format: winston.format.combine(
            winston.format.colorize(),
            winston.format.printf(info => {
              // Console output also only shows message content, without metadata
              return `${info.level}: ${info.message}`;
            })
          )
        })
      ]
    });

    // Store original Winston methods
    const originalLoggerInfo = this.logger.info;
    const originalLoggerWarn = this.logger.warn;
    const originalLoggerError = this.logger.error;
    const originalLoggerDebug = this.logger.debug;

    // Override standard methods
    this.logger.info = (message: any, ...meta: any[]) => {
      this.writeToBusinessLog('system', message); // Map info to system
      return originalLoggerInfo.call(this.logger, message, ...(meta as []));
    };

    this.logger.warn = (message: any, ...meta: any[]) => {
      this.writeToBusinessLog('warn', message);
      return originalLoggerWarn.call(this.logger, message, ...(meta as []));
    };

    this.logger.error = (message: any, ...meta: any[]) => {
      this.writeToBusinessLog('error', message);
      return originalLoggerError.call(this.logger, message, ...(meta as []));
    };

    this.logger.debug = (message: any, ...meta: any[]) => {
      this.writeToBusinessLog('lp', message); // Map debug to lp by default
      return originalLoggerDebug.call(this.logger, message, ...(meta as []));
    };
    
    // Initialize custom business logging methods
    this.system = (message: string, meta?: any) => {
      this.writeToBusinessLog('system', message);
      // Directly call Winston methods without adding prefix (already added in business log)
      this.logger.info(message);
      return this.logger;
    };
    
    this.hedge = (message: string, meta?: any) => {
      this.writeToBusinessLog('hedge', message);
      this.logger.info(message);
      return this.logger;
    };
    
    this.lp = (message: string, meta?: any) => {
      this.writeToBusinessLog('lp', message);
      this.logger.debug(message);
      return this.logger;
    };
    
    this.state = (message: string, meta?: any) => {
      this.writeToBusinessLog('state', message);
      this.logger.debug(message);
      return this.logger;
    };
    
    this.report = (message: string, meta?: any) => {
      this.writeToBusinessLog('report', message);
      this.logger.info(message);
      return this.logger;
    };
  }

  public static getInstance(): Logger {
    if (!Logger.instance) {
      Logger.instance = new Logger();
    }
    return Logger.instance;
  }

  public info(message: string, meta?: any): void {
    this.logger.info(message, meta);
  }

  public warn(message: string, meta?: any): void {
    this.logger.warn(message, meta);
  }

  public error(message: string, error?: Error | any): void {
    if (error instanceof Error) {
      this.logger.error(message, { error: error.message, stack: error.stack });
    } else {
      this.logger.error(message, error);
    }
  }

  public debug(message: string, meta?: any): void {
    this.logger.debug(message, meta);
  }

  // Set log level dynamically
  public setLevel(level: LogLevel): void {
    this.logger.level = level;
  }

  // Create child logger with specific context
  public child(defaultMeta: any): winston.Logger {
    return this.logger.child(defaultMeta);
  }

  // Get logs directory path
  public getLogsDirectory(): string {
    return path.join(__dirname, '..', 'logs');
  }

  // Set business log files to integrate Winston logs with existing business logs
  public setBusinessLogFiles(simulationLogFile: string, detailedLogFile: string, stateLogFile: string): void {
    this.simulationLogFile = simulationLogFile;
    this.detailedLogFile = detailedLogFile;
    this.stateLogFile = stateLogFile;
  }

  // Write to business log files directly using the same format as ReportPrinter
  private writeToBusinessLog(level: string, message: string): void {
    if (!this.simulationLogFile) return;

    // Add the level prefix to the message if it doesn't already have it
    const levelPrefix = `[${level.toUpperCase()}]`;
    const prefixedMessage = message.startsWith(levelPrefix) ? message : `${levelPrefix} ${message}`;
    const formattedMessage = `${prefixedMessage}\n`;

    // Always write to simulation log
    try {
      appendFileSync(this.simulationLogFile, formattedMessage);
    } catch (err) {
      console.error(`Failed to write to simulation log: ${err}`);
    }

    // Write debug logs to detailed log
    if (level === 'debug' && this.detailedLogFile) {
      try {
        appendFileSync(this.detailedLogFile, formattedMessage);
      } catch (err) {
        console.error(`Failed to write to detailed log: ${err}`);
      }
    }

    // Write errors to all logs
    if (level === 'error') {
      if (this.detailedLogFile) {
        try {
          appendFileSync(this.detailedLogFile, formattedMessage);
        } catch (err) {
          console.error(`Failed to write to detailed log: ${err}`);
        }
      }

      if (this.stateLogFile) {
        try {
          appendFileSync(this.stateLogFile, formattedMessage);
        } catch (err) {
          console.error(`Failed to write to state log: ${err}`);
        }
      }
    }
  }
}

// Export singleton instance
export const logger = Logger.getInstance();

// Export convenience methods with business-specific log levels
export const log = {
  // Standard levels (mapped to appropriate business levels)
  error: (message: string, error?: Error | any) => logger.error(message, error),
  warn: (message: string, meta?: any) => logger.warn(message, meta),
  
  // Business-specific levels
  system: (message: string, meta?: any) => logger.system(message, meta),  // System-level information
  hedge: (message: string, meta?: any) => logger.hedge(message, meta),    // Hedge operations
  lp: (message: string, meta?: any) => logger.lp(message, meta),          // LP operations
  state: (message: string, meta?: any) => logger.state(message, meta),    // State transitions
  report: (message: string, meta?: any) => logger.report(message, meta),  // Reports and summaries
  info: (message: string, meta?: any) => logger.system(message, meta),
  debug: (message: string, meta?: any) => logger.lp(message, meta),
};
