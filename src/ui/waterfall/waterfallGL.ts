import type { ColormapName } from '../../types/sdr';
import { getColormapLut } from './colormaps';

const VERTEX_SHADER_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  // Flip Y so UV.y = 0 is the top (newest waterfall row)
  v_uv.y = 1.0 - v_uv.y;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_waterfall;
uniform sampler2D u_colormap;
uniform float u_rowOffset;
uniform float u_viewStart;
uniform float u_viewSpan;
uniform float u_minDb;
uniform float u_maxDb;
uniform float u_isNormalizedR8;

void main() {
  float u = u_viewStart + v_uv.x * u_viewSpan;
  if (u < 0.0 || u > 1.0) {
    outColor = vec4(0.03, 0.04, 0.07, 1.0);
    return;
  }
  // Ring buffer: newest row sits at top (v_uv.y == 0)
  float v = fract(u_rowOffset - v_uv.y);
  float rawVal = texture(u_waterfall, vec2(u, v)).r;
  float db = mix(rawVal, rawVal * 160.0 - 150.0, u_isNormalizedR8);
  float range = max(1.0, u_maxDb - u_minDb);
  float norm = clamp((db - u_minDb) / range, 0.0, 1.0);
  outColor = texture(u_colormap, vec2(norm, 0.5));
}
`;

export interface WaterfallRenderParams {
  minDb: number;
  maxDb: number;
  viewStart: number; // 0..1
  viewSpan: number; // 0..1 (1 / zoom)
}

/**
 * GPU-accelerated WebGL2 scrolling waterfall renderer.
 *
 * Stores raw dBFS history rows inside a ring-buffer 2D texture so changing contrast
 * (minDb / maxDb), colormap, zoom, or pan updates the entire history at 60 FPS
 * via shader uniforms without redrawing pixels on the CPU.
 */
export class WaterfallGlRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly waterfallTex: WebGLTexture;
  private readonly colormapTex: WebGLTexture;

  private readonly uRowOffset: WebGLUniformLocation;
  private readonly uViewStart: WebGLUniformLocation;
  private readonly uViewSpan: WebGLUniformLocation;
  private readonly uMinDb: WebGLUniformLocation;
  private readonly uMaxDb: WebGLUniformLocation;
  private readonly uIsNormalizedR8: WebGLUniformLocation;

  private readonly historyRows: number;
  private fftBins: number;
  private writeRow = 0;
  private useR8Fallback = false;
  private r8Scratch = new Uint8Array(0);
  private currentColormap: ColormapName = 'classic';

  constructor(canvas: HTMLCanvasElement, initialFftBins: number, historyRows = 512) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error('WebGL2 context unavailable');
    }
    this.gl = gl;
    this.historyRows = historyRows;
    this.fftBins = initialFftBins;

    this.program = this.createProgram(VERTEX_SHADER_SRC, FRAGMENT_SHADER_SRC);

    // Full-screen quad VAO
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) throw new Error('Failed to allocate WebGL2 buffers');
    this.vao = vao;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );
    const posLoc = gl.getAttribLocation(this.program, 'a_pos');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    const wfTex = gl.createTexture();
    const cmTex = gl.createTexture();
    if (!wfTex || !cmTex) throw new Error('Failed to create WebGL2 textures');
    this.waterfallTex = wfTex;
    this.colormapTex = cmTex;

    gl.useProgram(this.program);
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_waterfall'), 0);
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_colormap'), 1);

    this.uRowOffset = gl.getUniformLocation(this.program, 'u_rowOffset')!;
    this.uViewStart = gl.getUniformLocation(this.program, 'u_viewStart')!;
    this.uViewSpan = gl.getUniformLocation(this.program, 'u_viewSpan')!;
    this.uMinDb = gl.getUniformLocation(this.program, 'u_minDb')!;
    this.uMaxDb = gl.getUniformLocation(this.program, 'u_maxDb')!;
    this.uIsNormalizedR8 = gl.getUniformLocation(this.program, 'u_isNormalizedR8')!;

    this.allocateWaterfallTexture(initialFftBins);
    this.setColormap('classic');
  }

  private createShader(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Failed to create WebGL2 shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`WebGL2 shader compile error: ${log}`);
    }
    return shader;
  }

  private createProgram(vertSrc: string, fragSrc: string): WebGLProgram {
    const gl = this.gl;
    const vs = this.createShader(gl.VERTEX_SHADER, vertSrc);
    const fs = this.createShader(gl.FRAGMENT_SHADER, fragSrc);
    const prog = gl.createProgram();
    if (!prog) throw new Error('Failed to create WebGL2 program');
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error(`WebGL2 program link error: ${log}`);
    }
    return prog;
  }

  private allocateWaterfallTexture(bins: number): void {
    const gl = this.gl;
    this.fftBins = bins;
    this.writeRow = 0;

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.waterfallTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    // Clear prior GL errors, try R16F (linear-filterable in core WebGL2)
    while (gl.getError() !== gl.NO_ERROR) {
      // flush
    }

    const initFloats = new Float32Array(bins * this.historyRows).fill(-140);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R16F,
      bins,
      this.historyRows,
      0,
      gl.RED,
      gl.FLOAT,
      initFloats,
    );

    if (gl.getError() !== gl.NO_ERROR) {
      // Fallback to R8 normalized [-150, +10] dB
      this.useR8Fallback = true;
      this.r8Scratch = new Uint8Array(bins);
      const initR8 = new Uint8Array(bins * this.historyRows).fill(0);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R8,
        bins,
        this.historyRows,
        0,
        gl.RED,
        gl.UNSIGNED_BYTE,
        initR8,
      );
    } else {
      this.useR8Fallback = false;
    }
  }

  setColormap(name: ColormapName): void {
    this.currentColormap = name;
    const gl = this.gl;
    const lut = getColormapLut(name);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.colormapTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut);
  }

  getColormap(): ColormapName {
    return this.currentColormap;
  }

  clear(): void {
    this.allocateWaterfallTexture(this.fftBins);
  }

  /** Appends one new FFT power spectrum row (in dBFS) into the GPU ring buffer. */
  pushRow(binsDb: Float32Array): void {
    const gl = this.gl;
    if (binsDb.length !== this.fftBins) {
      this.allocateWaterfallTexture(binsDb.length);
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.waterfallTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    if (this.useR8Fallback) {
      if (this.r8Scratch.length !== binsDb.length) {
        this.r8Scratch = new Uint8Array(binsDb.length);
      }
      for (let i = 0; i < binsDb.length; i++) {
        const norm = (binsDb[i] + 150) / 160;
        this.r8Scratch[i] = Math.max(0, Math.min(255, Math.round(norm * 255)));
      }
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        this.writeRow,
        this.fftBins,
        1,
        gl.RED,
        gl.UNSIGNED_BYTE,
        this.r8Scratch,
      );
    } else {
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        this.writeRow,
        this.fftBins,
        1,
        gl.RED,
        gl.FLOAT,
        binsDb,
      );
    }

    this.writeRow = (this.writeRow + 1) % this.historyRows;
  }

  render(params: WaterfallRenderParams): void {
    const gl = this.gl;
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.waterfallTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.colormapTex);

    // Offset so writeRow - 1 (most recent) renders at v_uv.y = 0 (top edge)
    const rowOffset = this.writeRow / this.historyRows;
    gl.uniform1f(this.uRowOffset, rowOffset);
    gl.uniform1f(this.uViewStart, params.viewStart);
    gl.uniform1f(this.uViewSpan, params.viewSpan);
    gl.uniform1f(this.uMinDb, params.minDb);
    gl.uniform1f(this.uMaxDb, params.maxDb);
    gl.uniform1f(this.uIsNormalizedR8, this.useR8Fallback ? 1.0 : 0.0);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteTexture(this.waterfallTex);
    gl.deleteTexture(this.colormapTex);
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);
  }
}
