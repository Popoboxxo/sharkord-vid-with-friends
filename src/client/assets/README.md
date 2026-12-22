# Vendored client assets

`hls.light.min.js` is the minified "light" build of **hls.js 1.7.5**
(https://github.com/video-dev/hls.js, Apache-2.0), taken from the published npm
package (`dist/hls.light.min.js`) with the trailing `sourceMappingURL` comment
stripped (the map is not shipped).

Why vendored instead of a dependency: this checkout shares `node_modules` with
the main repo through a symlink, and `bun add hls.js` re-resolves the whole tree
— which fails here because `@sharkord/plugin-sdk` / `@sharkord/shared` are local
links, not registry packages. The Bun client build inlines this file into
`client/index.js`, so nothing is fetched at runtime.

It is loaded by `video-stage.tsx` only. Chromium/Chrome/Edge/Firefox have no
native HLS, so they need hls.js over Media Source Extensions; Safari/iOS keep
playing the playlist natively.
