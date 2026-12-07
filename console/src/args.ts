import { parseProductDirs, type ProductDirs } from './config.js';

export interface CliArgs {
  root?: string;
  port?: number;
  token?: string;
  host?: string;
  webRoot?: string;
  rulesRoot?: string;
  productDirs?: ProductDirs;
  writeInstance: boolean;
}

function value(argv: string[], index: number, flag: string): string {
  const next = argv[index + 1];
  if (next === undefined) {
    throw new Error(`missing value for ${flag}`);
  }
  return next;
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { writeInstance: true };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    switch (flag) {
      case '--root':
        args.root = value(argv, index, flag);
        index += 1;
        break;
      case '--web-root':
        args.webRoot = value(argv, index, flag);
        index += 1;
        break;
      case '--rules-root':
        args.rulesRoot = value(argv, index, flag);
        index += 1;
        break;
      case '--product-dirs':
        args.productDirs = parseProductDirs(value(argv, index, flag));
        index += 1;
        break;
      case '--token':
        args.token = value(argv, index, flag);
        index += 1;
        break;
      case '--port': {
        const raw = value(argv, index, flag);
        const port = Number(raw);
        if (!Number.isInteger(port) || port < 0 || port > 65535) {
          throw new Error(`invalid port: ${raw}`);
        }
        args.port = port;
        index += 1;
        break;
      }
      case '--host': {
        const host = value(argv, index, flag);
        if (!host.trim()) {
          throw new Error('invalid host');
        }
        args.host = host;
        index += 1;
        break;
      }
      case '--no-instance':
        args.writeInstance = false;
        break;
      default:
        throw new Error(`unknown argument: ${flag}`);
    }
  }
  return args;
}
