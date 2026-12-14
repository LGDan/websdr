declare module '@axonkit/audio-codecs-js/wasm/fdk-aac.js' {
  export interface FdkAacWasmModule {
    _decoder_init(transportType: number): number;
    _decoder_set_config(confPtr: number, confSize: number): number;
    _decoder_decode(
      aacPtr: number,
      aacSize: number,
      pcmPtr: number,
      pcmSizePtr: number,
      channelsPtr: number,
      sampleRatePtr: number,
    ): number;
    _decoder_close(): void;
    _malloc(size: number): number;
    _free(ptr: number): void;
    HEAPU8: Uint8Array;
    HEAP16: Int16Array;
    HEAP32: Int32Array;
  }

  export default function createFdkAacModule(options?: {
    locateFile?: (path: string) => string;
    wasmBinary?: Uint8Array | ArrayBuffer;
  }): Promise<FdkAacWasmModule>;
}
