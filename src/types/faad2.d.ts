declare module '@ecliptia/faad2-wasm' {
  export interface Faad2WasmModule {
    HEAPU8: Uint8Array;
    _malloc(size: number): number;
    _free(ptr: number): void;
    _get_faad_capabilities(): number;
    _create_decoder(ascPtr: number, ascLen: number): number;
    _destroy_decoder(handle: number): void;
    _decode_frame_handle(
      handle: number,
      inPtr: number,
      inLen: number,
      arg3: number,
      arg4: number,
    ): number;
    _get_last_decoded_ptr(): number;
  }

  export default function Faad2ModuleFactory(options?: {
    locateFile?: (path: string) => string;
    wasmBinary?: Uint8Array | ArrayBuffer;
  }): Promise<Faad2WasmModule>;
}
