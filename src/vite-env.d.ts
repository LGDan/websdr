/// <reference types="vite/client" />
import type { BuildInfo } from './utils/buildStamp';

declare global {
  const __WEBSDR_BUILD_INFO__: BuildInfo | undefined;
}
