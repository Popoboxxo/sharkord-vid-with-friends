/**
 * Types for the vendored hls.js light build (see hls.light.min.js).
 *
 * Only the surface this plugin uses is typed: support detection, the two
 * events wired into the stage state, and the attach/load/destroy lifecycle.
 */
declare const Hls: {
  isSupported: () => boolean;
  Events: { ERROR: string; MANIFEST_PARSED: string };
  new (): {
    attachMedia: (video: HTMLVideoElement) => void;
    loadSource: (src: string) => void;
    destroy: () => void;
    on: (event: string, listener: (event: string, data: any) => void) => void;
  };
};
export default Hls;
