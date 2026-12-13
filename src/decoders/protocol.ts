import type {
  BurstDiagnostic,
  DecodedPacket,
  IqBurstCapture,
  LoraDecoderConfig,
} from './types';

export type DecoderWorkerInbound =
  | { type: 'config'; lora: LoraDecoderConfig }
  | { type: 'burst'; burst: IqBurstCapture }
  | { type: 'runLoopback'; kind: 'meshtastic' | 'lorawan' };

export type DecoderWorkerOutbound =
  | { type: 'packets'; packets: DecodedPacket[]; burstId: string; durationMs: number }
  | {
      type: 'burstEvaluated';
      burstId: string;
      decodedCount: number;
      durationMs: number;
      diagnostic: BurstDiagnostic;
    };
